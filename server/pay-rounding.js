// Engineer pay rounded to the cent, one payroll line at a time.
//
// Hours in quarters times a rate like $94.50 can land on a half cent (28.25 x 94.50 =
// $2,669.625). Engineers invoice each month or PO rounded on its own, so the payroll
// report rounds each line the same way and builds its totals from the rounded lines.
// Half cents always go up, in the engineer's favor.

// Precision used to strip floating-point noise before rounding: 1.005 is stored as
// 1.00499999999..., which would otherwise round down.
const NOISE_PRECISION = 12;

function roundPayToCents(amount) {
  const cents = Number(((Number(amount) || 0) * 100).toPrecision(NOISE_PRECISION));
  return Math.round(cents) / 100;
}

function roundPayRows(rows) {
  return rows.map((row) => ({ ...row, total_pay: roundPayToCents(row.total_pay) }));
}

module.exports = { roundPayToCents, roundPayRows };
