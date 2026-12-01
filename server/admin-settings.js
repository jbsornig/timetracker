// What the admin Settings page loads and saves. The mail password is write-only: the page
// learns only whether one is saved, and a blank password field keeps the saved one.

const PASSWORD_KEY = 'smtp_password';
const PASSWORD_SET_FLAG = 'smtp_password_set';

function toAdminSettings(settings) {
  const { [PASSWORD_KEY]: password, ...rest } = settings;
  return { ...rest, [PASSWORD_SET_FLAG]: Boolean(password) };
}

function toSavableSettings(body) {
  const { [PASSWORD_SET_FLAG]: _flag, ...rest } = body || {};
  const password = rest[PASSWORD_KEY];
  if (typeof password !== 'string' || password.trim() === '') {
    const { [PASSWORD_KEY]: _blank, ...withoutPassword } = rest;
    return withoutPassword;
  }
  return rest;
}

module.exports = { toAdminSettings, toSavableSettings, PASSWORD_SET_FLAG };
