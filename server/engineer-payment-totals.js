// What an engineer was paid, for their earnings pages, verification letters and the 1099 summary.
// Years go by the date paid, which is how 1099s are filed. Shorter reports go by pay period,
// so September's payroll paid on Oct 1 stays out of an October report.

const BASIS = { datePaid: 'date_paid', payPeriod: 'pay_period' };
const HISTORICAL_NOTE_PREFIX = 'Historical import';
// Timesheets are complete from this date; imported payments for earlier work have none
const TIMETRACKER_START = '2026-03-01';

// Ranges from Jan 1 are a year or year to date, except the single month of January
function getPaymentBasis(startDate, endDate) {
  const isYearStart = startDate.slice(5) === '01-01';
  const isJanuaryOnly = endDate === `${startDate.slice(0, 4)}-01-31`;
  return isYearStart && !isJanuaryOnly ? BASIS.datePaid : BASIS.payPeriod;
}

function isBeforeTimeTracker(payment) {
  const isHistorical = (payment.notes || '').startsWith(HISTORICAL_NOTE_PREFIX);
  return isHistorical && !(payment.period_start >= TIMETRACKER_START);
}

function listByDatePaid(db, userId, startDate, endDate) {
  return db.prepare(`
    SELECT id, amount, payment_date, payment_type, period_start, period_end, payment_method, notes
    FROM engineer_payments
    WHERE user_id = ? AND payment_date BETWEEN ? AND ?
    ORDER BY payment_date DESC, id DESC
  `).all(userId, startDate, endDate);
}

// Payments without a pay period fall back to the date paid
function listByPayPeriod(db, userId, startDate, endDate) {
  return db.prepare(`
    SELECT id, amount, payment_date, payment_type, period_start, period_end, payment_method, notes
    FROM engineer_payments
    WHERE user_id = ? AND (
      (period_start IS NOT NULL AND period_end IS NOT NULL AND period_start <= ? AND period_end >= ?)
      OR ((period_start IS NULL OR period_end IS NULL) AND payment_date BETWEEN ? AND ?)
    )
    ORDER BY COALESCE(period_end, payment_date) DESC, payment_date DESC
  `).all(userId, endDate, startDate, startDate, endDate);
}

function getEarningsPayments(db, userId, startDate, endDate) {
  const basis = getPaymentBasis(startDate, endDate);
  const list = basis === BASIS.datePaid ? listByDatePaid : listByPayPeriod;
  const payments = list(db, userId, startDate, endDate)
    .map((payment) => ({ ...payment, before_timetracker: isBeforeTimeTracker(payment) }));
  const totalPaid = Math.round(payments.reduce((sum, payment) => sum + payment.amount, 0) * 100) / 100;
  return { basis, payments, total_paid: totalPaid };
}

// A verification letter covers the money paid in its period, oldest first
function getLetterPayments(db, userId, startDate, endDate) {
  return [...listByDatePaid(db, userId, startDate, endDate)].reverse();
}

// One row per engineer paid in the tax year, by date paid only
function get1099Totals(db, taxYear) {
  return db.prepare(`
    SELECT u.id AS user_id, u.name AS engineer_name, u.engineer_id, u.email, u.company_name, u.legal_name, u.tax_name_type, u.tax_id,
           SUM(ep.amount) AS total_paid, COUNT(ep.id) AS payment_count,
           MIN(ep.payment_date) AS first_payment, MAX(ep.payment_date) AS last_payment
    FROM users u
    JOIN engineer_payments ep ON ep.user_id = u.id AND ep.payment_date BETWEEN ? AND ?
    WHERE u.role = 'engineer'
    GROUP BY u.id
    HAVING total_paid > 0
    ORDER BY u.name
  `).all(`${taxYear}-01-01`, `${taxYear}-12-31`);
}

module.exports = { getPaymentBasis, getEarningsPayments, getLetterPayments, get1099Totals };
