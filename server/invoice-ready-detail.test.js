const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { getReadyDetail, splitOvertime } = require('./invoice-ready-detail');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE projects (
      id INTEGER PRIMARY KEY, name TEXT, po_number TEXT, project_type TEXT, overtime_type TEXT,
      requires_daily_logs INTEGER, customer_id INTEGER
    );
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE engineer_projects (
      user_id INTEGER, project_id INTEGER, bill_rate REAL, ot_bill_rate REAL, monthly_bill REAL,
      total_payment REAL
    );
    CREATE TABLE timesheets (
      id INTEGER PRIMARY KEY, user_id INTEGER, project_id INTEGER, status TEXT, week_ending TEXT,
      ot_hours REAL, invoice_id INTEGER, amount REAL, percentage REAL, units REAL,
      period_start TEXT, period_end TEXT
    );
    CREATE TABLE timesheet_entries (
      id INTEGER PRIMARY KEY, timesheet_id INTEGER, entry_date TEXT, hours REAL, invoice_id INTEGER
    );
    INSERT INTO customers VALUES (1, 'Ford');
    INSERT INTO projects VALUES (1, 'Reliability', 'PO 1013875547', 'hourly', 'weekly_40', 1, 1);
    INSERT INTO users VALUES (1, 'Matt Holland'), (2, 'Dave Claire');
    INSERT INTO engineer_projects VALUES (1, 1, 102, 153, NULL, NULL), (2, 1, 120, 0, NULL, NULL);
    INSERT INTO timesheets (id, user_id, project_id, status, week_ending) VALUES
      (10, 1, 1, 'approved', '2026-12-06'),
      (11, 1, 1, 'approved', '2026-12-13'),
      (12, 2, 1, 'submitted', '2026-12-13'),
      (13, 2, 1, 'draft', '2026-12-20'),
      (14, 1, 1, 'approved', '2026-11-29');
    INSERT INTO timesheet_entries (timesheet_id, entry_date, hours, invoice_id) VALUES
      (10, '2026-11-30', 8, NULL), (10, '2026-12-01', 10, NULL), (10, '2026-12-02', 10.25, NULL),
      (11, '2026-12-07', 10, NULL), (11, '2026-12-08', 10, NULL), (11, '2026-12-09', 10, NULL),
      (11, '2026-12-10', 10, NULL), (11, '2026-12-11', 5, NULL),
      (12, '2026-12-08', 8, NULL),
      (14, '2026-11-24', 8, 99);
  `);
  return db;
}

test('lists each approved timesheet with only the hours dated inside the period', () => {
  const detail = getReadyDetail(makeDb(), 1, '2026-12-01', '2026-12-31');
  assert.deepStrictEqual(detail.lines.map((l) => [l.timesheet_id, l.week_ending, l.hours]), [
    [10, '2026-12-06', 20.25],
    [11, '2026-12-13', 45],
  ]);
  assert.strictEqual(detail.lines[0].first_date, '2026-12-01');
  assert.strictEqual(detail.lines[0].amount, 20.25 * 102);
});

test('splits weekly overtime past 40 hours at the overtime bill rate', () => {
  const [, week] = getReadyDetail(makeDb(), 1, '2026-12-01', '2026-12-31').lines;
  assert.strictEqual(week.regular_hours, 40);
  assert.strictEqual(week.ot_hours, 5);
  assert.strictEqual(week.amount, 40 * 102 + 5 * 153);
});

test('lists timesheets in the period that are not approved yet', () => {
  const detail = getReadyDetail(makeDb(), 1, '2026-12-01', '2026-12-31');
  assert.deepStrictEqual(detail.not_ready.map((t) => [t.timesheet_id, t.status, t.hours]), [
    [12, 'submitted', 8],
    [13, 'draft', 0],
  ]);
});

test('already-invoiced days are left out', () => {
  const detail = getReadyDetail(makeDb(), 1, '2026-11-01', '2026-11-30');
  assert.deepStrictEqual(detail.lines.map((l) => [l.timesheet_id, l.hours]), [[10, 8]]);
});

test('unknown project returns null', () => {
  assert.strictEqual(getReadyDetail(makeDb(), 999, '2026-12-01', '2026-12-31'), null);
});

test('splitOvertime: daily overtime past 8 hours a day', () => {
  const split = splitOvertime({
    entries: [{ hours: 10 }, { hours: 6 }],
    overtimeType: 'daily_8', isMonthlyTimesheet: false, timesheetOtHours: 0, otBillRate: 150,
  });
  assert.deepStrictEqual(split, { hours: 16, regularHours: 14, otHours: 2 });
});

test('splitOvertime: no overtime rate means every hour is regular', () => {
  const split = splitOvertime({
    entries: [{ hours: 50 }],
    overtimeType: 'weekly_40', isMonthlyTimesheet: false, timesheetOtHours: 0, otBillRate: 0,
  });
  assert.deepStrictEqual(split, { hours: 50, regularHours: 50, otHours: 0 });
});
