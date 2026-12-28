const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const {
  addColumn, findAdditionalTimesheets, recordAdditionalPayment, deletePayment, getCoveredTimesheetIds, AdditionalPayError,
} = require('./payroll-additional-pay');

const DEC = ['2026-12-01', '2026-12-31'];
const PAID_AT = '2026-12-24 15:32:21';
const AFTER = '2026-12-28 18:54:24';
const BEFORE = '2026-12-22 23:02:36';

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, pay_delay_months INTEGER DEFAULT 0);
    CREATE TABLE projects (id INTEGER PRIMARY KEY, project_type TEXT);
    CREATE TABLE timesheets (id INTEGER PRIMARY KEY, user_id INTEGER, project_id INTEGER, status TEXT,
      week_ending TEXT, approved_at TEXT, paid_date TEXT);
    CREATE TABLE timesheet_entries (id INTEGER PRIMARY KEY, timesheet_id INTEGER, entry_date TEXT, hours REAL);
    CREATE TABLE engineer_payments (id INTEGER PRIMARY KEY, user_id INTEGER, amount REAL, payment_date TEXT,
      payment_type TEXT, period_start TEXT, period_end TEXT, reference_number TEXT, payment_method TEXT, notes TEXT,
      created_at TEXT DEFAULT '${AFTER}');
    INSERT INTO users VALUES (1, 'Dewey', 0), (2, 'Month Behind', 1);
    INSERT INTO projects VALUES (1, 'hourly'), (2, 'fixed_price'), (3, 'fixed_monthly'), (4, 'piece_rate');
  `);
  addColumn(db);
  addColumn(db);
  return db;
}

function addPayroll(db, { userId = 1, period = DEC, createdAt = PAID_AT } = {}) {
  return db.prepare(`INSERT INTO engineer_payments (user_id, amount, payment_date, payment_type, period_start, period_end, created_at)
    VALUES (?, 2035, ?, 'payroll', ?, ?, ?)`).run(userId, createdAt.slice(0, 10), ...period, createdAt).lastInsertRowid;
}

function addTimesheet(db, { userId = 1, projectId = 1, days = [['2026-12-22', 8]], weekEnding = '2026-12-27', approvedAt = AFTER, status = 'approved', paidDate = null } = {}) {
  const id = Number(db.prepare(`INSERT INTO timesheets (user_id, project_id, status, week_ending, approved_at, paid_date)
    VALUES (?, ?, ?, ?, ?, ?)`).run(userId, projectId, status, weekEnding, approvedAt, paidDate).lastInsertRowid);
  days.forEach(([date, hours]) =>
    db.prepare('INSERT INTO timesheet_entries (timesheet_id, entry_date, hours) VALUES (?, ?, ?)').run(id, date, hours));
  return id;
}

const paidDateOf = (db, id) => db.prepare('SELECT paid_date FROM timesheets WHERE id = ?').get(id).paid_date;
const foundIds = (db, period = DEC) => findAdditionalTimesheets(db, ...period).map((ts) => ts.timesheet_id);
const newPayment = { user_id: 1, amount: 1485, payment_date: '2026-12-28', payment_type: 'payroll', period_start: DEC[0], period_end: DEC[1] };

test('Dewey: a December timesheet approved after December was paid is still owed', () => {
  const db = makeDb();
  addTimesheet(db, { approvedAt: BEFORE, paidDate: '2026-12-24', weekEnding: '2026-12-20' });
  addPayroll(db);
  const owed = addTimesheet(db, { days: [['2026-12-21', 0], ['2026-12-22', 8], ['2026-12-23', 5.5]] });
  assert.deepStrictEqual(findAdditionalTimesheets(db, ...DEC), [
    { user_id: 1, timesheet_id: owed, project_type: 'hourly', start: '2026-12-22', end: '2026-12-23' }]);
});

test('nothing is additional until the regular payroll is recorded', () => {
  const db = makeDb();
  addTimesheet(db);
  assert.deepStrictEqual(foundIds(db), []);
});

test('before May 2026, an unstamped timesheet approved before its payroll was already paid', () => {
  const db = makeDb();
  const april = ['2026-04-01', '2026-04-30'];
  const aprilSheet = { days: [['2026-04-15', 8]], weekEnding: '2026-04-19' };
  addPayroll(db, { period: april, createdAt: '2026-05-01 10:00:00' });
  addTimesheet(db, { ...aprilSheet, approvedAt: '2026-04-20 10:00:00' });
  const late = addTimesheet(db, { ...aprilSheet, approvedAt: '2026-05-04 10:00:00' });
  assert.deepStrictEqual(foundIds(db, april), [late]);
});

test('still owed after both payments are undone and only the regular one is recorded again', () => {
  const db = makeDb();
  addPayroll(db, { createdAt: '2026-12-29 09:00:00' });
  const owed = addTimesheet(db);
  assert.deepStrictEqual(foundIds(db), [owed]);
});

test('leaves out unapproved timesheets, ones with no hours and other months', () => {
  const db = makeDb();
  addPayroll(db);
  addTimesheet(db, { days: [['2026-12-22', 0]] });
  addTimesheet(db, { status: 'submitted' });
  addTimesheet(db, { days: [['2026-11-20', 8]], weekEnding: '2026-11-22' });
  assert.deepStrictEqual(foundIds(db), []);
});

test('an hourly timesheet running into January is paid whole', () => {
  const db = makeDb();
  addPayroll(db);
  addTimesheet(db, { days: [['2026-12-31', 8], ['2027-01-02', 4]], weekEnding: '2027-01-03' });
  const [found] = findAdditionalTimesheets(db, ...DEC);
  assert.deepStrictEqual([found.start, found.end], ['2026-12-31', '2027-01-02']);
});

test('fixed price and piece rate go by week ending', () => {
  const db = makeDb();
  addPayroll(db);
  const fixed = addTimesheet(db, { projectId: 2, days: [] });
  const piece = addTimesheet(db, { projectId: 4, days: [] });
  addTimesheet(db, { projectId: 2, days: [], weekEnding: '2027-01-03' });
  assert.deepStrictEqual(foundIds(db), [fixed, piece]);
});

test('a monthly rate is not owed twice for the same month', () => {
  const db = makeDb();
  const first = addTimesheet(db, { projectId: 3, approvedAt: BEFORE, paidDate: '2026-12-24' });
  addPayroll(db);
  const second = addTimesheet(db, { projectId: 3 });
  assert.deepStrictEqual(foundIds(db), []);
  db.prepare('DELETE FROM timesheets WHERE id = ?').run(first);
  assert.deepStrictEqual(foundIds(db), [second]);
});

test('an engineer paid a month behind is checked against the month that payroll covered', () => {
  const db = makeDb();
  addPayroll(db, { userId: 2 });
  const november = addTimesheet(db, { userId: 2, days: [['2026-11-20', 8]], weekEnding: '2026-11-22' });
  addTimesheet(db, { userId: 2 });
  assert.deepStrictEqual(foundIds(db), [november]);
});

test('recording the second payment stamps only its timesheets, and undoing it makes them owed again', () => {
  const db = makeDb();
  const regular = addTimesheet(db, { approvedAt: BEFORE, paidDate: '2026-12-24' });
  addPayroll(db);
  const owed = addTimesheet(db);
  const paymentId = recordAdditionalPayment(db, newPayment, [owed]);
  assert.strictEqual(paidDateOf(db, owed), '2026-12-28');
  assert.deepStrictEqual(foundIds(db), []);
  assert.deepStrictEqual(getCoveredTimesheetIds(db, 1), [owed]);

  deletePayment(db, db.prepare('SELECT * FROM engineer_payments WHERE id = ?').get(paymentId));
  assert.strictEqual(paidDateOf(db, owed), null);
  assert.strictEqual(paidDateOf(db, regular), '2026-12-24');
  assert.deepStrictEqual(foundIds(db), [owed]);
});

test('a third timesheet after the second payment still shows', () => {
  const db = makeDb();
  addPayroll(db);
  recordAdditionalPayment(db, newPayment, [addTimesheet(db)]);
  const third = addTimesheet(db, { approvedAt: '2026-12-30 10:00:00' });
  assert.deepStrictEqual(foundIds(db), [third]);
});

test('refuses to pay a timesheet twice, and records nothing', () => {
  const db = makeDb();
  addPayroll(db);
  const owed = addTimesheet(db);
  recordAdditionalPayment(db, newPayment, [owed]);
  assert.throws(() => recordAdditionalPayment(db, newPayment, [owed]), AdditionalPayError);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM engineer_payments').get().n, 2);
});

test('rejects bad ids, another engineer\'s timesheet and non-payroll payments', () => {
  const db = makeDb();
  const other = addTimesheet(db, { userId: 2 });
  for (const ids of [[], 'x', ['1'], [1.5], [other]]) {
    assert.throws(() => recordAdditionalPayment(db, newPayment, ids), AdditionalPayError);
  }
  assert.throws(() => recordAdditionalPayment(db, { ...newPayment, payment_type: 'advance' }, [addTimesheet(db)]), AdditionalPayError);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM engineer_payments').get().n, 0);
});
