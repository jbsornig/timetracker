// The server never sends secrets back to the Settings page. It sends what is saved instead:
// a yes/no for the mail password and Telegram token, the last 4 digits of the bank account.

const WRITE_ONLY_KEYS = ['smtp_password', 'telegram_bot_token'];
const MASKED_KEYS = ['chase_ach_account'];

export function splitSavedSecrets(data) {
  const values = { ...data };
  const saved = {};
  WRITE_ONLY_KEYS.forEach((key) => {
    saved[key] = Boolean(values[`${key}_set`]);
    delete values[`${key}_set`];
    values[key] = '';
  });
  MASKED_KEYS.forEach((key) => {
    saved[key] = values[`${key}_last4`] || '';
    delete values[`${key}_last4`];
    values[key] = '';
  });
  return { values, saved };
}
