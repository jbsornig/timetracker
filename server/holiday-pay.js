// Holiday pay. Each engineer has a list of hourly rates with start dates, and a holiday is
// paid at the rate in effect that day, so a raise never changes earlier holidays.
//
// users.holiday_pay_rates holds the list as JSON: [{ rate, start_date }]. A null start_date is
// the original rate. Engineers saved before the list existed have only holiday_pay_rate, which
// then counts for every date. Once there is a list, holiday_pay_rate is just a copy of the
// rate that applied on the day of the last save.

const { roundPayToCents } = require('./pay-rounding');

const DEFAULT_HOLIDAY_HOURS = 8;

class HolidayPayError extends Error {}

function addColumns(db) {
  const columns = db.prepare('PRAGMA table_info(users)').all().map((column) => column.name);
  if (!columns.includes('holiday_pay_rates')) db.exec('ALTER TABLE users ADD COLUMN holiday_pay_rates TEXT');
  if (!columns.includes('holiday_pay_end_date')) db.exec('ALTER TABLE users ADD COLUMN holiday_pay_end_date TEXT');
}

function getToday() {
  return new Date().toISOString().slice(0, 10);
}

// The engineer's rates, earliest first
function getRates(user) {
  if (user.holiday_pay_rates) return JSON.parse(user.holiday_pay_rates);
  return user.holiday_pay_rate > 0 ? [{ rate: user.holiday_pay_rate, start_date: null }] : [];
}

function findRate(rates, date) {
  const started = rates.filter((entry) => !entry.start_date || entry.start_date <= date);
  return started.length > 0 ? started[started.length - 1].rate : 0;
}

// Dollars per holiday hour on a date, 0 when the engineer gets no holiday pay that day
function getRateOn(user, date) {
  if (!user.holiday_pay_eligible) return 0;
  if (user.holiday_pay_end_date && date > user.holiday_pay_end_date) return 0;
  return findRate(getRates(user), date);
}

// One line per rate: { rate, hours, pay, names }
function getPayLines(user, holidays) {
  const linesByRate = holidays.reduce((lines, holiday) => {
    const rate = getRateOn(user, holiday.date);
    if (!(rate > 0)) return lines;
    const line = lines.get(rate) || { hours: 0, names: [] };
    return new Map(lines).set(rate, {
      hours: line.hours + (holiday.hours || DEFAULT_HOLIDAY_HOURS),
      names: [...line.names, holiday.name],
    });
  }, new Map());
  return [...linesByRate].map(([rate, { hours, names }]) => ({ rate, hours, pay: roundPayToCents(hours * rate), names }));
}

function getEligibleUsers(db) {
  return db.prepare('SELECT * FROM users WHERE holiday_pay_eligible = 1').all();
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function cleanRates(rates) {
  if (!Array.isArray(rates) || rates.length === 0) {
    throw new HolidayPayError('Enter at least one holiday pay rate, or untick Holiday Pay.');
  }
  const cleaned = rates.map((entry) => ({ rate: Number(entry?.rate), start_date: entry?.start_date || null }));
  if (cleaned.some(({ rate }) => !Number.isFinite(rate) || rate <= 0)) {
    throw new HolidayPayError('Each holiday pay rate must be more than $0.');
  }
  if (cleaned.some(({ start_date: start }) => start && !isValidDate(start))) {
    throw new HolidayPayError('Enter a valid start date for each holiday pay rate.');
  }
  if (cleaned.filter(({ start_date: start }) => !start).length > 1) {
    throw new HolidayPayError('Enter a start date for each raise. Only the original holiday pay rate can be left without one.');
  }
  if (new Set(cleaned.map(({ start_date: start }) => start)).size < cleaned.length) {
    throw new HolidayPayError('Two holiday pay rates have the same start date.');
  }
  return [...cleaned].sort((a, b) => (a.start_date || '').localeCompare(b.start_date || ''));
}

function readEndDate(body, current) {
  if (body.holiday_pay_end_date === undefined) return current?.holiday_pay_end_date || null;
  const endDate = body.holiday_pay_end_date || null;
  if (endDate && !isValidDate(endDate)) throw new HolidayPayError('Enter a valid last day for holiday pay.');
  return endDate;
}

// The four columns to save. Rates the request leaves out stay as they are.
function readFields(body, current, today = getToday()) {
  const shared = {
    holiday_pay_eligible: body.holiday_pay_eligible ? 1 : 0,
    holiday_pay_end_date: readEndDate(body, current),
  };
  if (body.holiday_pay_rates === undefined && !current?.holiday_pay_rates) {
    const rate = body.holiday_pay_rate === undefined ? current?.holiday_pay_rate : body.holiday_pay_rate;
    return { ...shared, holiday_pay_rate: Number(rate) || 0, holiday_pay_rates: null };
  }
  const rates = body.holiday_pay_rates === undefined ? getRates(current) : cleanRates(body.holiday_pay_rates);
  return { ...shared, holiday_pay_rate: findRate(rates, today), holiday_pay_rates: JSON.stringify(rates) };
}

function saveFields(db, userId, fields) {
  db.prepare(`UPDATE users SET holiday_pay_eligible = @holiday_pay_eligible, holiday_pay_rate = @holiday_pay_rate,
    holiday_pay_rates = @holiday_pay_rates, holiday_pay_end_date = @holiday_pay_end_date WHERE id = @id`)
    .run({ ...fields, id: userId });
}

// A user row as the Users page needs it: the list of rates, and the one for today
function withRates(user, today = getToday()) {
  const rates = getRates(user);
  return { ...user, holiday_pay_rates: rates, holiday_pay_rate: findRate(rates, today) };
}

module.exports = {
  HolidayPayError, addColumns, getRateOn, getPayLines, getEligibleUsers, readFields, saveFields, withRates, getToday,
};
