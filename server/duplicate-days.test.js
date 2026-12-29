const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const {
  findDuplicateDays, findBillableDuplicateDays, findNewDuplicateDays, describeDuplicateDays,
} = require('./duplicate-days');

const MARK = 1;
const CEDRIC = 2;

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE invoices (id INTEGER PRIMARY KEY, invoice_number TEXT);
    CREATE TABLE timesheets (id INTEGER PRIMARY KEY, user_id INTEGER, project_id INTEGER, status TEXT, week_ending TEXT);
    CREATE TABLE timesheet_entries (id INTEGER PRIMARY KEY, timesheet_id INTEGER, entry_date TEXT, hours REAL, invoice_id INTEGER);
    INSERT INTO users VALUES (${MARK}, 'Mark Seale'), (${CEDRIC}, 'Cedric Simmons');
    INSERT INTO invoices VALUES (384, '5238'), (450, '5304');
    INSERT INTO timesheets VALUES
      (10, ${MARK}, 1, 'approved', '2026-09-06'),
      (11, ${MARK}, 1, 'approved', '2026-09-06');
    INSERT INTO timesheet_entries (timesheet_id, entry_date, hours, invoice_id) VALUES
      (10, '2026-08-31', 4, 384), (10, '2026-09-01', 0, NULL),
      (11, '2026-08-31', 2, NULL), (11, '2026-09-01', 5, 450);
  `);
  return db;
}

function addSheet(db, { id, userId = MARK, projectId = 1, status = 'approved', date = '2026-08-31', hours = 8, invoiceId = null }) {
  db.prepare('INSERT INTO timesheets VALUES (?, ?, ?, ?, ?)').run(id, userId, projectId, status, '2026-09-06');
  db.prepare('INSERT INTO timesheet_entries (timesheet_id, entry_date, hours, invoice_id) VALUES (?, ?, ?, ?)').run(id, date, hours, invoiceId);
}

test('finds a day with hours on two timesheets and ignores days left at zero', () => {
  const days = findDuplicateDays(makeDb(), 11);
  assert.deepStrictEqual(days.map((d) => [d.entry_date, d.hours, d.other_timesheet_id, d.other_hours, d.other_invoice_number]), [
    ['2026-08-31', 2, 10, 4, '5238'],
  ]);
});

test('another engineer, another PO, or a rejected timesheet is not a duplicate', () => {
  const db = makeDb();
  addSheet(db, { id: 20, userId: CEDRIC });
  addSheet(db, { id: 21, projectId: 2 });
  addSheet(db, { id: 22, status: 'rejected' });
  assert.deepStrictEqual(findDuplicateDays(db, 20), []);
  assert.deepStrictEqual(findDuplicateDays(db, 21), []);
  assert.strictEqual(findDuplicateDays(db, 11).length, 1);
});

test('drafts count by default but can be left out for approval', () => {
  const db = makeDb();
  addSheet(db, { id: 30, userId: CEDRIC, status: 'draft' });
  addSheet(db, { id: 31, userId: CEDRIC, status: 'submitted' });
  assert.strictEqual(findDuplicateDays(db, 31).length, 1);
  assert.deepStrictEqual(findDuplicateDays(db, 31, { includeDrafts: false }), []);
});

test('billable duplicates list the uninvoiced day whose twin is already invoiced', () => {
  const days = findBillableDuplicateDays(makeDb(), 1, '2026-01-01', '2026-12-31');
  assert.deepStrictEqual(days.map((d) => [d.engineer_name, d.timesheet_id, d.entry_date]), [['Mark Seale', 11, '2026-08-31']]);
  assert.deepStrictEqual(findBillableDuplicateDays(makeDb(), 1, '2026-09-01', '2026-09-30'), []);
});

test('two uninvoiced timesheets for the same day are listed once', () => {
  const db = makeDb();
  addSheet(db, { id: 40, userId: CEDRIC });
  addSheet(db, { id: 41, userId: CEDRIC });
  const days = findBillableDuplicateDays(db, 1, '2026-08-01', '2026-08-31').filter((d) => d.engineer_name === 'Cedric Simmons');
  assert.deepStrictEqual(days.map((d) => d.timesheet_id), [41]);
});

test('only newly created duplicates are reported after a save', () => {
  const [day] = findDuplicateDays(makeDb(), 11);
  const other = { ...day, entry_date: '2026-09-01' };
  assert.deepStrictEqual(findNewDuplicateDays([day], [day, other]), [other]);
  assert.deepStrictEqual(findNewDuplicateDays([day], [day]), []);
});

test('describes the day in plain words, with the invoice number only when asked', () => {
  const [day] = findDuplicateDays(makeDb(), 11);
  assert.deepStrictEqual(describeDuplicateDays([day], { showInvoice: true }),
    ['Mon, Aug 31: 2 hours here, and 4 hours on another timesheet that is already on invoice 5238']);
  assert.deepStrictEqual(describeDuplicateDays([{ ...day, hours: 1 }]),
    ['Mon, Aug 31: 1 hour here, and 4 hours on another timesheet that is already billed']);
  assert.deepStrictEqual(describeDuplicateDays([{ ...day, other_invoice_id: null, other_invoice_number: null, other_status: 'submitted' }], { showName: true }),
    ['Mark Seale, Mon, Aug 31: 2 hours here, and 4 hours on another submitted timesheet']);
});
