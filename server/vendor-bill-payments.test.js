const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const bills = require('./vendor-bill-payments');

function makeDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE vendors (id INTEGER PRIMARY KEY, name TEXT NOT NULL, contact_name TEXT, email TEXT,
    phone TEXT, address TEXT, city_state_zip TEXT, payment_terms TEXT, notes TEXT);
    INSERT INTO vendors (id, name, address, city_state_zip) VALUES (1, 'Acme Insurance', '1 Main St', 'Detroit, MI 48201'), (2, 'Cloud Co', NULL, NULL);`);
  bills.createTables(db);
  return db;
}

const validInput = {
  vendor_id: 1,
  payment_date: '2026-12-01',
  payment_method: 'ACH',
  reference_number: 'TRX-881',
  notes: 'Annual policy',
  items: [
    { invoice_number: 'INV-100', invoice_date: '2026-11-15', description: 'Liability policy', amount_billed: 1200, amount_paid: 1200 },
    { invoice_number: 'INV-101', invoice_date: '2026-11-20', amount_billed: 500, amount_paid: 250.255 },
  ],
};

test('createPayment stores the payment with its invoices and totals the amount paid', () => {
  const db = makeDb();
  const id = bills.createPayment(db, validInput);
  const payment = bills.getPayment(db, id);
  assert.strictEqual(payment.vendor_name, 'Acme Insurance');
  assert.strictEqual(payment.vendor_address, '1 Main St');
  assert.strictEqual(payment.amount, 1450.26);
  assert.deepStrictEqual(payment.items.map(i => [i.invoice_number, i.amount_billed, i.amount_paid]), [
    ['INV-100', 1200, 1200],
    ['INV-101', 500, 250.26],
  ]);
});

test('amount billed defaults to the amount paid', () => {
  const db = makeDb();
  const id = bills.createPayment(db, { ...validInput, items: [{ invoice_number: 'X1', amount_paid: 75 }] });
  assert.strictEqual(bills.getPayment(db, id).items[0].amount_billed, 75);
});

test('rejects a payment with no vendor, a bad date, no invoices, or an invoice with nothing paid', () => {
  const db = makeDb();
  const cases = [
    [{ ...validInput, vendor_id: null }, /vendor/i],
    [{ ...validInput, vendor_id: 99 }, /vendor/i],
    [{ ...validInput, payment_date: '12/01/2026' }, /payment date/i],
    [{ ...validInput, items: [] }, /at least one/i],
    [{ ...validInput, items: [{ invoice_number: 'A', amount_paid: 0 }] }, /amount paid/i],
    [{ ...validInput, items: [{ invoice_number: '', description: '', amount_paid: 10 }] }, /invoice number or a description/i],
    [{ ...validInput, items: [{ invoice_number: 'A', amount_paid: 10, invoice_date: 'soon' }] }, /invoice date/i],
  ];
  for (const [input, message] of cases) {
    assert.throws(() => bills.createPayment(db, input), err => err instanceof bills.BillPaymentError && message.test(err.message));
  }
  assert.strictEqual(bills.listPayments(db).length, 0);
});

test('updatePayment replaces the invoices and the total', () => {
  const db = makeDb();
  const id = bills.createPayment(db, validInput);
  bills.updatePayment(db, id, { ...validInput, vendor_id: 2, items: [{ invoice_number: 'C-9', amount_paid: 30 }] });
  const payment = bills.getPayment(db, id);
  assert.strictEqual(payment.vendor_name, 'Cloud Co');
  assert.strictEqual(payment.amount, 30);
  assert.deepStrictEqual(payment.items.map(i => i.invoice_number), ['C-9']);
});

test('updatePayment and deletePayment report a missing payment', () => {
  const db = makeDb();
  assert.throws(() => bills.updatePayment(db, 5, validInput), err => err.status === 404);
  assert.throws(() => bills.deletePayment(db, 5), err => err.status === 404);
});

test('deletePayment removes the payment and its invoices', () => {
  const db = makeDb();
  const id = bills.createPayment(db, validInput);
  bills.deletePayment(db, id);
  assert.strictEqual(bills.getPayment(db, id), null);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM vendor_bill_payment_items').get().n, 0);
});

test('listPayments is newest first, can filter by vendor, and lists the invoice numbers', () => {
  const db = makeDb();
  bills.createPayment(db, { ...validInput, payment_date: '2026-10-01' });
  bills.createPayment(db, { ...validInput, vendor_id: 2, payment_date: '2026-11-01', items: [{ invoice_number: 'C-1', amount_paid: 10 }] });
  assert.deepStrictEqual(bills.listPayments(db).map(p => [p.payment_date, p.vendor_name, p.invoice_numbers]), [
    ['2026-11-01', 'Cloud Co', 'C-1'],
    ['2026-10-01', 'Acme Insurance', 'INV-100, INV-101'],
  ]);
  assert.deepStrictEqual(bills.listPayments(db, { vendorId: 2 }).map(p => p.vendor_name), ['Cloud Co']);
});

test('countForVendor tells whether a vendor has bill payments', () => {
  const db = makeDb();
  bills.createPayment(db, validInput);
  assert.strictEqual(bills.countForVendor(db, 1), 1);
  assert.strictEqual(bills.countForVendor(db, 2), 0);
});

test('paymentDates gives the stored and the new payment date for the closed-year check', () => {
  const db = makeDb();
  const id = bills.createPayment(db, validInput);
  assert.deepStrictEqual(bills.paymentDates(db, { params: { id: String(id) }, body: { payment_date: '2027-01-02' } }), ['2026-12-01', '2027-01-02']);
  assert.deepStrictEqual(bills.paymentDates(db, { params: {}, body: {} }), [undefined, undefined]);
});

test('recordEmailed stamps who the remittance went to and when, and survives a second createTables', () => {
  const db = makeDb();
  const id = bills.createPayment(db, validInput);
  bills.createTables(db);
  bills.recordEmailed(db, id, 'billing@acme.example, admin@utech.example');
  const payment = bills.getPayment(db, id);
  assert.strictEqual(payment.emailed_to, 'billing@acme.example, admin@utech.example');
  assert.match(payment.emailed_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.strictEqual(bills.listPayments(db)[0].emailed_to, 'billing@acme.example, admin@utech.example');
});

test('getPayment includes the vendor email for the default recipient', () => {
  const db = makeDb();
  db.prepare("UPDATE vendors SET email = 'billing@acme.example' WHERE id = 1").run();
  const id = bills.createPayment(db, validInput);
  assert.strictEqual(bills.getPayment(db, id).vendor_email, 'billing@acme.example');
});
