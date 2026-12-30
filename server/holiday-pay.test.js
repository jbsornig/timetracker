const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const holidayPay = require('./holiday-pay');

const RAISE = [{ rate: 36, start_date: null }, { rate: 38, start_date: '2027-01-01' }];
const makeUser = (overrides = {}) => ({
  id: 46, holiday_pay_eligible: 1, holiday_pay_rate: 36, holiday_pay_rates: JSON.stringify(RAISE), holiday_pay_end_date: null, ...overrides,
});
const CHRISTMAS = { name: 'Christmas Day', date: '2026-12-25', hours: 8 };
const NEW_YEAR = { name: "New Year's Day", date: '2027-01-01', hours: 8 };
const MLK = { name: 'MLK Day', date: '2027-01-18', hours: 8 };

test('a holiday is paid at the rate in effect that day', () => {
  assert.equal(holidayPay.getRateOn(makeUser(), '2026-12-31'), 36);
  assert.equal(holidayPay.getRateOn(makeUser(), '2027-01-01'), 38);
});

test('an engineer saved before dated rates keeps the single rate for every date', () => {
  const user = makeUser({ holiday_pay_rates: null });
  assert.equal(holidayPay.getRateOn(user, '2020-01-01'), 36);
  assert.equal(holidayPay.getRateOn(user, '2030-01-01'), 36);
});

test('no holiday pay before the first start date, after the last day, or when not ticked', () => {
  const startsLater = makeUser({ holiday_pay_rates: JSON.stringify([{ rate: 38, start_date: '2027-01-01' }]) });
  assert.equal(holidayPay.getRateOn(startsLater, '2026-12-25'), 0);
  const ended = makeUser({ holiday_pay_end_date: '2026-12-25' });
  assert.equal(holidayPay.getRateOn(ended, '2026-12-25'), 36);
  assert.equal(holidayPay.getRateOn(ended, '2027-01-01'), 0);
  assert.equal(holidayPay.getRateOn(makeUser({ holiday_pay_eligible: 0 }), '2026-12-25'), 0);
});

test('pay lines group holidays by rate', () => {
  assert.deepEqual(holidayPay.getPayLines(makeUser(), [CHRISTMAS, NEW_YEAR, MLK]), [
    { rate: 36, hours: 8, pay: 288, names: ['Christmas Day'] },
    { rate: 38, hours: 16, pay: 608, names: ["New Year's Day", 'MLK Day'] },
  ]);
  assert.deepEqual(holidayPay.getPayLines(makeUser(), []), []);
});

test('a holiday with no hours saved counts as 8, and half cents round up', () => {
  const user = makeUser({ holiday_pay_rates: JSON.stringify([{ rate: 36.67, start_date: null }]) });
  assert.equal(holidayPay.getPayLines(user, [{ ...CHRISTMAS, hours: null }])[0].hours, 8);
  assert.equal(holidayPay.getPayLines(user, [{ ...CHRISTMAS, hours: 1.5 }])[0].pay, 55.01);
});

test('readFields sorts the rates, cleans the values and mirrors the rate for today', () => {
  const fields = holidayPay.readFields({
    holiday_pay_eligible: 1, holiday_pay_end_date: '',
    holiday_pay_rates: [{ rate: '38', start_date: '2027-01-01' }, { rate: '36.00', start_date: '' }],
  }, null, '2026-12-30');
  assert.deepEqual(fields, {
    holiday_pay_eligible: 1, holiday_pay_rate: 36, holiday_pay_rates: JSON.stringify(RAISE), holiday_pay_end_date: null,
  });
});

test('readFields refuses rates that cannot be worked out', () => {
  const read = (rates, extra = {}) => () => holidayPay.readFields({ holiday_pay_eligible: 1, holiday_pay_rates: rates, ...extra }, null);
  assert.throws(read([]), /at least one holiday pay rate/);
  assert.throws(read([{ rate: '', start_date: '' }]), /more than \$0/);
  assert.throws(read([{ rate: -5, start_date: '' }]), /more than \$0/);
  assert.throws(read([{ rate: 36, start_date: '' }, { rate: 38, start_date: '' }]), /start date for each raise/);
  assert.throws(read([{ rate: 36, start_date: '2027-01-01' }, { rate: 38, start_date: '2027-01-01' }]), /same start date/);
  assert.throws(read([{ rate: 36, start_date: '2027-02-31' }]), /valid start date/);
  assert.throws(read([{ rate: 36, start_date: '' }], { holiday_pay_end_date: 'soon' }), /valid last day/);
});

test('readFields keeps the saved rates when the request does not send them', () => {
  const current = makeUser({ holiday_pay_end_date: '2027-06-30' });
  const fields = holidayPay.readFields({ holiday_pay_eligible: 0, holiday_pay_rate: 99 }, current, '2026-12-30');
  assert.equal(fields.holiday_pay_eligible, 0);
  assert.equal(fields.holiday_pay_rates, current.holiday_pay_rates);
  assert.equal(fields.holiday_pay_end_date, '2027-06-30');
  assert.equal(fields.holiday_pay_rate, 36);
});

test('readFields still accepts a single rate from an older page', () => {
  const fields = holidayPay.readFields({ holiday_pay_eligible: 1, holiday_pay_rate: 40 }, makeUser({ holiday_pay_rates: null }));
  assert.equal(fields.holiday_pay_rate, 40);
  assert.equal(fields.holiday_pay_rates, null);
});

test('withRates gives the page a list of rates and the rate for today', () => {
  const shown = holidayPay.withRates(makeUser(), '2027-01-05');
  assert.deepEqual(shown.holiday_pay_rates, RAISE);
  assert.equal(shown.holiday_pay_rate, 38);
  assert.deepEqual(holidayPay.withRates(makeUser({ holiday_pay_rates: null, holiday_pay_rate: 0 })).holiday_pay_rates, []);
});

test('addColumns runs twice safely, and getEligibleUsers reads the saved fields', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, holiday_pay_eligible INTEGER, holiday_pay_rate REAL)');
  db.exec("INSERT INTO users VALUES (1, 'Ann', 1, 36), (2, 'Bob', 0, 36)");
  holidayPay.addColumns(db);
  holidayPay.addColumns(db);
  holidayPay.saveFields(db, 1, holidayPay.readFields({ holiday_pay_eligible: 1, holiday_pay_rates: RAISE }, null, '2026-12-30'));
  const eligible = holidayPay.getEligibleUsers(db);
  assert.deepEqual(eligible.map((user) => user.name), ['Ann']);
  assert.equal(holidayPay.getRateOn(eligible[0], '2027-01-01'), 38);
});
