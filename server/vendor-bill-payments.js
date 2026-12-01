// Business bills paid to vendors without a purchase order (insurance, software, a
// subcontractor's invoice). One payment can cover several of the vendor's invoices.
// Each payment is a record plus the source of a printable remittance advice for the vendor.

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT_LENGTH = 500;

class BillPaymentError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function createTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vendor_bill_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      payment_date DATE NOT NULL,
      amount REAL NOT NULL,
      payment_method TEXT,
      reference_number TEXT,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vendor_id) REFERENCES vendors(id)
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS vendor_bill_payment_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL,
      invoice_number TEXT,
      invoice_date DATE,
      description TEXT,
      amount_billed REAL NOT NULL,
      amount_paid REAL NOT NULL,
      FOREIGN KEY (payment_id) REFERENCES vendor_bill_payments(id) ON DELETE CASCADE
    )
  `);
  // Added when remittances could be emailed
  const columns = db.prepare('PRAGMA table_info(vendor_bill_payments)').all().map(c => c.name);
  if (!columns.includes('emailed_at')) db.exec('ALTER TABLE vendor_bill_payments ADD COLUMN emailed_at DATETIME');
  if (!columns.includes('emailed_to')) db.exec('ALTER TABLE vendor_bill_payments ADD COLUMN emailed_to TEXT');
}

function roundCents(value) {
  return Math.round(value * 100) / 100;
}

function cleanText(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text ? text.slice(0, MAX_TEXT_LENGTH) : null;
}

function isValidDate(value) {
  return typeof value === 'string' && DATE_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
}

function validateItem(item, index) {
  const label = `Invoice ${index + 1}`;
  const invoiceNumber = cleanText(item.invoice_number);
  const description = cleanText(item.description);
  if (!invoiceNumber && !description) {
    throw new BillPaymentError(`${label} needs an invoice number or a description`);
  }
  const amountPaid = roundCents(Number(item.amount_paid));
  if (!(amountPaid > 0)) throw new BillPaymentError(`${label}: amount paid must be more than $0`);
  const billedInput = item.amount_billed === '' || item.amount_billed == null ? amountPaid : Number(item.amount_billed);
  const amountBilled = roundCents(billedInput);
  if (!(amountBilled >= 0)) throw new BillPaymentError(`${label}: amount billed can't be negative`);
  const invoiceDate = cleanText(item.invoice_date);
  if (invoiceDate && !isValidDate(invoiceDate)) throw new BillPaymentError(`${label}: invoice date must be a date`);
  return { invoice_number: invoiceNumber, invoice_date: invoiceDate, description, amount_billed: amountBilled, amount_paid: amountPaid };
}

function validatePayment(db, input) {
  const vendorId = Number(input.vendor_id);
  const vendor = vendorId ? db.prepare('SELECT id FROM vendors WHERE id = ?').get(vendorId) : null;
  if (!vendor) throw new BillPaymentError('Choose the vendor you paid');
  if (!isValidDate(input.payment_date)) throw new BillPaymentError('Enter the payment date');
  const rawItems = Array.isArray(input.items) ? input.items : [];
  if (rawItems.length === 0) throw new BillPaymentError('Add at least one invoice that this payment covers');
  const items = rawItems.map(validateItem);
  return {
    vendor_id: vendorId,
    payment_date: input.payment_date,
    amount: roundCents(items.reduce((sum, item) => sum + item.amount_paid, 0)),
    payment_method: cleanText(input.payment_method),
    reference_number: cleanText(input.reference_number),
    notes: cleanText(input.notes),
    items,
  };
}

