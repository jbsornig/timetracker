// What the admin Settings page loads and saves. Secrets never go back to the browser:
// - write-only keys (mail password, Telegram bot token): the page learns only whether one is saved
// - masked keys (bank account): the page sees only the last 4 digits
// On save, a blank secret field keeps the saved value.

const WRITE_ONLY_KEYS = ['smtp_password', 'telegram_bot_token'];
const MASKED_KEYS = ['chase_ach_account'];
const SECRET_KEYS = [...WRITE_ONLY_KEYS, ...MASKED_KEYS];
const VISIBLE_DIGITS = 4;

const savedFlagKey = (key) => `${key}_set`;
const lastDigitsKey = (key) => `${key}_last4`;
const DISPLAY_ONLY_KEYS = [...WRITE_ONLY_KEYS.map(savedFlagKey), ...MASKED_KEYS.map(lastDigitsKey)];

function isBlank(value) {
  return typeof value !== 'string' || value.trim() === '';
}

function withoutKeys(object, keys) {
  return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
}

function toAdminSettings(settings) {
  const flags = WRITE_ONLY_KEYS.map(key => [savedFlagKey(key), !isBlank(settings[key])]);
  const masks = MASKED_KEYS.map(key => [lastDigitsKey(key), isBlank(settings[key]) ? '' : settings[key].slice(-VISIBLE_DIGITS)]);
  return { ...withoutKeys(settings, SECRET_KEYS), ...Object.fromEntries([...flags, ...masks]) };
}

function toSavableSettings(body) {
  const blankSecrets = SECRET_KEYS.filter(key => isBlank((body || {})[key]));
  return withoutKeys(body || {}, [...DISPLAY_ONLY_KEYS, ...blankSecrets]);
}

module.exports = { toAdminSettings, toSavableSettings, SECRET_KEYS };
