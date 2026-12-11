const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { findForeignEntryIds } = require('./timesheet-entry-ownership');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE timesheet_entries (id INTEGER PRIMARY KEY, timesheet_id INTEGER, entry_date TEXT);
    INSERT INTO timesheet_entries (id, timesheet_id, entry_date) VALUES
      (1, 10, '2026-12-07'), (2, 10, '2026-12-08'),
      (3, 20, '2026-12-07');
  `);
  return db;
}

test('entries of the timesheet being saved are fine', () => {
  assert.deepStrictEqual(findForeignEntryIds(makeDb(), 10, [{ id: 1 }, { id: 2 }]), []);
});

test("another timesheet's entry is caught", () => {
  assert.deepStrictEqual(findForeignEntryIds(makeDb(), 10, [{ id: 1 }, { id: 3 }]), [3]);
});

test('ids that do not exist, or are missing, are caught', () => {
  assert.deepStrictEqual(findForeignEntryIds(makeDb(), 10, [{ id: 99 }, {}, { id: 'abc' }]), [99, undefined, 'abc']);
});

test('the timesheet id may arrive as a string from the URL', () => {
  assert.deepStrictEqual(findForeignEntryIds(makeDb(), '10', [{ id: 2 }, { id: '1' }]), []);
});