function insertItems(db, paymentId, items) {
  const insert = db.prepare(`
    INSERT INTO vendor_bill_payment_items (payment_id, invoice_number, invoice_date, description, amount_billed, amount_paid)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  items.forEach(item => insert.run(paymentId, item.invoice_number, item.invoice_date, item.description, item.amount_billed, item.amount_paid));
}

function assertExists(db, id) {
  if (!db.prepare('SELECT id FROM vendor_bill_payments WHERE id = ?').get(id)) {
    throw new BillPaymentError('Bill payment not found', 404);
  }
}

function createPayment(db, input) {
  const payment = validatePayment(db, input);
  return db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO vendor_bill_payments (vendor_id, payment_date, amount, payment_method, reference_number, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(payment.vendor_id, payment.payment_date, payment.amount, payment.payment_method, payment.reference_number, payment.notes);
    insertItems(db, result.lastInsertRowid, payment.items);
    return Number(result.lastInsertRowid);
  })();
}

function updatePayment(db, id, input) {
  assertExists(db, id);
  const payment = validatePayment(db, input);
  db.transaction(() => {
    db.prepare(`
      UPDATE vendor_bill_payments
      SET vendor_id = ?, payment_date = ?, amount = ?, payment_method = ?, reference_number = ?, notes = ?
      WHERE id = ?
    `).run(payment.vendor_id, payment.payment_date, payment.amount, payment.payment_method, payment.reference_number, payment.notes, id);
    db.prepare('DELETE FROM vendor_bill_payment_items WHERE payment_id = ?').run(id);
    insertItems(db, id, payment.items);
  })();
}

function deletePayment(db, id) {
  assertExists(db, id);
  db.transaction(() => {
    db.prepare('DELETE FROM vendor_bill_payment_items WHERE payment_id = ?').run(id);
    db.prepare('DELETE FROM vendor_bill_payments WHERE id = ?').run(id);
  })();
}

function listPayments(db, { vendorId = null } = {}) {
  return db.prepare(`
    SELECT bp.*, v.name AS vendor_name,
      (SELECT GROUP_CONCAT(COALESCE(invoice_number, description), ', ')
         FROM (SELECT invoice_number, description FROM vendor_bill_payment_items WHERE payment_id = bp.id ORDER BY id)
      ) AS invoice_numbers
    FROM vendor_bill_payments bp
    JOIN vendors v ON v.id = bp.vendor_id
    WHERE ? IS NULL OR bp.vendor_id = ?
    ORDER BY bp.payment_date DESC, bp.id DESC
  `).all(vendorId, vendorId);
}

function getPayment(db, id) {
  const payment = db.prepare(`
    SELECT bp.*, v.name AS vendor_name, v.contact_name AS vendor_contact, v.email AS vendor_email,
      v.phone AS vendor_phone, v.address AS vendor_address, v.city_state_zip AS vendor_city_state_zip
    FROM vendor_bill_payments bp
    JOIN vendors v ON v.id = bp.vendor_id
    WHERE bp.id = ?
  `).get(id);
  if (!payment) return null;
  const items = db.prepare('SELECT * FROM vendor_bill_payment_items WHERE payment_id = ? ORDER BY id').all(id);
  return { ...payment, items };
}

// Remembers the latest time the remittance was emailed, and to whom
function recordEmailed(db, id, recipients) {
  db.prepare("UPDATE vendor_bill_payments SET emailed_at = datetime('now'), emailed_to = ? WHERE id = ?").run(recipients, id);
}

function countForVendor(db, vendorId) {
  return db.prepare('SELECT COUNT(*) AS count FROM vendor_bill_payments WHERE vendor_id = ?').get(vendorId).count;
}

// Dates for the closed-year guard: the stored payment date and the one being saved
function paymentDates(db, req) {
  const existing = req.params?.id
    ? db.prepare('SELECT payment_date FROM vendor_bill_payments WHERE id = ?').get(req.params.id)
    : null;
  return [existing?.payment_date, req.body?.payment_date];
}

module.exports = {
  BillPaymentError,
  createTables,
  createPayment,
  updatePayment,
  deletePayment,
  listPayments,
  getPayment,
  countForVendor,
  recordEmailed,
  paymentDates,
};
