// Everything needed to type each 1099-NEC into a filing service, in the order of the form,
// plus what is still missing and who is left off. Full Tax IDs are never included.
const { get1099Totals } = require('./engineer-payment-totals');
const { getTaxNames } = require('./tax-name');

const OLD_MINIMUM = 600;
const MINIMUM_FROM_2026 = 2000;
const TAX_ID_DIGITS = 9;
const SATURDAY = 6;
const SUNDAY = 0;
const CANADIAN_POSTAL_CODE = /^[A-Z]\d[A-Z][ -]?\d[A-Z]\d$/i;
const US_ZIP = /^\d{5}(-?\d{4})?$/;
const US_STATE = /^[A-Z]{2}$/;

const LEFT_OFF = {
  owner: 'Owner. How the owner is reported depends on how the LLC is taxed. Ask your accountant.',
  canadian: 'Canadian address, so no 1099. Ask your accountant whether Form 1042-S applies.',
};

const clean = (value) => String(value || '').trim();
const roundToCents = (amount) => Math.round((amount + Number.EPSILON) * 100) / 100;

function getMinimum(year) {
  return Number(year) >= 2026 ? MINIMUM_FROM_2026 : OLD_MINIMUM;
}

// January 31 of the next year, or the Monday after when that is a weekend
function getDueDate(year) {
  const nextYear = Number(year) + 1;
  const weekday = new Date(Date.UTC(nextYear, 0, 31)).getUTCDay();
  const daysLater = { [SATURDAY]: 2, [SUNDAY]: 1 }[weekday] || 0;
  return new Date(Date.UTC(nextYear, 0, 31 + daysLater)).toISOString().slice(0, 10);
}

function getLeftOffReason(person, minimum) {
  if (person.exclude_from_costs) return LEFT_OFF.owner;
  if (CANADIAN_POSTAL_CODE.test(person.zip)) return LEFT_OFF.canadian;
  if (person.box_1a < minimum) return `Paid less than the $${minimum.toLocaleString('en-US')} minimum.`;
  return null;
}

function findMissing(person, taxIdDigits) {
  const isWrongLength = taxIdDigits && taxIdDigits.length !== TAX_ID_DIGITS;
  return [
    !person.has_tax_id && 'SSN or EIN',
    isWrongLength && 'SSN or EIN is not 9 digits',
    !person.address && 'Street address',
    !person.city && 'City',
    !US_STATE.test(person.state) && 'State (2 letters)',
    !US_ZIP.test(person.zip) && 'ZIP code',
  ].filter(Boolean);
}

function getReimbursements(db, userId, year) {
  const { total } = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM engineer_payments
    WHERE user_id = ? AND payment_type = 'reimbursement' AND payment_date BETWEEN ? AND ?`)
    .get(userId, `${year}-01-01`, `${year}-12-31`);
  return roundToCents(total);
}

function buildPerson(db, year, row, readTaxId) {
  const user = db.prepare('SELECT address, city, state, zip, exclude_from_costs FROM users WHERE id = ?').get(row.user_id);
  const digits = clean(readTaxId(row.tax_id)).replace(/\D/g, '');
  const person = {
    user_id: row.user_id,
    engineer_name: row.engineer_name,
    ...getTaxNames({ ...row, name: row.engineer_name }),
    has_tax_id: Boolean(row.tax_id),
    tax_id_masked: digits ? `***-**-${digits.slice(-4)}` : '',
    address: clean(user.address),
    city: clean(user.city),
    state: clean(user.state).toUpperCase(),
    zip: clean(user.zip),
    exclude_from_costs: user.exclude_from_costs,
    box_1a: roundToCents(row.total_paid),
    reimbursements: getReimbursements(db, row.user_id, year),
  };
  return { ...person, missing: findMissing(person, digits) };
}

function buildPayer(settings) {
  const payer = {
    name: clean(settings.company_name),
    address: clean(settings.company_address),
    city_state_zip: clean(settings.company_city_state_zip),
    phone: clean(settings.company_phone),
    ein: clean(settings.company_ein),
  };
  const labels = { name: 'Name', address: 'Street address', city_state_zip: 'City, state and ZIP', phone: 'Phone', ein: 'EIN' };
  return { ...payer, missing: Object.keys(labels).filter((key) => !payer[key]).map((key) => labels[key]) };
}

function buildWorksheet(db, year, settings, readTaxId) {
  const minimum = getMinimum(year);
  const people = get1099Totals(db, year).map((row) => buildPerson(db, year, row, readTaxId))
    .map((person) => ({ ...person, reason: getLeftOffReason(person, minimum) }));
  const forms = people.filter((person) => !person.reason);
  return {
    year: Number(year),
    minimum,
    due_date: getDueDate(year),
    payer: buildPayer(settings),
    forms,
    left_off: people.filter((person) => person.reason)
      .map(({ user_id, engineer_name, box_1a, reason }) => ({ user_id, engineer_name, box_1a, reason })),
    total: roundToCents(forms.reduce((sum, form) => sum + form.box_1a, 0)),
  };
}

module.exports = { getMinimum, getDueDate, buildWorksheet };
