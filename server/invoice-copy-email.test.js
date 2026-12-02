const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { addColumns, buildCopySubject, buildCopyEmailHtml, recordCopySent } = require('./invoice-copy-email');

const formatCurrency = (amount) => `$${amount.toFixed(2)}`;
const invoice = { id: 1, invoice_number: '5301', project_name: 'PO 123 - Support', customer_name: 'Acme', total_amount: 1500 };
const settings = { company_name: 'UTech' };

function createDb() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE invoices (id INTEGER PRIMARY KEY, invoice_number TEXT, emailed_at DATETIME)');
  db.prepare("INSERT INTO invoices (id, invoice_number) VALUES (1, '5301')").run();
  addColumns(db);
  return db;
}

test('uses the same subject as the customer invoice email', () => {
  assert.strictEqual(buildCopySubject({ invoice, settings }), 'Invoice #5301 from UTech - PO 123 - Support');
});

test('puts the note above the invoice summary', () => {
  const html = buildCopyEmailHtml({ invoice, settings, note: 'FYI\nfor your records', dueDateStr: '1/1/2027', formatCurrency });
  assert.ok(html.indexOf('FYI<br>for your records') < html.indexOf('Invoice Summary'));
  assert.ok(html.includes('$1500.00'));
  assert.ok(html.includes('Acme'));
});

test('escapes the note and invoice text', () => {
  const html = buildCopyEmailHtml({
    invoice: { ...invoice, project_name: '<b>x</b>' }, settings, note: '<script>', dueDateStr: '1/1/2027', formatCurrency,
  });
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<b>x</b>'));
});

test('leaves out the note paragraph when there is no note', () => {
  const html = buildCopyEmailHtml({ invoice, settings, note: '', dueDateStr: '1/1/2027', formatCurrency });
  assert.ok(html.trim().startsWith('<div') && html.indexOf('<p>') === html.indexOf('<p>Attached'));
});

test('records the copy without touching the official emailed status', () => {
  const db = createDb();
  recordCopySent(db, 1, 'pat@example.com');
  const row = db.prepare('SELECT emailed_at, copy_emailed_at, copy_emailed_to FROM invoices WHERE id = 1').get();
  assert.strictEqual(row.emailed_at, null);
  assert.ok(row.copy_emailed_at);
  assert.strictEqual(row.copy_emailed_to, 'pat@example.com');
});

test('adding the columns twice is harmless', () => {
  const db = createDb();
  addColumns(db);
  const columns = db.prepare('PRAGMA table_info(invoices)').all().map(c => c.name);
  assert.strictEqual(columns.filter(c => c === 'copy_emailed_at').length, 1);
});
