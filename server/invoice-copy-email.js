// "Email to…" on the invoice list: a courtesy copy of an invoice to anyone the admin names.
// It never copies the customer's AP or project contact, and it does not change the invoice's
// official "Emailed" status; it only records the latest copy sent and to whom.

const { escapeHtml } = require('./po-line-billing');

function addColumns(db) {
  const columns = db.prepare('PRAGMA table_info(invoices)').all().map(c => c.name);
  if (!columns.includes('copy_emailed_at')) db.exec('ALTER TABLE invoices ADD COLUMN copy_emailed_at DATETIME');
  if (!columns.includes('copy_emailed_to')) db.exec('ALTER TABLE invoices ADD COLUMN copy_emailed_to TEXT');
}

function buildCopySubject({ invoice, settings }) {
  return `Invoice #${invoice.invoice_number} from ${settings.company_name || 'UTech TimeTracker'} - ${invoice.project_name}`;
}

function buildCopyEmailHtml({ invoice, settings, note, dueDateStr, formatCurrency }) {
  const noteHtml = note ? `<p>${escapeHtml(note).replace(/\r?\n/g, '<br>')}</p>` : '';
  return `<div style="font-family:Arial,sans-serif;max-width:600px;">
    ${noteHtml}
    <p>Attached is a copy of Invoice #${escapeHtml(invoice.invoice_number)} for ${escapeHtml(invoice.project_name || '')}.</p>
    <p><strong>Invoice Summary:</strong></p>
    <ul>
      <li>Invoice #: ${escapeHtml(invoice.invoice_number)}</li>
      <li>Customer: ${escapeHtml(invoice.customer_name || '')}</li>
      <li>Amount: ${formatCurrency(invoice.total_amount)}</li>
      <li>Due Date: ${escapeHtml(dueDateStr)}</li>
    </ul>
    <p style="color:#666;font-size:12px;">${escapeHtml(settings.company_name || 'UTech TimeTracker')}</p>
  </div>`;
}

function recordCopySent(db, invoiceId, recipients) {
  db.prepare("UPDATE invoices SET copy_emailed_at = datetime('now'), copy_emailed_to = ? WHERE id = ?").run(recipients, invoiceId);
}

module.exports = { addColumns, buildCopySubject, buildCopyEmailHtml, recordCopySent };
