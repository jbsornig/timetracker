// What a batch-generated invoice would bill for one project and period, timesheet by
// timesheet, plus the timesheets in that period that are not approved yet (so the admin
// can see which weeks are still missing before invoicing).
//
// Mirrors POST /api/invoices/generate: only approved, uninvoiced entries dated inside the
// period count, and overtime is split the same way.

const NOT_READY_STATUSES = ['draft', 'submitted', 'rejected'];
const DAILY_REGULAR_HOURS = 8;
const WEEKLY_REGULAR_HOURS = 40;

function splitOvertime({ entries, overtimeType, isMonthlyTimesheet, timesheetOtHours, otBillRate }) {
  const hours = entries.reduce((sum, entry) => sum + (entry.hours || 0), 0);
  if (isMonthlyTimesheet) {
    const otHours = timesheetOtHours > 0 && otBillRate > 0 ? timesheetOtHours : 0;
    return { hours, regularHours: hours - otHours, otHours };
  }
  if (overtimeType === 'weekly_40' && hours > WEEKLY_REGULAR_HOURS && otBillRate > 0) {
    return { hours, regularHours: WEEKLY_REGULAR_HOURS, otHours: hours - WEEKLY_REGULAR_HOURS };
  }
  if (overtimeType === 'daily_8' && otBillRate > 0) {
    const regularHours = entries.reduce((sum, e) => sum + Math.min(e.hours || 0, DAILY_REGULAR_HOURS), 0);
    return { hours, regularHours, otHours: hours - regularHours };
  }
  return { hours, regularHours: hours, otHours: 0 };
}

function getProject(db, projectId) {
  return db.prepare(`
    SELECT p.id, p.name AS project_name, p.po_number, p.project_type, p.overtime_type,
      p.requires_daily_logs, c.name AS customer_name
    FROM projects p JOIN customers c ON c.id = p.customer_id
    WHERE p.id = ?
  `).get(projectId);
}

function getHourlyLines(db, project, periodStart, periodEnd) {
  const timesheets = db.prepare(`
    SELECT DISTINCT ts.id, ts.week_ending, ts.ot_hours, u.name AS engineer_name,
      ep.bill_rate, ep.ot_bill_rate, ep.monthly_bill
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    JOIN timesheet_entries te ON te.timesheet_id = ts.id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.project_id = ? AND ts.status = 'approved'
      AND te.entry_date BETWEEN ? AND ? AND te.invoice_id IS NULL
    ORDER BY ts.week_ending, u.name
  `).all(project.id, periodStart, periodEnd);
  const entriesStatement = db.prepare(`
    SELECT entry_date, hours FROM timesheet_entries
    WHERE timesheet_id = ? AND entry_date BETWEEN ? AND ? AND invoice_id IS NULL
    ORDER BY entry_date
  `);
  const isFixedMonthly = project.project_type === 'fixed_monthly';

  return timesheets.map((ts) => {
    const entries = entriesStatement.all(ts.id, periodStart, periodEnd);
    const otBillRate = ts.ot_bill_rate || 0;
    const split = splitOvertime({
      entries,
      overtimeType: project.overtime_type,
      isMonthlyTimesheet: project.requires_daily_logs === 0,
      timesheetOtHours: ts.ot_hours,
      otBillRate,
    });
    const billRate = isFixedMonthly ? (ts.monthly_bill || 0) : (ts.bill_rate || 0);
    return {
      timesheet_id: ts.id,
      engineer_name: ts.engineer_name,
      week_ending: ts.week_ending,
      first_date: entries.length ? entries[0].entry_date : null,
      last_date: entries.length ? entries[entries.length - 1].entry_date : null,
      hours: split.hours,
      regular_hours: isFixedMonthly ? split.hours : split.regularHours,
      ot_hours: isFixedMonthly ? 0 : split.otHours,
      bill_rate: billRate,
      ot_bill_rate: otBillRate,
      amount: isFixedMonthly ? null : split.regularHours * billRate + split.otHours * otBillRate,
    };
  }).filter((line) => line.hours > 0);
}

function getFixedLines(db, project, periodStart, periodEnd) {
  return db.prepare(`
    SELECT ts.id AS timesheet_id, u.name AS engineer_name, ts.week_ending, ts.period_start,
      ts.period_end, ts.percentage, ts.units,
      CASE WHEN COALESCE(ts.amount, 0) = 0 AND ts.percentage > 0
        THEN (ts.percentage / 100.0) * COALESCE(ep.total_payment, 0) ELSE ts.amount END AS amount
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.project_id = ? AND ts.status = 'approved' AND ts.invoice_id IS NULL
      AND (ts.week_ending BETWEEN ? AND ? OR (ts.period_end IS NOT NULL AND ts.period_end BETWEEN ? AND ?))
    ORDER BY ts.week_ending, u.name
  `).all(project.id, periodStart, periodEnd, periodStart, periodEnd);
}

function getNotReadyTimesheets(db, projectId, periodStart, periodEnd) {
  const placeholders = NOT_READY_STATUSES.map(() => '?').join(', ');
  return db.prepare(`
    SELECT ts.id AS timesheet_id, u.name AS engineer_name, ts.week_ending, ts.status,
      COALESCE((SELECT SUM(te.hours) FROM timesheet_entries te
        WHERE te.timesheet_id = ts.id AND te.entry_date BETWEEN ? AND ?), 0) AS hours
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    WHERE ts.project_id = ? AND ts.status IN (${placeholders})
      AND (
        EXISTS (SELECT 1 FROM timesheet_entries te
          WHERE te.timesheet_id = ts.id AND te.entry_date BETWEEN ? AND ?)
        OR ts.week_ending BETWEEN ? AND ?
      )
    ORDER BY ts.week_ending, u.name
  `).all(periodStart, periodEnd, projectId, ...NOT_READY_STATUSES, periodStart, periodEnd, periodStart, periodEnd);
}

function getReadyDetail(db, projectId, periodStart, periodEnd) {
  const project = getProject(db, projectId);
  if (!project) return null;
  const isFixed = project.project_type === 'fixed_price' || project.project_type === 'piece_rate';
  return {
    project,
    period_start: periodStart,
    period_end: periodEnd,
    lines: isFixed
      ? getFixedLines(db, project, periodStart, periodEnd)
      : getHourlyLines(db, project, periodStart, periodEnd),
    not_ready: getNotReadyTimesheets(db, projectId, periodStart, periodEnd),
  };
}

module.exports = { getReadyDetail, splitOvertime };
