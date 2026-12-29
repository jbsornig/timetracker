// Days with hours on two timesheets for the same engineer and PO. It happens when a week
// spans two months: the engineer turns in the first days for month end, then a second
// timesheet for the whole week, and the shared day would be billed twice.
//
// These are warnings, not blocks: two entries for one day can be real (a split shift).

const DUPLICATE_COLUMNS = `
  te.timesheet_id, te.entry_date, te.hours, u.name AS engineer_name,
  other.id AS other_timesheet_id, other.status AS other_status, oe.hours AS other_hours,
  oe.invoice_id AS other_invoice_id, i.invoice_number AS other_invoice_number`;

const DUPLICATE_JOINS = `
  FROM timesheet_entries te
  JOIN timesheets ts ON ts.id = te.timesheet_id
  JOIN users u ON u.id = ts.user_id
  JOIN timesheets other ON other.user_id = ts.user_id AND other.project_id = ts.project_id AND other.id <> ts.id
  JOIN timesheet_entries oe ON oe.timesheet_id = other.id AND oe.entry_date = te.entry_date AND oe.hours > 0
  LEFT JOIN invoices i ON i.id = oe.invoice_id`;

function findDuplicateDays(db, timesheetId, { includeDrafts = true } = {}) {
  const statuses = includeDrafts ? "('draft', 'submitted', 'approved')" : "('submitted', 'approved')";
  return db.prepare(`
    SELECT ${DUPLICATE_COLUMNS} ${DUPLICATE_JOINS}
    WHERE te.timesheet_id = ? AND te.hours > 0 AND other.status IN ${statuses}
    ORDER BY te.entry_date, other.id
  `).all(timesheetId);
}

// Uninvoiced days an invoice for this project and period would bill a second time. When
// neither timesheet is invoiced yet, only the later one is listed.
function findBillableDuplicateDays(db, projectId, periodStart, periodEnd) {
  return db.prepare(`
    SELECT ${DUPLICATE_COLUMNS} ${DUPLICATE_JOINS}
    WHERE ts.project_id = ? AND ts.status = 'approved' AND te.hours > 0 AND te.invoice_id IS NULL
      AND te.entry_date BETWEEN ? AND ?
      AND other.status = 'approved' AND (oe.invoice_id IS NOT NULL OR other.id < ts.id)
    ORDER BY te.entry_date, u.name, other.id
  `).all(projectId, periodStart, periodEnd);
}

// So saving again doesn't repeat a warning the person has already seen
function findNewDuplicateDays(before, after) {
  const keyOf = (day) => `${day.entry_date}|${day.other_timesheet_id}`;
  const seen = new Set(before.map(keyOf));
  return after.filter((day) => !seen.has(keyOf(day)));
}

function formatDay(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC',
  });
}

function formatHours(hours) {
  const rounded = Math.round(hours * 100) / 100;
  return `${rounded} hour${rounded === 1 ? '' : 's'}`;
}

function describeOther(day, showInvoice) {
  if (!day.other_invoice_id) return `another ${day.other_status} timesheet`;
  const where = showInvoice && day.other_invoice_number ? `already on invoice ${day.other_invoice_number}` : 'already billed';
  return `another timesheet that is ${where}`;
}

function describeDuplicateDays(days, { showInvoice = false, showName = false } = {}) {
  return days.map((day) => {
    const name = showName ? `${day.engineer_name}, ` : '';
    return `${name}${formatDay(day.entry_date)}: ${formatHours(day.hours)} here, and ${formatHours(day.other_hours)} on ${describeOther(day, showInvoice)}`;
  });
}

module.exports = { findDuplicateDays, findBillableDuplicateDays, findNewDuplicateDays, describeDuplicateDays };
