// Pay owed to an engineer whose payroll for the period was already recorded.
//
// Example: December payroll is recorded on Dec 24 for Dec 1-31. A timesheet for Dec 22-23 is
// approved on Dec 28. The engineer is already PAID for December, so the hours need a second
// payment in the same period. That second payment stores the timesheets it paid in
// covered_timesheet_ids, so undoing either payment leaves the other one's timesheets alone.
//
// Payrolls from May 2026 on stamp every timesheet they pay, so anything unstamped is owed.
// Before that, many timesheets were paid but never stamped; those were approved before the
// payment was recorded, so for the older periods only later approvals count.

const { firstOfMonthShifted, endOfMonthShifted } = require('./payroll-carryover');

const STAMPED_SINCE = '2026-05-01';

class AdditionalPayError extends Error {}

function addColumn(db) {
  const columns = db.prepare('PRAGMA table_info(engineer_payments)').all().map((column) => column.name);
  if (!columns.includes('covered_timesheet_ids')) {
    db.exec('ALTER TABLE engineer_payments ADD COLUMN covered_timesheet_ids TEXT');
  }
}

function parseCoveredIds(payment) {
  return payment.covered_timesheet_ids ? JSON.parse(payment.covered_timesheet_ids) : [];
}

function getWorkRange(periodStart, periodEnd, delayMonths) {
  if (!(delayMonths > 0)) return { start: periodStart, end: periodEnd };
  // The payroll report pays a delayed engineer for the one full month N months back
  return { start: firstOfMonthShifted(periodStart, delayMonths), end: endOfMonthShifted(periodStart, delayMonths) };
}

// [{ user_id, timesheet_id, project_type, start, end }] approved after the regular payroll
// for this period was recorded, and still unpaid. Hourly timesheets are paid whole, even if
// a day or two falls in the next month, because paying one stamps the whole timesheet.
function findAdditionalTimesheets(db, periodStart, periodEnd) {
  const paidUsers = db.prepare(`
    SELECT ep.user_id, MAX(ep.created_at) AS recorded_at, COALESCE(u.pay_delay_months, 0) AS delay_months
    FROM engineer_payments ep
    JOIN users u ON u.id = ep.user_id
    WHERE ep.payment_type = 'payroll' AND ep.period_start = ? AND ep.period_end = ?
      AND ep.covered_timesheet_ids IS NULL
    GROUP BY ep.user_id
  `).all(periodStart, periodEnd);
  const approvedAfter = (user) => (periodStart >= STAMPED_SINCE ? '' : user.recorded_at);
  return paidUsers.flatMap((user) =>
    findForUser(db, user.user_id, approvedAfter(user), getWorkRange(periodStart, periodEnd, user.delay_months)));
}

function findForUser(db, userId, approvedAfter, range) {
  return db.prepare(`
    SELECT ts.id, ts.project_id, ts.week_ending, p.project_type,
      MIN(CASE WHEN te.hours > 0 THEN te.entry_date END) AS first_date,
      MAX(CASE WHEN te.hours > 0 THEN te.entry_date END) AS last_date,
      MAX(CASE WHEN te.entry_date BETWEEN ? AND ? AND te.hours > 0 THEN 1 ELSE 0 END) AS has_hours_in_range
    FROM timesheets ts
    JOIN projects p ON p.id = ts.project_id
    LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
    WHERE ts.user_id = ? AND ts.status = 'approved' AND ts.paid_date IS NULL AND ts.approved_at > ?
    GROUP BY ts.id
    ORDER BY ts.id
  `).all(range.start, range.end, userId, approvedAfter)
    .filter((ts) => isInRange(ts, range))
    .filter((ts) => ts.project_type !== 'fixed_monthly' || !isMonthAlreadyPaid(db, userId, ts.project_id, range, approvedAfter))
    .map((ts) => ({
      user_id: userId,
      timesheet_id: ts.id,
      project_type: ts.project_type,
      start: ts.project_type === 'hourly' ? ts.first_date : range.start,
      end: ts.project_type === 'hourly' ? ts.last_date : range.end,
    }));
}

function isInRange(ts, range) {
  if (['hourly', 'fixed_monthly'].includes(ts.project_type)) return ts.has_hours_in_range === 1;
  return range.start <= ts.week_ending && ts.week_ending <= range.end;
}

// A monthly rate is paid once however many timesheets the month has, so a late one adds
// nothing when another timesheet for that project was in the month's payroll.
function isMonthAlreadyPaid(db, userId, projectId, range, approvedAfter) {
  return !!db.prepare(`
    SELECT 1 FROM timesheets ts
    JOIN timesheet_entries te ON te.timesheet_id = ts.id
    WHERE ts.user_id = ? AND ts.project_id = ? AND ts.status = 'approved'
      AND (ts.paid_date IS NOT NULL OR ts.approved_at <= ?)
      AND te.entry_date BETWEEN ? AND ?
    LIMIT 1
  `).get(userId, projectId, approvedAfter, range.start, range.end);
}

// Records the payment and stamps its timesheets together, so neither can happen alone.
function recordAdditionalPayment(db, payment, timesheetIds) {
  const ids = [...new Set(Array.isArray(timesheetIds) ? timesheetIds : [])];
  if (ids.length === 0 || !ids.every((id) => Number.isInteger(id) && id > 0)) {
    throw new AdditionalPayError('timesheet_ids must be a list of timesheet ids');
  }
  if (payment.payment_type !== 'payroll') {
    throw new AdditionalPayError('Only payroll payments can list the timesheets they pay');
  }
  return db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO engineer_payments (user_id, amount, payment_date, payment_type, period_start, period_end,
        reference_number, payment_method, notes, covered_timesheet_ids)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(payment.user_id, payment.amount, payment.payment_date, payment.payment_type, payment.period_start || null,
      payment.period_end || null, payment.reference_number || null, payment.payment_method || null,
      payment.notes || null, JSON.stringify(ids));
    const stamped = db.prepare(`
      UPDATE timesheets SET paid_date = ?
      WHERE user_id = ? AND status = 'approved' AND paid_date IS NULL AND id IN (${ids.map(() => '?').join(',')})
    `).run(payment.payment_date, payment.user_id, ...ids).changes;
    if (stamped !== ids.length) {
      throw new AdditionalPayError('One of these timesheets was already paid or is no longer approved. Run the report again.');
    }
    return result.lastInsertRowid;
  })();
}

// Deleting an additional payment makes the timesheets it paid owed again.
function deletePayment(db, payment) {
  const ids = parseCoveredIds(payment);
  db.transaction(() => {
    db.prepare('DELETE FROM engineer_payments WHERE id = ?').run(payment.id);
    if (ids.length > 0) {
      db.prepare(`UPDATE timesheets SET paid_date = NULL WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`)
        .run(payment.user_id, ...ids);
    }
  })();
}

// Timesheets that belong to an engineer's additional payments: undoing the regular payroll
// must not mark these unpaid.
function getCoveredTimesheetIds(db, userId) {
  return db.prepare('SELECT covered_timesheet_ids FROM engineer_payments WHERE user_id = ? AND covered_timesheet_ids IS NOT NULL')
    .all(userId)
    .flatMap(parseCoveredIds);
}

module.exports = {
  addColumn, parseCoveredIds, getWorkRange, findAdditionalTimesheets, recordAdditionalPayment, deletePayment,
  getCoveredTimesheetIds, AdditionalPayError,
};
