const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { findLateTimesheets } = require('./payroll-late-timesheets');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, pay_delay_months INTEGER DEFAULT 0);
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT, project_type TEXT);
    CREATE TABLE timesheets (id INTEGER PRIMARY KEY, user_id INTEGER, project_id INTEGER, status TEXT,
      approved_at TEXT, paid_date TEXT);
    CREATE TABLE timesheet_entries (id INTEGER PRIMARY KEY, timesheet_id INTEGER, entry_date TEXT, hours REAL);
    CREATE TABLE engineer_payments (id INTEGER PRIMARY KEY, user_id INTEGER, amount REAL, payment_date TEXT,
      payment_type TEXT, period_start TEXT, period_end TEXT, created_at TEXT, covered_timesheet_ids TEXT);
    INSERT INTO users (id, name, pay_delay_months) VALUES (1, 'Sam', 0), (2, 'Month Behind', 1);
    INSERT INTO projects VALUES (1, 'Hourly job', 'hourly'), (2, 'Fixed job', 'fixed_price');
  `);
  return db;
}

function addPayroll(db, userId, start, end, createdAt, type = 'payroll') {
  db.prepare(`INSERT INTO engineer_payments (user_id, amount, payment_date, payment_type, period_start, period_end, created_at)
    VALUES (?, 100, ?, ?, ?, ?, ?)`).run(userId, createdAt.slice(0, 10), type, start, end, createdAt);
}

let nextId = 1;
function addTimesheet(db, userId, entries, { projectId = 1, status = 'approved', approvedAt, paidDate = null }) {
  const id = nextId++;
  db.prepare('INSERT INTO timesheets (id, user_id, project_id, status, approved_at, paid_date) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, userId, projectId, status, approvedAt, paidDate);
  entries.forEach(([date, hours]) =>
    db.prepare('INSERT INTO timesheet_entries (timesheet_id, entry_date, hours) VALUES (?, ?, ?)').run(id, date, hours));
  return id;
}

const ids = (list) => list.map((l) => l.timesheet_id);

test('Sam: October timesheet approved after October payroll ran shows in November', () => {
  const db = makeDb();
  addPayroll(db, 1, '2026-10-01', '2026-10-31', '2026-10-30 12:10:36');
  const late = addTimesheet(db, 1, [['2026-10-31', 232]], { approvedAt: '2026-11-30 18:43:00' });
  const result = findLateTimesheets(db, '2026-11-01');
  assert.deepStrictEqual(result, [{ user_id: 1, timesheet_id: late, start: '2026-10-31', end: '2026-10-31' }]);
});

test('a timesheet approved before its payroll ran is not late (paid but never stamped)', () => {
  const db = makeDb();
  addTimesheet(db, 1, [['2026-02-28', 72]], { approvedAt: '2026-04-13 21:36:02' });
  addPayroll(db, 1, '2026-02-01', '2026-02-28', '2026-04-22 03:41:55');
  assert.deepStrictEqual(findLateTimesheets(db, '2026-11-01'), []);
});

test('dates no payroll covered are left to the carry-forward rule', () => {
  const db = makeDb();
  addPayroll(db, 1, '2026-09-01', '2026-09-30', '2026-09-30 10:00:00');
  addTimesheet(db, 1, [['2026-06-15', 40]], { approvedAt: '2026-11-30 10:00:00' });
  assert.deepStrictEqual(findLateTimesheets(db, '2026-11-01'), []);
});

test('only counts unpaid, approved, hourly timesheets dated before the period', () => {
  const db = makeDb();
  addPayroll(db, 1, '2026-10-01', '2026-10-31', '2026-10-30 10:00:00');
  const approvedAt = '2026-11-30 10:00:00';
  addTimesheet(db, 1, [['2026-10-20', 8]], { approvedAt, paidDate: '2026-12-01' });
  addTimesheet(db, 1, [['2026-10-20', 8]], { approvedAt, status: 'submitted' });
  addTimesheet(db, 1, [['2026-10-20', 8]], { approvedAt, projectId: 2 });
  addTimesheet(db, 1, [['2026-10-20', 0]], { approvedAt });
  addTimesheet(db, 1, [['2026-11-03', 8]], { approvedAt });
  assert.deepStrictEqual(findLateTimesheets(db, '2026-11-01'), []);
});

test('advances do not count as a payroll that covered the dates', () => {
  const db = makeDb();
  addPayroll(db, 1, '2026-10-01', '2026-10-31', '2026-10-30 10:00:00', 'advance');
  addTimesheet(db, 1, [['2026-10-20', 8]], { approvedAt: '2026-11-30 10:00:00' });
  assert.deepStrictEqual(findLateTimesheets(db, '2026-11-01'), []);
});

test('engineers paid a month behind: the payroll labeled November covered October work', () => {
  const db = makeDb();
  addPayroll(db, 2, '2026-11-01', '2026-11-30', '2026-11-28 10:00:00');
  const late = addTimesheet(db, 2, [['2026-10-15', 40]], { approvedAt: '2026-12-02 10:00:00' });
  // The December payroll pays November work, so October work is before its window
  assert.deepStrictEqual(ids(findLateTimesheets(db, '2026-12-01')), [late]);
  // The November payroll's own window is October, so it is not "before" that report
  assert.deepStrictEqual(findLateTimesheets(db, '2026-11-01'), []);
});

test('undo: finds the late timesheets a payment stamped, by user and paid date', () => {
  const db = makeDb();
  addPayroll(db, 1, '2026-10-01', '2026-10-31', '2026-10-30 10:00:00');
  const paidByUndone = addTimesheet(db, 1, [['2026-10-31', 232]], { approvedAt: '2026-11-30 10:00:00', paidDate: '2026-12-10' });
  addTimesheet(db, 1, [['2026-10-15', 8]], { approvedAt: '2026-11-02 10:00:00', paidDate: '2026-11-05' });
  const result = findLateTimesheets(db, '2026-11-01', { userId: 1, paidSince: '2026-12-10' });
  assert.deepStrictEqual(ids(result), [paidByUndone]);
  assert.deepStrictEqual(findLateTimesheets(db, '2026-11-01', { userId: 2, paidSince: '2026-12-10' }), []);
});
