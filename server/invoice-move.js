// Moves an invoice that was filed under the wrong project (e.g. a historical import)
// to the right one. Only stand-alone invoices move: ones built from timesheets or
// PO lines are tied to their project's records and must be voided and rebuilt instead.

const BUDGET_TOLERANCE = 0.01;

class InvoiceMoveError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'InvoiceMoveError';
    this.status = status;
  }
}

function countLinked(db, table, invoiceId) {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE invoice_id = ?`).get(invoiceId).n;
}

function assertStandAlone(db, invoiceId) {
  if (countLinked(db, 'timesheets', invoiceId) || countLinked(db, 'timesheet_entries', invoiceId)) {
    throw new InvoiceMoveError('This invoice was built from timesheets. Void it and invoice the timesheets on the right project instead.');
  }
  if (countLinked(db, 'invoice_po_line_items', invoiceId)) {
    throw new InvoiceMoveError('This invoice bills PO lines. Void it and rebuild it on the right project instead.');
  }
}

function getRemainingBudget(db, project, excludeInvoiceId) {
  if (!(project.po_amount > 0)) return null;
  const billed = db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS total FROM invoices
    WHERE project_id = ? AND voided_date IS NULL AND id != ?`).get(project.id, excludeInvoiceId).total;
  return project.po_amount - billed;
}

function moveInvoiceToProject(db, invoiceId, targetProjectId) {
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
  if (!invoice) throw new InvoiceMoveError('Invoice not found', 404);
  if (invoice.status === 'voided' || invoice.voided_date) throw new InvoiceMoveError('A voided invoice cannot be moved.');

  const target = db.prepare('SELECT * FROM projects WHERE id = ?').get(targetProjectId);
  if (!target) throw new InvoiceMoveError('Project not found', 404);
  if (invoice.project_id === target.id) throw new InvoiceMoveError('The invoice is already on that project.');

  const source = db.prepare('SELECT * FROM projects WHERE id = ?').get(invoice.project_id);
  if (source && source.customer_id !== target.customer_id) {
    throw new InvoiceMoveError('That project belongs to a different customer.');
  }
  assertStandAlone(db, invoice.id);

  const room = getRemainingBudget(db, target, invoice.id);
  if (room !== null && invoice.total_amount > room + BUDGET_TOLERANCE) {
    throw new InvoiceMoveError(
      `Invoice ${invoice.invoice_number} ($${invoice.total_amount.toFixed(2)}) is more than the $${room.toFixed(2)} left on ${target.po_number}.`,
    );
  }

  db.prepare('UPDATE invoices SET project_id = ? WHERE id = ?').run(target.id, invoice.id);
  const remaining = room === null ? null : Math.round((room - invoice.total_amount) * 100) / 100;
  return { invoice_number: invoice.invoice_number, from_project_id: invoice.project_id, to_project_id: target.id, remaining_budget: remaining };
}

module.exports = { moveInvoiceToProject, InvoiceMoveError };
