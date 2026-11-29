const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { moveInvoiceToProject, InvoiceMoveError } = require('./invoice-move');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE projects (id INTEGER PRIMARY KEY, customer_id INTEGER, po_number TEXT, po_amount REAL);
    CREATE TABLE invoices (id INTEGER PRIMARY KEY, project_id INTEGER, invoice_number TEXT, total_amount REAL,
      status TEXT, voided_date TEXT);
    CREATE TABLE timesheets (id INTEGER PRIMARY KEY, project_id INTEGER, invoice_id INTEGER);
    CREATE TABLE timesheet_entries (id INTEGER PRIMARY KEY, timesheet_id INTEGER, invoice_id INTEGER);
    CREATE TABLE invoice_po_line_items (id INTEGER PRIMARY KEY, invoice_id INTEGER);
    INSERT INTO projects VALUES (1, 212, '1013874757', 34042.5), (2, 212, 'PO 1013875005', 185130),
      (3, 99, 'PO 999', 0), (4, 212, 'PO 777', 1000);
    INSERT INTO invoices VALUES (10, 1, 'HIST-1006', 14356.5, 'paid', NULL), (11, 1, 'HIST-1007', 19686, 'paid', NULL),
      (12, 2, '5035', 150220.5, 'paid', NULL), (13, 1, 'HIST-9', 50, 'voided', '2026-03-01');
  `);
  return db;
}

function getProjectId(db, invoiceId) {
  return db.prepare('SELECT project_id FROM invoices WHERE id = ?').get(invoiceId).project_id;
}

test('moves an invoice to another project for the same customer', () => {
  const db = makeDb();
  const result = moveInvoiceToProject(db, 10, 2);
  assert.deepStrictEqual(result, { invoice_number: 'HIST-1006', from_project_id: 1, to_project_id: 2, remaining_budget: 20553 });
  assert.strictEqual(getProjectId(db, 10), 2);
});

test('refuses a move that would take the PO past its amount', () => {
  const db = makeDb();
  moveInvoiceToProject(db, 10, 2);
  moveInvoiceToProject(db, 11, 2);
  db.prepare("INSERT INTO invoices VALUES (14, 1, 'HIST-X', 1000, 'paid', NULL)").run();
  assert.throws(() => moveInvoiceToProject(db, 14, 2), (err) => err instanceof InvoiceMoveError && /PO 1013875005/.test(err.message));
  assert.strictEqual(getProjectId(db, 14), 1);
});

test('a project with no PO amount has no budget limit', () => {
  const db = makeDb();
  db.prepare('UPDATE projects SET customer_id = 212 WHERE id = 3').run();
  assert.strictEqual(moveInvoiceToProject(db, 10, 3).remaining_budget, null);
});

test('refuses a project that belongs to another customer', () => {
  const db = makeDb();
  assert.throws(() => moveInvoiceToProject(db, 10, 3), /different customer/);
});

test('refuses an invoice built from timesheets', () => {
  const db = makeDb();
  db.prepare('INSERT INTO timesheets VALUES (1, 1, 10)').run();
  assert.throws(() => moveInvoiceToProject(db, 10, 2), /timesheets/);
});

test('refuses an invoice with timesheet entries or PO line items', () => {
  const db = makeDb();
  db.prepare('INSERT INTO timesheet_entries VALUES (1, 5, 10)').run();
  db.prepare('INSERT INTO invoice_po_line_items VALUES (1, 11)').run();
  assert.throws(() => moveInvoiceToProject(db, 10, 2), /timesheets/);
  assert.throws(() => moveInvoiceToProject(db, 11, 2), /PO line/);
});

test('refuses voided invoices, missing records and same-project moves', () => {
  const db = makeDb();
  assert.throws(() => moveInvoiceToProject(db, 13, 2), /voided/);
  assert.throws(() => moveInvoiceToProject(db, 999, 2), (err) => err.status === 404);
  assert.throws(() => moveInvoiceToProject(db, 10, 999), (err) => err.status === 404);
  assert.throws(() => moveInvoiceToProject(db, 10, 1), /already/);
});
