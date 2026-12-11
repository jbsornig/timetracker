// Piece-rate projects with customer PO lines: an engineer reports units on several of their PO lines
// in one go. Each line becomes its own submission (one per line per month), so approval, invoicing
// and payroll work line by line as before. Every line is checked first and nothing is saved unless
// all of them pass.

const { PoLineBillingError, resolveEngineerLine, priceEngineerUnits } = require('./po-line-billing');

// Lines the engineer filled in, with blanks and zeros left out
function readRequestedLines(lines) {
  if (!Array.isArray(lines)) return [];
  return lines
    .filter(entry => entry && entry.units !== '' && entry.units !== null && entry.units !== undefined && Number(entry.units) !== 0)
    .map(entry => ({ lineNumber: Number(entry.po_line_number), units: Number(entry.units) }));
}

function assertValidRequest(requested) {
  if (requested.length === 0) throw new PoLineBillingError('Enter units on at least one PO line.');
  const seen = new Set();
  requested.forEach(({ lineNumber, units }) => {
    if (!Number.isFinite(units) || units <= 0) {
      throw new PoLineBillingError(`Units on PO line ${lineNumber} must be a positive number.`);
    }
    if (seen.has(lineNumber)) throw new PoLineBillingError(`PO line ${lineNumber} is listed twice.`);
    seen.add(lineNumber);
  });
}

function assertNoSubmissionThisMonth(db, { user_id, project_id, period_start }, lineNumber) {
  const existing = db.prepare(
    "SELECT id FROM timesheets WHERE user_id = ? AND project_id = ? AND po_line_number = ? AND period_start = ? AND status != 'rejected'"
  ).get(user_id, project_id, lineNumber, period_start);
  if (existing) {
    throw new PoLineBillingError(`PO line ${lineNumber} already has a submission for this month. Edit that one instead.`);
  }
}

// Returns the new submission ids; throws PoLineBillingError (saving nothing) if any line fails
function createPoLineSubmissions(db, { user_id, project_id, period_start, period_end, lines }) {
  const requested = readRequestedLines(lines);
  assertValidRequest(requested);

  const priced = requested.map(({ lineNumber, units }) => {
    const line = resolveEngineerLine(db, project_id, user_id, lineNumber);
    assertNoSubmissionThisMonth(db, { user_id, project_id, period_start }, line.line_number);
    return { line, units, ...priceEngineerUnits(line, units) };
  });

  const insert = db.prepare(`
    INSERT INTO timesheets (user_id, project_id, week_ending, period_start, period_end, units, amount, po_line_number, bill_unit_price)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertAll = db.transaction(() => priced.map(p =>
    insert.run(user_id, project_id, period_end, period_start, period_end, p.units, p.amount, p.line.line_number, p.bill_unit_price).lastInsertRowid
  ));
  return insertAll();
}

module.exports = { createPoLineSubmissions };
