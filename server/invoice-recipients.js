// Who an invoice email goes to: the customer's AP email (or the PO contact when there is
// none), copied to the PO contact, anyone saved on the PO under "Also send invoices to",
// anyone added for this one send, and the admin.

const { parseEmailList, findInvalidEmails } = require('./past-due-statement');

const MAX_EXTRA_RECIPIENTS = 10;

class InvoiceRecipientsError extends Error {}

function addColumn(db) {
  const columns = db.prepare('PRAGMA table_info(projects)').all().map(c => c.name);
  if (!columns.includes('invoice_cc_emails')) {
    db.exec("ALTER TABLE projects ADD COLUMN invoice_cc_emails TEXT DEFAULT ''");
  }
}

// "a@x.com; b@y.com" -> "a@x.com, b@y.com"; throws on a bad address
function normalizeEmailList(value, label) {
  const emails = parseEmailList(value);
  const invalid = findInvalidEmails(emails);
  if (invalid.length > 0) throw new InvoiceRecipientsError(`${label}: not a valid email address: ${invalid.join(', ')}`);
  if (emails.length > MAX_EXTRA_RECIPIENTS) throw new InvoiceRecipientsError(`${label}: at most ${MAX_EXTRA_RECIPIENTS} addresses.`);
  return emails.join(', ');
}

function addUnique(list, emails) {
  return emails.reduce((acc, email) => (
    acc.some(existing => existing.toLowerCase() === email.toLowerCase()) ? acc : [...acc, email]
  ), list);
}

function buildInvoiceRecipients(invoice, settings, extraCc = '') {
  const adminEmail = settings.admin_notification_email || '';
  let to = invoice.ap_email || invoice.contact_email || '';
  if (!to && invoice.send_invoice_to_self && adminEmail) to = adminEmail;
  if (!to) {
    throw new InvoiceRecipientsError('No AP email or contact email set for this customer. Enable "Send invoice to me" in Customer setup, or add an email.');
  }

  const projectCc = parseEmailList(invoice.invoice_cc_emails);
  const oneTimeCc = parseEmailList(normalizeEmailList(extraCc, 'Also send to'));
  const cc = addUnique([], [invoice.contact_email, ...projectCc, ...oneTimeCc, adminEmail].filter(Boolean))
    .filter(email => email.toLowerCase() !== to.toLowerCase());

  return { to, cc, missingApEmail: !invoice.ap_email, projectCc, oneTimeCc };
}

module.exports = { addColumn, normalizeEmailList, buildInvoiceRecipients, InvoiceRecipientsError };
