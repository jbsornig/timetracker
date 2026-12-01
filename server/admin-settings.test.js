const test = require('node:test');
const assert = require('node:assert');
const { toAdminSettings, toSavableSettings } = require('./admin-settings');

test('never sends the mail password, only whether one is saved', () => {
  const shown = toAdminSettings({ company_name: 'UTech', smtp_email: 'm@x.com', smtp_password: 'secret' });
  assert.deepStrictEqual(shown, { company_name: 'UTech', smtp_email: 'm@x.com', smtp_password_set: true });
});

test('reports no saved password when it is missing or blank', () => {
  assert.strictEqual(toAdminSettings({ company_name: 'UTech' }).smtp_password_set, false);
  assert.strictEqual(toAdminSettings({ smtp_password: '' }).smtp_password_set, false);
});

test('a blank password on save keeps the saved one', () => {
  assert.deepStrictEqual(toSavableSettings({ company_name: 'UTech', smtp_password: '' }), { company_name: 'UTech' });
  assert.deepStrictEqual(toSavableSettings({ company_name: 'UTech', smtp_password: '   ' }), { company_name: 'UTech' });
  assert.deepStrictEqual(toSavableSettings({ company_name: 'UTech', smtp_password: null }), { company_name: 'UTech' });
});

test('a new password is saved and the saved-flag is never stored', () => {
  const saved = toSavableSettings({ company_name: 'UTech', smtp_password: 'new-pass', smtp_password_set: true });
  assert.deepStrictEqual(saved, { company_name: 'UTech', smtp_password: 'new-pass' });
});

test('an empty request saves nothing', () => {
  assert.deepStrictEqual(toSavableSettings(undefined), {});
});
