// Saving hours sends a list of day rows (entries) by id. Only rows that belong to the
// timesheet being saved may change: otherwise someone could send another engineer's
// entry ids through their own draft and rewrite hours on an approved or invoiced sheet.

// Ids in the request that are not entries of this timesheet (missing ids included)
function findForeignEntryIds(db, timesheetId, entries) {
  const ownIds = new Set(
    db.prepare('SELECT id FROM timesheet_entries WHERE timesheet_id = ?').all(timesheetId).map((row) => row.id)
  );
  return entries
    .map((entry) => entry.id)
    .filter((id) => !ownIds.has(Number(id)));
}

module.exports = { findForeignEntryIds };
