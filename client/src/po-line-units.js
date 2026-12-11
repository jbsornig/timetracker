// Units an engineer enters per PO line on a piece-rate submission, keyed by line number.
// Blank or zero boxes are lines they are not billing this month.

const QUANTITY_TOLERANCE = 0.0001;

function readUnits(value) {
  if (value === '' || value === null || value === undefined) return 0;
  return Number(value);
}

function roundToCents(value) {
  return Math.round(value * 100) / 100;
}

// Per-line pay and whether the units fit, plus totals for the form footer
export function summarizeLineUnits(lines, lineUnits) {
  const rows = lines.map(line => {
    const units = readUnits(lineUnits[line.line_number]);
    const valid = Number.isFinite(units) && units >= 0;
    return {
      line,
      units: valid ? units : 0,
      invalid: !valid,
      over: valid && units > line.remaining_units + QUANTITY_TOLERANCE,
      pay: valid ? roundToCents(units * (line.pay_per_unit || 0)) : 0,
    };
  });
  const filled = rows.filter(row => row.units > 0);
  return {
    rows,
    filledCount: filled.length,
    totalUnits: filled.reduce((sum, row) => sum + row.units, 0),
    totalPay: roundToCents(filled.reduce((sum, row) => sum + row.pay, 0)),
  };
}

// The first problem to show the engineer, or '' when the submission can be sent
export function getLineUnitsError(lines, lineUnits) {
  const { rows, filledCount } = summarizeLineUnits(lines, lineUnits);
  const invalid = rows.find(row => row.invalid);
  if (invalid) return `Units on PO line ${invalid.line.line_number} must be a positive number`;
  const over = rows.find(row => row.over);
  if (over) return `Only ${Math.max(0, over.line.remaining_units)} units are left on PO line ${over.line.line_number}`;
  if (filledCount === 0) return 'Enter units on at least one PO line';
  return '';
}

// Piece-rate submissions cover a whole calendar month: the month of the given YYYY-MM-DD date
export function getWholeMonth(dateText) {
  const [year, month] = dateText.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthText = String(month).padStart(2, '0');
  return { period_start: `${year}-${monthText}-01`, period_end: `${year}-${monthText}-${String(lastDay).padStart(2, '0')}` };
}

// Request body lines: only the boxes that were filled in
export function buildPoLinesRequest(lines, lineUnits) {
  return summarizeLineUnits(lines, lineUnits).rows
    .filter(row => row.units > 0)
    .map(row => ({ po_line_number: row.line.line_number, units: row.units }));
}
