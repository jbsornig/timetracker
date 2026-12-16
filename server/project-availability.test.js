const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const {
  normalizeAvailableFrom, AvailabilityError, formatAvailableFrom,
  getPeriodBlockedMessage, getEntriesBlockedMessage, addColumn,
  describeStartDate, getTodayEastern,
} = require('./project-availability');

test('normalizeAvailableFrom: blank means no restriction', () => {
  assert.strictEqual(normalizeAvailableFrom(undefined), null);
  assert.strictEqual(normalizeAvailableFrom(null), null);
  assert.strictEqual(normalizeAvailableFrom('  '), null);
});

test('normalizeAvailableFrom: keeps a real YYYY-MM-DD date', () => {
  assert.strictEqual(normalizeAvailableFrom(' 2027-01-01 '), '2027-01-01');
});

test('normalizeAvailableFrom: rejects anything that is not a real date', () => {
  for (const bad of ['01/01/2027', '2027-13-01', '2027-02-30', 'soon']) {
    assert.throws(() => normalizeAvailableFrom(bad), AvailabilityError, bad);
  }
});

test('formatAvailableFrom: reads like Jan 1, 2027 regardless of time zone', () => {
  assert.strictEqual(formatAvailableFrom('2027-01-01'), 'Jan 1, 2027');
});

test('getPeriodBlockedMessage: blocks periods that end before the start date', () => {
  assert.match(getPeriodBlockedMessage('2027-01-01', '2026-12-31'), /opens for time on Jan 1, 2027/);
});

test('getPeriodBlockedMessage: allows periods ending on or after the start, or no start date', () => {
  assert.strictEqual(getPeriodBlockedMessage('2027-01-01', '2027-01-01'), null);
  assert.strictEqual(getPeriodBlockedMessage('2027-01-01', '2027-01-03'), null);
  assert.strictEqual(getPeriodBlockedMessage(null, '2026-12-31'), null);
});

test('getEntriesBlockedMessage: names the days before the start that have hours', () => {
  const entries = [
    { entry_date: '2026-12-28', has_hours: false },
    { entry_date: '2026-12-30', has_hours: true },
    { entry_date: '2026-12-31', has_hours: true },
    { entry_date: '2027-01-01', has_hours: true },
  ];
  const message = getEntriesBlockedMessage('2027-01-01', entries);
  assert.match(message, /before Jan 1, 2027/);
  assert.match(message, /Dec 30, 2026, Dec 31, 2026/);
  assert.doesNotMatch(message, /Dec 28/);
});

test('getEntriesBlockedMessage: fine when only days on or after the start have hours', () => {
  const entries = [{ entry_date: '2026-12-31', has_hours: false }, { entry_date: '2027-01-02', has_hours: true }];
  assert.strictEqual(getEntriesBlockedMessage('2027-01-01', entries), null);
  assert.strictEqual(getEntriesBlockedMessage(null, [{ entry_date: '2020-01-01', has_hours: true }]), null);
});

test('addColumn: adds available_from once, existing projects stay unrestricted', () => {
  const db = new Database(':memory:');
  db.exec("CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO projects (name) VALUES ('Existing PO')");
  addColumn(db);
  addColumn(db);
  assert.strictEqual(db.prepare('SELECT available_from FROM projects').get().available_from, null);
});

test('describeStartDate: a future start date is spelled out in full', () => {
  assert.strictEqual(describeStartDate('2027-01-05', '2026-12-16'), 'January 5, 2027');
});

test('describeStartDate: no start date means Immediately', () => {
  assert.strictEqual(describeStartDate(null, '2026-12-16'), 'Immediately');
  assert.strictEqual(describeStartDate('', '2026-12-16'), 'Immediately');
});

test('describeStartDate: a start date of today or earlier means Immediately', () => {
  assert.strictEqual(describeStartDate('2026-12-16', '2026-12-16'), 'Immediately');
  assert.strictEqual(describeStartDate('2026-11-01', '2026-12-16'), 'Immediately');
});

test('getTodayEastern: returns the Eastern calendar day as YYYY-MM-DD', () => {
  // 03:00 UTC on Dec 17 is still Dec 16 in the Eastern US
  assert.strictEqual(getTodayEastern(new Date('2026-12-17T03:00:00Z')), '2026-12-16');
  assert.strictEqual(getTodayEastern(new Date('2026-12-17T06:00:00Z')), '2026-12-17');
});
