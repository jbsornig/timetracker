// Full bank numbers leave the server only through viewBankDetails, which records who looked.
// The user list gets the last 4 digits.

const VISIBLE_DIGITS = 4;
const VIEWED_FIELD_NAME = 'bank_details_viewed';

function maskNumber(number) {
  return number ? '****' + number.slice(-VISIBLE_DIGITS) : null;
}

function maskBankFields(user) {
  const { bank_routing, bank_account, bank_routing_2, bank_account_2, ...rest } = user;
  return {
    ...rest,
    bank_routing_masked: maskNumber(bank_routing),
    bank_account_masked: maskNumber(bank_account),
    bank_routing_2_masked: maskNumber(bank_routing_2),
    bank_account_2_masked: maskNumber(bank_account_2),
    has_banking: !!(bank_routing && bank_account),
    has_split: !!(bank_routing_2 && bank_account_2 && user.bank_pct_2 > 0),
  };
}

// Returns null for an unknown user. The view is recorded first, so numbers never go out unrecorded.
function viewBankDetails(db, userId, viewerName) {
  const user = db.prepare('SELECT id AS user_id, bank_routing, bank_account, bank_routing_2, bank_account_2 FROM users WHERE id = ?').get(userId);
  if (!user) return null;
  db.prepare('INSERT INTO user_profile_history (user_id, changed_by, field_name, old_value, new_value) VALUES (?, ?, ?, ?, ?)')
    .run(user.user_id, viewerName, VIEWED_FIELD_NAME, '', '');
  return user;
}

module.exports = { maskBankFields, viewBankDetails };
