// Emailing a vendor bill payment's remittance advice: the PDF page, the email body,
// recipients, and the settings the page may show (never the mail credentials).

const { escapeHtml } = require('./po-line-billing');
const { MAX_NOTE_LENGTH, parseEmailList, findInvalidEmails } = require('./past-due-statement');

const REMITTANCE_PDF_OPTIONS = { format: 'Letter', printBackground: true, margin: { top: '0.6in', right: '0.75in', bottom: '0.6in', left: '0.75in' } };
const PUBLIC_SETTING_KEYS = ['company_name', 'company_address', 'company_city_state_zip', 'company_phone', 'company_email', 'company_logo'];
const UNSAFE_FILENAME_CHARS = /[\\/:*?"<>|]/g;

class RemittanceEmailError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function formatMoney(amount) {
  return `$${(amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function parseDate(dateStr) {
  const [year, month, day] = String(dateStr).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function formatShortDate(dateStr) {
  const date = parseDate(dateStr);
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}/${date.getUTCFullYear()}`;
}

function formatLongDate(dateStr) {
  if (!dateStr) return '—';
  return parseDate(dateStr).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function getAdminEmail(settings) {
  return settings.admin_notification_email || settings.smtp_email || '';
}

function publicSettings(settings) {
  const shown = Object.fromEntries(PUBLIC_SETTING_KEYS.filter(key => settings[key]).map(key => [key, settings[key]]));
  return { ...shown, default_cc: getAdminEmail(settings) };
}

function getDefaultRecipients(payment, settings) {
  return { to: payment.vendor_email || '', cc: getAdminEmail(settings) };
}

function validateRecipients({ to, cc, note }) {
  const toList = parseEmailList(to);
  const ccList = parseEmailList(cc);
  if (toList.length === 0) throw new RemittanceEmailError('Enter at least one recipient email.');
  const invalid = findInvalidEmails([...toList, ...ccList]);
  if (invalid.length > 0) throw new RemittanceEmailError(`Not a valid email address: ${invalid.join(', ')}`);
  const cleanNote = String(note || '').trim();
  if (cleanNote.length > MAX_NOTE_LENGTH) {
    throw new RemittanceEmailError(`Note is too long (maximum ${MAX_NOTE_LENGTH} characters).`);
  }
  return { toList, ccList, note: cleanNote };
}

function buildRemittanceSubject({ payment, settings }) {
  return `Remittance Advice from ${settings.company_name || 'UTech'} - ${formatMoney(payment.amount)} paid ${formatShortDate(payment.payment_date)}`;
}

function buildRemittanceFilename(payment) {
  const vendor = payment.vendor_name.replace(UNSAFE_FILENAME_CHARS, '-');
  return `Remittance - ${vendor} - ${payment.payment_date.slice(0, 10)}.pdf`;
}

function line(value) {
  return value ? `<div>${escapeHtml(value)}</div>` : '';
}

function buildCompanyBlock(settings) {
  const logo = settings.company_logo ? `<img src="${escapeHtml(settings.company_logo)}" alt="" class="logo">` : '';
  return `<div class="company">${logo}<div>
    <div class="company-name">${escapeHtml(settings.company_name || 'Your Company')}</div>
    ${line(settings.company_address)}${line(settings.company_city_state_zip)}
    ${settings.company_phone ? `<div>Phone: ${escapeHtml(settings.company_phone)}</div>` : ''}${line(settings.company_email)}
  </div></div>`;
}

function buildInvoiceRows(items) {
  return items.map(item => `<tr>
    <td>${escapeHtml(item.invoice_number || '—')}</td>
    <td>${item.invoice_date ? formatLongDate(item.invoice_date) : '—'}</td>
    <td>${escapeHtml(item.description || '')}</td>
    <td class="num">${formatMoney(item.amount_billed)}</td>
    <td class="num">${formatMoney(item.amount_paid)}</td>
  </tr>`).join('');
}

const PAGE_STYLES = `
  body { font-family: Arial, Helvetica, sans-serif; color: #1e293b; font-size: 9pt; line-height: 1.35; margin: 0; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; padding-bottom: 8px; border-bottom: 1.5px solid #1e293b; margin-bottom: 12px; }
  .company { display: flex; gap: 10px; color: #475569; font-size: 8pt; }
  .logo { height: 34px; object-fit: contain; }
  .company-name { font-size: 11pt; font-weight: bold; color: #1e293b; }
  .title { font-size: 14pt; font-weight: bold; text-transform: uppercase; letter-spacing: 0.8px; text-align: right; }
  .title-date { text-align: right; color: #475569; }
  .boxes { display: flex; gap: 12px; margin-bottom: 12px; }
  .box { flex: 1; border: 1px solid #cbd5e1; border-radius: 4px; padding: 6px 9px; }
  .label { font-size: 7pt; font-weight: bold; text-transform: uppercase; letter-spacing: 0.5px; color: #64748b; margin-bottom: 2px; }
  .vendor-name { font-weight: bold; font-size: 10pt; }
  .facts td { padding: 0 10px 0 0; } .facts td:first-child { color: #64748b; } .facts td:last-child { font-weight: bold; }
  p { margin: 0 0 8px; }
  table.items { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
  table.items th { background: #1e293b; color: #fff; font-size: 7.5pt; text-align: left; padding: 4px 6px; text-transform: uppercase; }
  table.items td { padding: 4px 6px; border-bottom: 1px solid #e2e8f0; font-size: 8.5pt; }
  table.items tfoot td { font-weight: bold; border-top: 1.5px solid #1e293b; border-bottom: none; }
  .num { text-align: right; white-space: nowrap; }
  .notes { margin-bottom: 12px; white-space: pre-wrap; }
  .footer { font-size: 8pt; color: #475569; text-align: center; border-top: 1px solid #e2e8f0; padding-top: 6px; }
`;

function buildRemittanceHtml({ payment, settings }) {
  const totalBilled = payment.items.reduce((sum, item) => sum + item.amount_billed, 0);
  const contact = [settings.company_email, settings.company_phone].filter(Boolean).join(' or ');
  const companyName = escapeHtml(settings.company_name || 'us');
  const plural = payment.items.length === 1 ? '' : 's';
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>${PAGE_STYLES}</style></head><body>
  <div class="header">${buildCompanyBlock(settings)}
    <div><div class="title">Remittance Advice</div><div class="title-date">${formatLongDate(payment.payment_date)}</div></div>
  </div>
  <div class="boxes">
    <div class="box"><div class="label">Paid to</div>
      <div class="vendor-name">${escapeHtml(payment.vendor_name)}</div>
      ${payment.vendor_contact ? `<div>Attn: ${escapeHtml(payment.vendor_contact)}</div>` : ''}
      ${line(payment.vendor_address)}${line(payment.vendor_city_state_zip)}
    </div>
    <div class="box"><div class="label">Payment</div>
      <table class="facts">
        <tr><td>Payment date</td><td>${formatLongDate(payment.payment_date)}</td></tr>
        <tr><td>Method</td><td>${escapeHtml(payment.payment_method || '—')}</td></tr>
        <tr><td>Reference</td><td>${escapeHtml(payment.reference_number || '—')}</td></tr>
        <tr><td>Amount paid</td><td>${formatMoney(payment.amount)}</td></tr>
      </table>
    </div>
  </div>
  <p>We have sent ${formatMoney(payment.amount)} to ${escapeHtml(payment.vendor_name)} for the invoice${plural} below.
    Please apply it to ${payment.items.length === 1 ? 'that invoice' : 'those invoices'}.</p>
  <table class="items">
    <thead><tr><th>Your invoice #</th><th>Invoice date</th><th>Description</th><th class="num">Amount billed</th><th class="num">Amount paid</th></tr></thead>
    <tbody>${buildInvoiceRows(payment.items)}</tbody>
    <tfoot><tr><td colspan="3">Total</td><td class="num">${formatMoney(totalBilled)}</td><td class="num">${formatMoney(payment.amount)}</td></tr></tfoot>
  </table>
  ${payment.notes ? `<div class="notes"><div class="label">Notes</div>${escapeHtml(payment.notes)}</div>` : ''}
  <div class="footer">Questions about this payment? Contact ${companyName}${contact ? ` at ${escapeHtml(contact)}` : ''}.</div>
</body></html>`;
}

function buildRemittanceEmailHtml({ payment, settings, note }) {
  const invoiceList = payment.items.map(item => {
    const name = escapeHtml(item.invoice_number || item.description || 'Invoice');
    return `<li>${name}: ${formatMoney(item.amount_paid)}</li>`;
  }).join('');
  const noteHtml = note ? `<p>${escapeHtml(note).replace(/\r?\n/g, '<br>')}</p>` : '';
  return `<div style="font-family:Arial,sans-serif;max-width:600px;">
    <p>Hello ${escapeHtml(payment.vendor_contact || payment.vendor_name)},</p>
    <p>We sent a payment of <strong>${formatMoney(payment.amount)}</strong> on ${formatLongDate(payment.payment_date)}
      by ${escapeHtml(payment.payment_method || 'payment')}${payment.reference_number ? ` (reference ${escapeHtml(payment.reference_number)})` : ''}
      for the following:</p>
    <ul>${invoiceList}</ul>
    ${noteHtml}
    <p>The remittance advice is attached.</p>
    <p>Thank you,<br>${escapeHtml(settings.company_name || 'UTech')}</p>
  </div>`;
}

module.exports = {
  REMITTANCE_PDF_OPTIONS,
  RemittanceEmailError,
  publicSettings,
  getDefaultRecipients,
  validateRecipients,
  buildRemittanceSubject,
  buildRemittanceFilename,
  buildRemittanceHtml,
  buildRemittanceEmailHtml,
};
