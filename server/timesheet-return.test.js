const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { addColumns, getReturnBlockedReason, returnTimesheet, ReturnError } = require('./timesheet-return');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE invoices (id INTEGER PRIMARY KEY, invoice_number TEXT, status TEXT);
    CREATE TABLE timesheets (
      id INTEGER PRIMARY KEY, status TEXT, invoice_id INTEGER, paid_date TEXT,
      approved_at TEXT, approved_by INTEGER, submitted_at TEXT
    );
    CREATE TABLE timesheet_entries (id INTEGER PRIMARY KEY, timesheet_id INTEGER, hours REAL, invoice_id INTEGER);
    INSERT INTO invoices VALUES (1, '5367', 'unpaid'), (2, '5368', 'voided');
    INSERT INTO timesheets (id, status, approved_at, approved_by, submitted_at) VALUES
      (10, 'approved', '2026-12-11 21:08:49', 1, '2026-12-11 20:00:00'),
      (11, 'submitted', NULL, NULL, '2026-12-11 20:00:00'),
      (12, 'draft', NULL, NULL, NULL);
    INSERT INTO timesheet_entries (timesheet_id, hours) VALUES (10, 8), (10, 0);
  `);
  addColumns(db);
  return db;
}

test('an approved, uninvoiced, unpaid timesheet can be returned', () => {
  assert.strictEqual(getReturnBlockedReason(makeDb(), 10), null);
});

test('only approved timesheets can be returned', () => {
  const db = makeDb();
  assert.match(getReturnBlockedReason(db, 11), /only approved timesheets/i);
  assert.match(getReturnBlockedReason(db, 12), /only approved timesheets/i);
  assert.match(getReturnBlockedReason(db, 999), /not found/i);
});

test('a day already on an invoice blocks the return and names the invoice', () => {
  const db = makeDb();
  db.prepare('UPDATE timesheet_entries SET invoice_id = 1 WHERE hours = 8').run();
  assert.match(getReturnBlockedReason(db, 10), /already on invoice 5367/);
});

test('a timesheet billed as a whole blocks the return too', () => {
  const db = makeDb();
  db.prepare('UPDATE timesheets SET invoice_id = 1 WHERE id = 10').run();
  assert.match(getReturnBlockedReason(db, 10), /already on invoice 5367/);
});

test('a voided invoice does not block the return', () => {
  const db = makeDb();
  db.prepare('UPDATE timesheet_entries SET invoice_id = 2').run();
  assert.strictEqual(getReturnBlockedReason(db, 10), null);
});

test('a paid timesheet blocks the return and names the pay date', () => {
  const db = makeDb();
  db.prepare("UPDATE timesheets SET paid_date = '2026-12-12' WHERE id = 10").run();
  assert.match(getReturnBlockedReason(db, 10), /already paid on Dec 12, 2026/);
});

test('returning puts the timesheet back to draft and records when', () => {
  const db = makeDb();
  returnTimesheet(db, 10, 7);
  const ts = db.prepare('SELECT * FROM timesheets WHERE id = 10').get();
  assert.strictEqual(ts.status, 'draft');
  assert.strictEqual(ts.approved_at, null);
  assert.strictEqual(ts.approved_by, null);
  assert.strictEqual(ts.submitted_at, null);
  assert.ok(ts.returned_at);
  assert.strictEqual(ts.returned_by, 7);
});

test('returning a blocked timesheet throws and changes nothing', () => {
  const db = makeDb();
  db.prepare("UPDATE timesheets SET paid_date = '2026-12-12' WHERE id = 10").run();
  assert.throws(() => returnTimesheet(db, 10, 7), ReturnError);
  assert.strictEqual(db.prepare('SELECT status FROM timesheets WHERE id = 10').get().status, 'approved');
});

test('addColumns can run twice', () => {
  const db = makeDb();
  addColumns(db);
  const names = db.prepare('PRAGMA table_info(timesheets)').all().map((c) => c.name);
  assert.ok(names.includes('returned_at') && names.includes('returned_by'));
});
