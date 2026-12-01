// Dates the user picks or sees as "today" must follow their own clock. toISOString() is UTC,
// which in US time zones rolls over to tomorrow in the evening (7-8 PM Eastern) and on the
// last day of a month picks next month.

export function toLocalDateStr(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getLocalToday() {
  return toLocalDateStr(new Date());
}
