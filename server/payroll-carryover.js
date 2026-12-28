// Hours owed from before the payroll period being run.
//
// The payroll report only picks up hours dated inside the chosen period. A new hire paid
// weekly or bi-weekly (entered as advances, or as payroll with short periods) can end a
// month with days nobody has paid yet, and a month-end payroll that was skipped leaves a
// whole month behind. Those hours are "carried forward" into the next report.
//
// The gap starts the day after the engineer's last payroll payment covers and ends the day
// before this period's work starts. It is anchored on payroll payments, not on
// timesheets.paid_date, because many early-2026 timesheets were paid but never stamped.
// Engineers with neither a payroll payment nor an advance are left out for the same reason.

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function parseDate(dateStr) {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(dateStr, days) {
  return formatDate(new Date(parseDate(dateStr).getTime() + days * MS_PER_DAY));
}

function firstOfMonthShifted(dateStr, monthsBack) {
  const date = parseDate(dateStr);
  return formatDate(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - monthsBack, 1)));
}

function endOfMonthShifted(dateStr, monthsBack) {
  const date = parseDate(dateStr);
  return formatDate(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - monthsBack + 1, 0)));
}

// Engineers paid N months behind have payroll labeled by pay month: the November payroll
// pays October work. Both the period's work window and what a payroll covered shift back.
function computeCarryRange({ periodStart, delayMonths = 0, lastPayrollEnd = null, firstAdvanceStart = null }) {
  const workStart = delayMonths > 0 ? firstOfMonthShifted(periodStart, delayMonths) : periodStart;
  let start = firstAdvanceStart;
  if (lastPayrollEnd) {
    const coveredThrough = delayMonths > 0 ? endOfMonthShifted(lastPayrollEnd, delayMonths) : lastPayrollEnd;
    start = addDays(coveredThrough, 1);
  }
  if (!start) return null;
  const end = addDays(workStart, -1);
  return start <= end ? { start, end } : null;
}

function getPaymentAnchors(db, userId = null) {
  return db.prepare(`
    SELECT u.id AS user_id, COALESCE(u.pay_delay_months, 0) AS delay_months,
      (SELECT MAX(period_end) FROM engineer_payments
        WHERE user_id = u.id AND payment_type = 'payroll' AND period_end IS NOT NULL
          AND covered_timesheet_ids IS NULL) AS last_payroll_end,
      (SELECT MIN(period_start) FROM engineer_payments
        WHERE user_id = u.id AND payment_type = 'advance' AND period_start IS NOT NULL) AS first_advance_start
    FROM users u
    WHERE ? IS NULL OR u.id = ?
  `).all(userId, userId);
}

function hasUnpaidHourlyHours(db, userId, start, end) {
  return !!db.prepare(`
    SELECT 1 FROM timesheet_entries te
    JOIN timesheets ts ON ts.id = te.timesheet_id
    JOIN projects p ON p.id = ts.project_id
    WHERE ts.user_id = ? AND ts.status = 'approved' AND ts.paid_date IS NULL
      AND p.project_type = 'hourly' AND te.hours > 0 AND te.entry_date BETWEEN ? AND ?
    LIMIT 1
  `).get(userId, start, end);
}

function toCarryRange(anchor, periodStart) {
  return computeCarryRange({
    periodStart,
    delayMonths: anchor.delay_months,
    lastPayrollEnd: anchor.last_payroll_end,
    firstAdvanceStart: anchor.first_advance_start,
  });
}

// The gap for one engineer, used to undo a payment that also paid carried-forward hours.
function getCarryRangeForUser(db, userId, periodStart) {
  const [anchor] = getPaymentAnchors(db, userId);
  return anchor ? toCarryRange(anchor, periodStart) : null;
}

// [{ user_id, start, end }] for each engineer who has approved, unpaid hourly hours in the gap.
function getCarryForwardRanges(db, periodStart) {
  return getPaymentAnchors(db)
    .map(anchor => ({
      user_id: anchor.user_id,
      range: toCarryRange(anchor, periodStart),
    }))
    .filter(({ user_id: userId, range }) => range && hasUnpaidHourlyHours(db, userId, range.start, range.end))
    .map(({ user_id: userId, range }) => ({ user_id: userId, ...range }));
}

module.exports = {
  computeCarryRange, getCarryForwardRanges, getCarryRangeForUser, firstOfMonthShifted, endOfMonthShifted,
};
