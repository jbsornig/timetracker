// "Available from" on a project: no time can be dated before that day. The server
// enforces it; these helpers only label projects and days on screen.

const dateFormatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

export function formatAvailableFrom(dateStr) {
  const [year, month, day] = dateStr.split('-').map(Number);
  return dateFormatter.format(new Date(Date.UTC(year, month - 1, day)));
}

export function isBeforeAvailable(project, dateStr) {
  return Boolean(project?.available_from && dateStr < project.available_from);
}

// "Starts Jan 1, 2027" while the project is not yet open for time
export function getStartsLabel(project, today) {
  return isBeforeAvailable(project, today) ? `Starts ${formatAvailableFrom(project.available_from)}` : null;
}
