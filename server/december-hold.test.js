const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { addColumn, isDecemberPeriod, splitHeldRows, applyDecemberHold, holdAdditionalPay } = require('./december-hold');

function makeDb() {
  const db = new Database(':memory:');
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)");
  db.exec("INSERT INTO users VALUES (1, 'Andrew Sornig'), (2, 'Brad Gilliam'), (3, 'Dave Claire')");
  addColumn(db);
  db.exec('UPDATE users SET hold_december_pay = 1 WHERE id IN (1, 3)');
  return db;
}

test('addColumn adds the flag once and defaults it off', () => {
  const db = new Database(':memory:');
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY)");
  db.exec('INSERT INTO users VALUES (1)');
  addColumn(db);
  addColumn(db);
  assert.strictEqual(db.prepare('SELECT hold_december_pay FROM users').get().hold_december_pay, 0);
});

test('isDecemberPeriod: only a period inside one December', () => {
  assert.strictEqual(isDecemberPeriod('2026-12-01', '2026-12-31'), true);
  assert.strictEqual(isDecemberPeriod('2026-12-16', '2026-12-31'), true);
  assert.strictEqual(isDecemberPeriod('2026-11-01', '2026-11-30'), false);
  assert.strictEqual(isDecemberPeriod('2027-01-01', '2027-01-31'), false);
  assert.strictEqual(isDecemberPeriod('2026-12-01', '2027-01-31'), false);
  assert.strictEqual(isDecemberPeriod(undefined, '2026-12-31'), false);
});

test('splitHeldRows moves held engineers out without changing the input', () => {
  const rows = [{ user_id: 1, total_pay: 100 }, { user_id: 2, total_pay: 200 }];
  const { kept, held } = splitHeldRows(rows, [1]);
  assert.deepStrictEqual(kept.map((r) => r.user_id), [2]);
  assert.deepStrictEqual(held.map((r) => r.user_id), [1]);
  assert.strictEqual(rows.length, 2);
});

test('applyDecemberHold: December payroll leaves held engineers out, including late timesheets', () => {
  const result = applyDecemberHold(makeDb(), {
    periodStart: '2026-12-01',
    periodEnd: '2026-12-31',
    data: [{ user_id: 1, total_pay: 100 }, { user_id: 2, total_pay: 200 }, { user_id: 3, total_pay: 50 }],
    lateTimesheets: [{ user_id: 3, total_pay: 25, late_timesheet_id: 9 }],
  });
  assert.deepStrictEqual(result.data.map((r) => r.user_id), [2]);
  assert.deepStrictEqual(result.lateTimesheets, []);
  assert.deepStrictEqual(result.heldForJanuary.map((r) => r.user_id), [1, 3, 3]);
});

test('applyDecemberHold: other months are unchanged', () => {
  const data = [{ user_id: 1, total_pay: 100 }];
  const result = applyDecemberHold(makeDb(), {
    periodStart: '2027-01-01', periodEnd: '2027-01-31', data, lateTimesheets: [],
  });
  assert.strictEqual(result.data, data);
  assert.deepStrictEqual(result.heldForJanuary, []);
});

test('holdAdditionalPay: pay owed after a December payment waits for January too', () => {
  const owedAfterPayment = [{ user_id: 1, rows: [{ user_id: 1, total_pay: 5 }] }, { user_id: 2, rows: [{ user_id: 2, total_pay: 7 }] }];
  const december = holdAdditionalPay(makeDb(), { periodStart: '2026-12-01', periodEnd: '2026-12-31', owedAfterPayment });
  assert.deepStrictEqual(december.owedAfterPayment.map((o) => o.user_id), [2]);
  assert.deepStrictEqual(december.heldForJanuary, [{ user_id: 1, total_pay: 5 }]);
  const november = holdAdditionalPay(makeDb(), { periodStart: '2026-11-01', periodEnd: '2026-11-30', owedAfterPayment });
  assert.strictEqual(november.owedAfterPayment, owedAfterPayment);
});
