// Suggests the next Engineer ID (ENG-nnn) for a new engineer: one more than the
// largest number already used by anyone, active or not, so IDs are never reused.

const ENGINEER_ID_PATTERN = /^ENG-(\d+)$/i;
const MIN_DIGITS = 3;

export function getNextEngineerId(users) {
  const largest = users.reduce((max, user) => {
    const match = (user.engineer_id || '').trim().match(ENGINEER_ID_PATTERN);
    return match ? Math.max(max, parseInt(match[1], 10)) : max;
  }, 0);
  return `ENG-${String(largest + 1).padStart(MIN_DIGITS, '0')}`;
}

// Returns the other person already using this Engineer ID, if any.
// excludeUserId is the person being edited, so their own ID is not a clash.
export function findEngineerIdOwner(users, engineerId, excludeUserId) {
  const wanted = normalizeEngineerId(engineerId);
  if (!wanted) return undefined;
  return users.find((user) => user.id !== excludeUserId && normalizeEngineerId(user.engineer_id) === wanted);
}

function normalizeEngineerId(engineerId) {
  return (engineerId || '').trim().toUpperCase();
}
