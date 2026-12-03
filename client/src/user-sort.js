// Column sorting for the Users page tables. Blank values (no Engineer ID, banking
// not set, no holiday pay, never logged in) always sort to the bottom, and ties
// fall back to name A to Z so the order is stable.

const textCollator = new Intl.Collator('en-US', { sensitivity: 'base', numeric: true });

export const USER_SORT_COLUMNS = {
  name: { getValue: (u) => u.name, firstDirection: 'asc' },
  email: { getValue: (u) => u.email, firstDirection: 'asc' },
  engineer_id: { getValue: (u) => u.engineer_id, firstDirection: 'asc' },
  bank: { getValue: (u) => (u.has_banking ? 1 : null), firstDirection: 'asc' },
  holiday_pay: { getValue: (u) => (u.holiday_pay_eligible ? Number(u.holiday_pay_rate) || 0 : null), firstDirection: 'desc' },
  last_login: { getValue: (u) => u.last_login, firstDirection: 'desc' },
};

export const DEFAULT_USER_SORT = { key: 'name', direction: 'asc' };

export function sortUsers(users, { key, direction }) {
  const column = USER_SORT_COLUMNS[key];
  if (!column) return users;
  const sign = direction === 'desc' ? -1 : 1;
  return [...users].sort((a, b) => {
    const byColumn = compareValues(column.getValue(a), column.getValue(b), sign);
    return byColumn !== 0 ? byColumn : compareValues(a.name, b.name, 1);
  });
}

export function nextSort(current, key) {
  if (current.key === key) {
    return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' };
  }
  return { key, direction: USER_SORT_COLUMNS[key]?.firstDirection || 'asc' };
}

function compareValues(a, b, sign) {
  const aBlank = isBlank(a);
  const bBlank = isBlank(b);
  if (aBlank || bBlank) return aBlank === bBlank ? 0 : aBlank ? 1 : -1;
  const result = typeof a === 'number' && typeof b === 'number'
    ? a - b
    : textCollator.compare(String(a).trim(), String(b).trim());
  return result * sign;
}

function isBlank(value) {
  return value === null || value === undefined || String(value).trim() === '';
}
