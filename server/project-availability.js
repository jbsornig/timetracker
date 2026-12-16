// "Available from" date on a project: a PO received before work may be charged to it
// (e.g. received in December for next year). Engineers can be assigned and can see the
// project, but no time can be dated before this day. Blank means no restriction, which
// is what every existing project has.

class AvailabilityError extends Error {}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const dateFormatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const longDateFormatter = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const easternDayFormatter = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'America/New_York' });

function normalizeAvailableFrom(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const text = String(value).trim();
  const match = text.match(DATE_PATTERN);
  if (!match || !isRealDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    throw new AvailabilityError('Available from must be a date (YYYY-MM-DD), or left blank.');
  }
  return text;
}

function formatAvailableFrom(dateStr) {
  return dateFormatter.format(toUtcDate(dateStr));
}

// For a whole period (weekly timesheet's week ending, or a month's period end)
function getPeriodBlockedMessage(availableFrom, periodEnd) {
  if (!availableFrom || !periodEnd || periodEnd >= availableFrom) return null;
  return `This PO opens for time on ${formatAvailableFrom(availableFrom)}. Pick a period ending on or after that date.`;
}

// entries: [{ entry_date, has_hours }]
function getEntriesBlockedMessage(availableFrom, entries) {
  if (!availableFrom) return null;
  const blockedDays = entries
    .filter((entry) => entry.has_hours && entry.entry_date < availableFrom)
    .map((entry) => formatAvailableFrom(entry.entry_date));
  if (blockedDays.length === 0) return null;
  return `No hours can be entered before ${formatAvailableFrom(availableFrom)}, when this PO opens for time. ` +
    `Clear the hours on ${blockedDays.join(', ')}.`;
}

// Start date for the engineer assignment email: the Available from day if it's still ahead,
// otherwise the engineer can start right away.
function describeStartDate(availableFrom, today) {
  if (!availableFrom || availableFrom <= today) return 'Immediately';
  return longDateFormatter.format(toUtcDate(availableFrom));
}

// Today's calendar day (YYYY-MM-DD) in the Eastern US, matching the rest of the server
function getTodayEastern(now = new Date()) {
  return easternDayFormatter.format(now);
}

function addColumn(db) {
  const columns = db.prepare('PRAGMA table_info(projects)').all();
  if (!columns.some((column) => column.name === 'available_from')) {
    db.exec('ALTER TABLE projects ADD COLUMN available_from DATE');
  }
}

function toUtcDate(dateStr) {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function isRealDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

module.exports = {
  normalizeAvailableFrom, AvailabilityError, formatAvailableFrom,
  getPeriodBlockedMessage, getEntriesBlockedMessage, addColumn,
  describeStartDate, getTodayEastern,
};
