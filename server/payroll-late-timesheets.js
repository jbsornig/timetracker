// Timesheets approved after the payroll that covered their dates had already run.
//
// Example: October payroll is recorded on Oct 30 for Oct 1-31. A monthly timesheet dated
// Oct 31 is approved on Nov 30. The November report only looks at November dates, and the
// carry-forward rule starts the day after the last payroll (Nov 1), so those hours would
// never be paid. They are "late" and belong in the next payroll run.
//
// Requiring the approval to come after the covering payroll was recorded keeps out the
// early-2026 timesheets that were paid but never stamped: those were approved first.

const { firstOfMonthShifted, endOfMonthShifted } = require('./payroll-carryover');

// Unpaid by default; with paidSince, the ones stamped paid on or after that date (for undo).
function findLateTimesheets(db, periodStart, { userId = null, paidSince = null } = {}) {
  const candidates = db.prepare(`
    SELECT ts.id AS timesheet_id, ts.user_id, ts.approved_at,
      COALESCE(u.pay_delay_months, 0) AS delay_months,
      MIN(te.entry_date) AS first_date, MAX(te.entry_date) AS last_date
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    JOIN projects p ON p.id = ts.project_id
    JOIN timesheet_entries te ON te.timesheet_id = ts.id
    WHERE ts.status = 'approved' AND p.project_type = 'hourly' AND te.hours > 0
      AND ts.approved_at IS NOT NULL
      AND (CASE WHEN ? IS NULL THEN ts.paid_date IS NULL ELSE ts.paid_date >= ? END)
      AND (? IS NULL OR ts.user_id = ?)
    GROUP BY ts.id
    ORDER BY ts.user_id, ts.id
  `).all(paidSince, paidSince, userId, userId);

  const payrollsByUser = getPayrollsByUser(db, userId);
  return candidates
    .filter((ts) => ts.last_date < getWorkStart(periodStart, ts.delay_months))
    .filter((ts) => (payrollsByUser.get(ts.user_id) || []).some((payroll) =>
      coversDate(payroll, ts.delay_months, ts.last_date) && payroll.created_at < ts.approved_at))
    .map((ts) => ({ user_id: ts.user_id, timesheet_id: ts.timesheet_id, start: ts.first_date, end: ts.last_date }));
}

function getPayrollsByUser(db, userId) {
  const payrolls = db.prepare(`
    SELECT user_id, period_start, period_end, created_at FROM engineer_payments
    WHERE payment_type = 'payroll' AND period_start IS NOT NULL AND period_end IS NOT NULL
      AND covered_timesheet_ids IS NULL AND created_at IS NOT NULL AND (? IS NULL OR user_id = ?)
  `).all(userId, userId);
  return payrolls.reduce((byUser, payroll) =>
    byUser.set(payroll.user_id, [...(byUser.get(payroll.user_id) || []), payroll]), new Map());
}

// Engineers paid N months behind: the payroll labeled November covered October work.
function getWorkStart(periodStart, delayMonths) {
  return delayMonths > 0 ? firstOfMonthShifted(periodStart, delayMonths) : periodStart;
}

function coversDate(payroll, delayMonths, date) {
  const start = delayMonths > 0 ? firstOfMonthShifted(payroll.period_start, delayMonths) : payroll.period_start;
  const end = delayMonths > 0 ? endOfMonthShifted(payroll.period_end, delayMonths) : payroll.period_end;
  return start <= date && date <= end;
}

module.exports = { findLateTimesheets };
