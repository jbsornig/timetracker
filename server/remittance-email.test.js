const test = require('node:test');
const assert = require('node:assert');
const remittance = require('./remittance-email');

const settings = {
  company_name: 'UTech <Consulting>',
  company_address: '4048 Heron Drive',
  company_city_state_zip: 'Lapeer, MI 48446',
  company_phone: '810-441-9255',
  company_email: 'ap@utech.example',
  admin_notification_email: 'admin@utech.example',
  smtp_email: 'mailer@utech.example',
  smtp_password: 'secret',
};

const payment = {
  id: 7,
  vendor_name: 'Acme & Sons',
  vendor_email: 'billing@acme.example',
  vendor_contact: 'Pat Lee',
  vendor_address: '1 Main St',
  vendor_city_state_zip: 'Detroit, MI 48201',
  payment_date: '2026-12-01',
  amount: 1650,
  payment_method: 'ACH',
  reference_number: 'TRX-1',
  notes: 'Balance to follow <soon>',
  items: [
    { id: 1, invoice_number: 'INV-1', invoice_date: '2026-11-15', description: 'Repair', amount_billed: 1250, amount_paid: 1250 },
    { id: 2, invoice_number: 'INV-2', invoice_date: null, description: '<script>x</script>', amount_billed: 800, amount_paid: 400 },
  ],
};

test('the remittance PDF page lists every invoice and escapes what was typed', () => {
  const html = remittance.buildRemittanceHtml({ payment, settings });
  assert.match(html, /Remittance Advice/);
  assert.match(html, /INV-1/);
  assert.match(html, /\$1,650\.00/);
  assert.match(html, /\$2,050\.00/);
  assert.match(html, /Acme &amp; Sons/);
  assert.match(html, /UTech &lt;Consulting&gt;/);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /secret/);
});

test('subject and filename name the amount, the date and the vendor', () => {
  assert.strictEqual(remittance.buildRemittanceSubject({ payment, settings }),
    'Remittance Advice from UTech <Consulting> - $1,650.00 paid 12/1/2026');
  assert.strictEqual(remittance.buildRemittanceFilename(payment), 'Remittance - Acme & Sons - 2026-12-01.pdf');
});

test('the filename drops characters that are not allowed in file names', () => {
  assert.strictEqual(remittance.buildRemittanceFilename({ ...payment, vendor_name: 'A/B: "C"' }), 'Remittance - A-B- -C- - 2026-12-01.pdf');
});

test('the email body lists the invoices and includes the note, escaped', () => {
  const html = remittance.buildRemittanceEmailHtml({ payment, settings, note: 'Thanks <b>again</b>\nPat' });
  assert.match(html, /INV-1/);
  assert.match(html, /INV-2/);
  assert.match(html, /Thanks &lt;b&gt;again&lt;\/b&gt;<br>Pat/);
});

test('default recipients: the vendor, with a copy to the admin', () => {
  assert.deepStrictEqual(remittance.getDefaultRecipients(payment, settings), { to: 'billing@acme.example', cc: 'admin@utech.example' });
  assert.deepStrictEqual(remittance.getDefaultRecipients({ ...payment, vendor_email: null }, { smtp_email: 'mailer@utech.example' }),
    { to: '', cc: 'mailer@utech.example' });
});

test('validateRecipients needs a To address and rejects bad addresses or long notes', () => {
  assert.deepStrictEqual(remittance.validateRecipients({ to: 'a@x.com; b@x.com', cc: '', note: '' }),
    { toList: ['a@x.com', 'b@x.com'], ccList: [], note: '' });
  assert.throws(() => remittance.validateRecipients({ to: '' }), /at least one/i);
  assert.throws(() => remittance.validateRecipients({ to: 'a@x.com', cc: 'nope' }), /not a valid email address: nope/i);
  assert.throws(() => remittance.validateRecipients({ to: 'a@x.com', note: 'x'.repeat(2001) }), /too long/i);
});

test('publicSettings keeps only what the remittance shows, never mail credentials', () => {
  const shown = remittance.publicSettings(settings);
  assert.strictEqual(shown.company_name, settings.company_name);
  assert.strictEqual(shown.smtp_password, undefined);
  assert.strictEqual(shown.smtp_email, undefined);
  assert.strictEqual(shown.default_cc, 'admin@utech.example');
});
