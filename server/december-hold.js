// Engineers who want exactly 12 payments in each calendar year have their December pay
// held and paid in January. The December payroll report leaves them out (so the ACH file
// does too); the January report picks their December hours up as carried-forward pay.

const DECEMBER = '12';

function addColumn(db) {
  const columns = db.prepare('PRAGMA table_info(users)').all().map((column) => column.name);
  if (!columns.includes('hold_december_pay')) {
    db.exec('ALTER TABLE users ADD COLUMN hold_december_pay INTEGER DEFAULT 0');
  }
}

// A payroll run whose period starts and ends inside one December
function isDecemberPeriod(periodStart, periodEnd) {
  if (!periodStart || !periodEnd) return false;
  return periodStart.slice(5, 7) === DECEMBER && periodStart.slice(0, 7) === periodEnd.slice(0, 7);
}

function getHeldUserIds(db) {
  return db.prepare('SELECT id FROM users WHERE hold_december_pay = 1').all().map((user) => user.id);
}

// { kept, held }: rows for engineers whose December pay is held move to `held`
function splitHeldRows(rows, heldUserIds) {
  const held = new Set(heldUserIds);
  return {
    kept: rows.filter((row) => !held.has(row.user_id)),
    held: rows.filter((row) => held.has(row.user_id)),
  };
}

function applyDecemberHold(db, { periodStart, periodEnd, data, lateTimesheets }) {
  if (!isDecemberPeriod(periodStart, periodEnd)) {
    return { data, lateTimesheets, heldForJanuary: [] };
  }
  const heldUserIds = getHeldUserIds(db);
  const pay = splitHeldRows(data, heldUserIds);
  const late = splitHeldRows(lateTimesheets, heldUserIds);
  return { data: pay.kept, lateTimesheets: late.kept, heldForJanuary: [...pay.held, ...late.held] };
}

module.exports = { addColumn, isDecemberPeriod, splitHeldRows, applyDecemberHold };
