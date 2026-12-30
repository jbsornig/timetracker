const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { getPaymentBasis, getEarningsPayments, getLetterPayments, get1099Totals } = require('./engineer-payment-totals');

function makeDb(payments) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, engineer_id TEXT, email TEXT, role TEXT DEFAULT 'engineer',
      company_name TEXT, legal_name TEXT, tax_name_type TEXT, tax_id TEXT);
    INSERT INTO users (id, name) VALUES (1, 'Ann'), (2, 'Bob');
    CREATE TABLE engineer_payments (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, amount REAL, payment_date TEXT,
      payment_type TEXT DEFAULT 'payroll', period_start TEXT, period_end TEXT, payment_method TEXT, notes TEXT);
  `);
  const insert = db.prepare('INSERT INTO engineer_payments (user_id, amount, payment_date, period_start, period_end, notes) VALUES (?, ?, ?, ?, ?, ?)');
  for (const p of payments) insert.run(p.user || 1, p.amount, p.paid, p.from || null, p.to || null, p.notes || null);
  return db;
}

const JAN = { amount: 1000, paid: '2026-01-31', from: '2026-01-01', to: '2026-01-31', notes: 'Historical import - January 2026' };
const OLD_WIRE = { amount: 500, paid: '2026-02-02', notes: 'Historical import - Wire' };
const MARCH_IMPORT = { amount: 300, paid: '2026-04-24', from: '2026-03-01', to: '2026-03-31', notes: 'Historical import - Payroll for 2026-03-01 to 2026-03-31' };
const SEPT = { amount: 200, paid: '2026-10-01', from: '2026-09-01', to: '2026-09-30' };
const DEC_PAID_JAN = { amount: 70, paid: '2027-01-04', from: '2026-12-01', to: '2026-12-31' };
const ALL = [JAN, OLD_WIRE, MARCH_IMPORT, SEPT, DEC_PAID_JAN];
const amounts = (payments) => payments.map((p) => p.amount).sort((a, b) => a - b);

test('year and year-to-date ranges go by date paid, others by pay period', () => {
  assert.equal(getPaymentBasis('2026-01-01', '2026-12-31'), 'date_paid');
  assert.equal(getPaymentBasis('2026-01-01', '2026-12-27'), 'date_paid');
  assert.equal(getPaymentBasis('2027-01-01', '2027-01-15'), 'date_paid');
  assert.equal(getPaymentBasis('2026-01-01', '2026-01-31'), 'pay_period');
  assert.equal(getPaymentBasis('2026-10-01', '2026-10-31'), 'pay_period');
  assert.equal(getPaymentBasis('2025-01-01', '2026-12-31'), 'date_paid');
});

test('the year total counts historical payments and only money paid that year', () => {
  const db = makeDb(ALL);
  const year2026 = getEarningsPayments(db, 1, '2026-01-01', '2026-12-31');
  assert.deepEqual(amounts(year2026.payments), [200, 300, 500, 1000]);
  assert.equal(year2026.total_paid, 2000);
  assert.equal(getEarningsPayments(db, 1, '2027-01-01', '2027-12-31').total_paid, 70);
});

test('a month report still lists the payroll for that month, not the one paid in it', () => {
  const db = makeDb(ALL);
  assert.equal(getEarningsPayments(db, 1, '2026-10-01', '2026-10-31').total_paid, 0);
  assert.equal(getEarningsPayments(db, 1, '2026-09-01', '2026-09-30').total_paid, 200);
});

test('only imported payments for work before March 2026 are marked before TimeTracker', () => {
  const { payments } = getEarningsPayments(makeDb(ALL), 1, '2026-01-01', '2026-12-31');
  assert.deepEqual(amounts(payments.filter((p) => p.before_timetracker)), [500, 1000]);
});

test('payments to other engineers are left out', () => {
  assert.equal(getEarningsPayments(makeDb([JAN, { ...JAN, user: 2 }]), 1, '2026-01-01', '2026-12-31').total_paid, 1000);
});

test('totals are rounded to cents', () => {
  const db = makeDb([{ amount: 0.1, paid: '2026-05-01' }, { amount: 0.2, paid: '2026-05-02' }]);
  assert.equal(getEarningsPayments(db, 1, '2026-01-01', '2026-12-31').total_paid, 0.3);
});

test('a verification letter lists what was paid in its period, oldest first', () => {
  const db = makeDb(ALL);
  const paidIn = (start, end) => getLetterPayments(db, 1, start, end).map((p) => p.amount);
  assert.deepEqual(paidIn('2026-01-01', '2026-12-31'), [1000, 500, 300, 200]);
  assert.deepEqual(paidIn('2027-01-01', '2027-12-31'), [70]);
  assert.deepEqual(paidIn('2026-01-01', '2026-09-30'), [1000, 500, 300]);
  assert.deepEqual(paidIn('2026-10-01', '2026-12-31'), [200]);
});

test('December payroll paid in January counts on one 1099 only', () => {
  const db = makeDb(ALL);
  const [ann2026] = get1099Totals(db, 2026);
  assert.equal(ann2026.total_paid, 2000);
  assert.equal(ann2026.payment_count, 4);
  assert.equal(ann2026.last_payment, '2026-10-01');
  assert.deepEqual(get1099Totals(db, 2027).map((r) => [r.engineer_name, r.total_paid]), [['Ann', 70]]);
});
