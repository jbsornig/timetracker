const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const poLines = require('./po-line-billing');
const { createPoLineSubmissions } = require('./po-line-submissions');

const PROJECT_ID = 1;
const ENGINEER_ID = 10;
const OTHER_ENGINEER_ID = 11;
const DECEMBER = { period_start: '2026-12-01', period_end: '2026-12-31' };

// Mercedes PO 1013877091 layout: dollar lines at $1.00 each, the engineer paid $0.90 per unit
const LINES = [
  { line: 1, description: 'Concept and PLC Interface Spec', qty: 1000, engineer: ENGINEER_ID },
  { line: 2, description: 'IDPro Sealer Quality Inspection', qty: 13000, engineer: ENGINEER_ID },
  { line: 3, description: 'IDPro Show Position Acknowledge', qty: 13000, engineer: ENGINEER_ID },
  { line: 4, description: 'Someone else\'s line', qty: 2000, engineer: OTHER_ENGINEER_ID },
];

function createDatabase() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER, voided_date DATE);
    CREATE TABLE timesheets (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, project_id INTEGER, status TEXT DEFAULT 'draft',
      units REAL DEFAULT 0, amount REAL DEFAULT 0, invoice_id INTEGER, week_ending DATE, period_start DATE, period_end DATE);
    CREATE TABLE customer_po_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER, line_number INTEGER, description TEXT,
      engineer_id INTEGER, edi_uom TEXT DEFAULT '', edi_po_quantity REAL DEFAULT 0, edi_unit_price REAL DEFAULT 0, po_line_amount REAL DEFAULT 0);
  `);
  poLines.migratePoLineBilling(db);
  const insertLine = db.prepare(`INSERT INTO customer_po_lines
    (project_id, line_number, description, engineer_id, edi_uom, edi_po_quantity, edi_unit_price, po_line_amount, pay_per_unit)
    VALUES (?, ?, ?, ?, 'EA', ?, 1, ?, 0.9)`);
  LINES.forEach(l => insertLine.run(PROJECT_ID, l.line, l.description, l.engineer, l.qty, l.qty));
  return db;
}

function submit(db, lines, period = DECEMBER) {
  return createPoLineSubmissions(db, { user_id: ENGINEER_ID, project_id: PROJECT_ID, ...period, lines });
}

function submissionCount(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM timesheets').get().n;
}

describe('createPoLineSubmissions', () => {
  let db;
  beforeEach(() => { db = createDatabase(); });

  it('creates one submission per line, each priced from its own line', () => {
    const ids = submit(db, [{ po_line_number: 1, units: 1000 }, { po_line_number: 2, units: 5000 }]);
    assert.equal(ids.length, 2);
    const rows = db.prepare('SELECT po_line_number, units, amount, bill_unit_price, period_start, period_end, week_ending FROM timesheets ORDER BY po_line_number').all();
    assert.deepEqual(rows.map(r => ({ ...r })), [
      { po_line_number: 1, units: 1000, amount: 900, bill_unit_price: 1, ...DECEMBER, week_ending: '2026-12-31' },
      { po_line_number: 2, units: 5000, amount: 4500, bill_unit_price: 1, ...DECEMBER, week_ending: '2026-12-31' },
    ]);
  });

  it('skips lines left blank or zero', () => {
    const ids = submit(db, [{ po_line_number: 1, units: '' }, { po_line_number: 2, units: 0 }, { po_line_number: 3, units: '250' }]);
    assert.equal(ids.length, 1);
    assert.equal(db.prepare('SELECT po_line_number FROM timesheets').get().po_line_number, 3);
  });

  it('refuses when no line has units', () => {
    assert.throws(() => submit(db, [{ po_line_number: 1, units: '' }]), /Enter units on at least one PO line/);
  });

  it('refuses negative or non-numeric units', () => {
    assert.throws(() => submit(db, [{ po_line_number: 1, units: -5 }]), /Units on PO line 1 must be a positive number/);
    assert.throws(() => submit(db, [{ po_line_number: 2, units: 'abc' }]), /Units on PO line 2 must be a positive number/);
  });

  it('saves nothing when any line is over its remaining units', () => {
    assert.throws(() => submit(db, [{ po_line_number: 2, units: 500 }, { po_line_number: 1, units: 1001 }]), /Only 1000 units remain on PO line 1/);
    assert.equal(submissionCount(db), 0);
  });

  it('saves nothing when a line already has a submission this month', () => {
    submit(db, [{ po_line_number: 1, units: 100 }]);
    assert.throws(() => submit(db, [{ po_line_number: 2, units: 100 }, { po_line_number: 1, units: 50 }]), /PO line 1 already has a submission for this month/);
    assert.equal(submissionCount(db), 1);
  });

  it('allows the same line again in a different month', () => {
    submit(db, [{ po_line_number: 1, units: 100 }]);
    submit(db, [{ po_line_number: 1, units: 100 }], { period_start: '2027-01-01', period_end: '2027-01-31' });
    assert.equal(submissionCount(db), 2);
  });

  it('a rejected submission does not block the month', () => {
    submit(db, [{ po_line_number: 1, units: 100 }]);
    db.prepare("UPDATE timesheets SET status = 'rejected'").run();
    submit(db, [{ po_line_number: 1, units: 100 }]);
    assert.equal(submissionCount(db), 2);
  });

  it('refuses a line assigned to another engineer', () => {
    assert.throws(() => submit(db, [{ po_line_number: 4, units: 10 }]), /You are not assigned to PO line 4/);
    assert.equal(submissionCount(db), 0);
  });

  it('refuses the same line twice in one request', () => {
    assert.throws(() => submit(db, [{ po_line_number: 1, units: 10 }, { po_line_number: '1', units: 20 }]), /PO line 1 is listed twice/);
  });

  it('refuses a request that is not a list', () => {
    assert.throws(() => submit(db, 'x'), /Enter units on at least one PO line/);
  });
});
