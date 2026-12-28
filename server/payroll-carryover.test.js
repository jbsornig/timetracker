const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { computeCarryRange, getCarryForwardRanges, getCarryRangeForUser } = require('./payroll-carryover');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, pay_delay_months INTEGER DEFAULT 0);
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT, project_type TEXT);
    CREATE TABLE timesheets (id INTEGER PRIMARY KEY, user_id INTEGER, project_id INTEGER, status TEXT, paid_date TEXT);
    CREATE TABLE timesheet_entries (id INTEGER PRIMARY KEY, timesheet_id INTEGER, entry_date TEXT, hours REAL);
    CREATE TABLE engineer_payments (id INTEGER PRIMARY KEY, user_id INTEGER, amount REAL, payment_date TEXT,
      payment_type TEXT, period_start TEXT, period_end TEXT, cleared INTEGER DEFAULT 0, covered_timesheet_ids TEXT);
    INSERT INTO users (id, name, pay_delay_months) VALUES (1, 'New Hire', 0), (2, 'Monthly Engineer', 0), (3, 'Month Behind', 1);
    INSERT INTO projects VALUES (1, 'Hourly job', 'hourly'), (2, 'Fixed job', 'fixed_price');
  `);
  return db;
}

function addPayment(db, userId, type, start, end) {
  db.prepare('INSERT INTO engineer_payments (user_id, amount, payment_date, payment_type, period_start, period_end) VALUES (?, 100, ?, ?, ?, ?)')
    .run(userId, end, type, start, end);
}

let nextTimesheetId = 1;
function addTimesheet(db, userId, entries, { projectId = 1, status = 'approved', paidDate = null } = {}) {
  const id = nextTimesheetId++;
  db.prepare('INSERT INTO timesheets (id, user_id, project_id, status, paid_date) VALUES (?, ?, ?, ?, ?)')
    .run(id, userId, projectId, status, paidDate);
  entries.forEach(([date, hours]) => db.prepare('INSERT INTO timesheet_entries (timesheet_id, entry_date, hours) VALUES (?, ?, ?)').run(id, date, hours));
  return id;
}

test('computeCarryRange: the days after the last payroll and before this period', () => {
  assert.deepStrictEqual(
    computeCarryRange({ periodStart: '2026-12-01', delayMonths: 0, lastPayrollEnd: '2026-10-31' }),
    { start: '2026-11-01', end: '2026-11-30' });
  assert.deepStrictEqual(
    computeCarryRange({ periodStart: '2026-12-01', delayMonths: 0, lastPayrollEnd: '2026-11-14' }),
    { start: '2026-11-15', end: '2026-11-30' });
});

test('computeCarryRange: nothing when the engineer is paid up to this period', () => {
  assert.strictEqual(computeCarryRange({ periodStart: '2026-12-01', delayMonths: 0, lastPayrollEnd: '2026-11-30' }), null);
  assert.strictEqual(computeCarryRange({ periodStart: '2026-11-01', delayMonths: 0, lastPayrollEnd: '2026-11-30' }), null);
});

test('computeCarryRange: with no payroll yet, starts at the first advance; with neither, nothing', () => {
  assert.deepStrictEqual(
    computeCarryRange({ periodStart: '2026-12-01', delayMonths: 0, lastPayrollEnd: null, firstAdvanceStart: '2026-10-01' }),
    { start: '2026-10-01', end: '2026-11-30' });
  assert.strictEqual(computeCarryRange({ periodStart: '2026-12-01', delayMonths: 0, lastPayrollEnd: null }), null);
});

test('computeCarryRange: a month-behind engineer is labeled by pay month, so work is shifted back', () => {
  // December payroll pays November work; the November payroll paid October work.
  assert.strictEqual(computeCarryRange({ periodStart: '2026-12-01', delayMonths: 1, lastPayrollEnd: '2026-11-30' }), null);
  // Skipped the November payroll: October work is still owed.
  assert.deepStrictEqual(
    computeCarryRange({ periodStart: '2026-12-01', delayMonths: 1, lastPayrollEnd: '2026-10-31' }),
    { start: '2026-10-01', end: '2026-10-31' });
});

test('getCarryForwardRanges: new hire paid by advances in November is owed November in the December report', () => {
  const db = makeDb();
  addPayment(db, 1, 'payroll', '2026-10-01', '2026-10-31');
  addPayment(db, 1, 'advance', '2026-11-01', '2026-11-30');
  addTimesheet(db, 1, [['2026-11-23', 8], ['2026-11-30', 8], ['2026-12-01', 8]]);
  assert.deepStrictEqual(getCarryForwardRanges(db, '2026-12-01'), [{ user_id: 1, start: '2026-11-01', end: '2026-11-30' }]);
});

test('getCarryForwardRanges: skips engineers paid through last month, even with old unstamped timesheets', () => {
  const db = makeDb();
  addPayment(db, 2, 'payroll', '2026-11-01', '2026-11-30');
  addTimesheet(db, 2, [['2026-03-10', 8]]);
  addTimesheet(db, 2, [['2026-11-10', 8]]);
  assert.deepStrictEqual(getCarryForwardRanges(db, '2026-12-01'), []);
});

test('getCarryForwardRanges: skips engineers with nothing unpaid in the gap', () => {
  const db = makeDb();
  addPayment(db, 1, 'payroll', '2026-10-01', '2026-10-31');
  addTimesheet(db, 1, [['2026-11-10', 8]], { paidDate: '2026-11-30' });
  addTimesheet(db, 1, [['2026-11-11', 8]], { status: 'submitted' });
  addTimesheet(db, 1, [['2026-11-12', 8]], { projectId: 2 });
  addTimesheet(db, 1, [['2026-11-13', 0]]);
  assert.deepStrictEqual(getCarryForwardRanges(db, '2026-12-01'), []);
});

test('getCarryForwardRanges: engineers with no payroll and no advance are left out', () => {
  const db = makeDb();
  addTimesheet(db, 2, [['2026-11-10', 8]]);
  assert.deepStrictEqual(getCarryForwardRanges(db, '2026-12-01'), []);
});

test('getCarryRangeForUser: the gap for one engineer, whether or not anything is unpaid in it', () => {
  const db = makeDb();
  addPayment(db, 1, 'payroll', '2026-10-01', '2026-10-31');
  assert.deepStrictEqual(getCarryRangeForUser(db, 1, '2026-12-01'), { start: '2026-11-01', end: '2026-11-30' });
  assert.strictEqual(getCarryRangeForUser(db, 2, '2026-12-01'), null);
  assert.strictEqual(getCarryRangeForUser(db, 99, '2026-12-01'), null);
});
