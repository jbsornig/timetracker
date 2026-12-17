// "Return to Engineer": an admin sends an approved timesheet back to draft so the
// engineer can change it and resubmit. Only allowed before the timesheet has been
// invoiced or paid: after that the invoice or payroll would no longer match it.

class ReturnError extends Error {}

const dateFormatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function addColumns(db) {
  const names = db.prepare('PRAGMA table_info(timesheets)').all().map((column) => column.name);
  if (!names.includes('returned_at')) db.exec('ALTER TABLE timesheets ADD COLUMN returned_at DATETIME');
  if (!names.includes('returned_by')) db.exec('ALTER TABLE timesheets ADD COLUMN returned_by INTEGER');
}

function getReturnBlockedReason(db, timesheetId) {
  const ts = db.prepare('SELECT id, status, paid_date FROM timesheets WHERE id = ?').get(timesheetId);
  if (!ts) return 'Timesheet not found.';
  if (ts.status !== 'approved') return 'Only approved timesheets can be returned to the engineer.';

  const invoiceNumber = findInvoiceNumber(db, ts.id);
  if (invoiceNumber) {
    return `This timesheet is already on invoice ${invoiceNumber}, so it can't go back to the engineer. Edit it yourself instead.`;
  }
  if (ts.paid_date) {
    return `This timesheet was already paid on ${formatDate(ts.paid_date)}, so it can't go back to the engineer. Edit it yourself or add the hours on a new timesheet.`;
  }
  return null;
}

function returnTimesheet(db, timesheetId, adminUserId) {
  const reason = getReturnBlockedReason(db, timesheetId);
  if (reason) throw new ReturnError(reason);
  db.prepare(`
    UPDATE timesheets
    SET status = 'draft', approved_at = NULL, approved_by = NULL, submitted_at = NULL,
        returned_at = CURRENT_TIMESTAMP, returned_by = ?
    WHERE id = ?
  `).run(adminUserId, timesheetId);
}

// Daily entries are invoiced one by one; PO-line and fixed-price submissions as a whole
function findInvoiceNumber(db, timesheetId) {
  const row = db.prepare(`
    SELECT i.invoice_number FROM invoices i
    WHERE i.status != 'voided' AND (
      i.id IN (SELECT invoice_id FROM timesheet_entries WHERE timesheet_id = ?)
      OR i.id = (SELECT invoice_id FROM timesheets WHERE id = ?)
    )
    ORDER BY i.id LIMIT 1
  `).get(timesheetId, timesheetId);
  return row ? row.invoice_number : null;
}

function formatDate(dateStr) {
  const [year, month, day] = String(dateStr).slice(0, 10).split('-').map(Number);
  return dateFormatter.format(new Date(Date.UTC(year, month - 1, day)));
}

module.exports = { addColumns, getReturnBlockedReason, returnTimesheet, ReturnError };
