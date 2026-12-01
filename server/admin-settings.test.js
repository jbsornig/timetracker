const test = require('node:test');
const assert = require('node:assert');
const { toAdminSettings, toSavableSettings } = require('./admin-settings');

test('never sends the mail password, only whether one is saved', () => {
  const shown = toAdminSettings({ company_name: 'UTech', smtp_email: 'm@x.com', smtp_password: 'secret' });
  assert.strictEqual(shown.smtp_password, undefined);
  assert.strictEqual(shown.smtp_password_set, true);
  assert.strictEqual(shown.smtp_email, 'm@x.com');
});

test('never sends the Telegram bot token, only whether one is saved', () => {
  const shown = toAdminSettings({ telegram_bot_token: '123:ABC', telegram_chat_id: '42' });
  assert.strictEqual(shown.telegram_bot_token, undefined);
  assert.strictEqual(shown.telegram_bot_token_set, true);
  assert.strictEqual(shown.telegram_chat_id, '42');
});

test('sends only the last 4 digits of the bank account', () => {
  const shown = toAdminSettings({ chase_ach_account: '123456789397' });
  assert.strictEqual(shown.chase_ach_account, undefined);
  assert.strictEqual(shown.chase_ach_account_last4, '9397');
});

test('reports nothing saved when secrets are missing or blank', () => {
  const shown = toAdminSettings({ company_name: 'UTech', smtp_password: '', chase_ach_account: '' });
  assert.deepStrictEqual(shown, {
    company_name: 'UTech', smtp_password_set: false, telegram_bot_token_set: false, chase_ach_account_last4: '',
  });
});

test('a blank secret on save keeps the saved one', () => {
  const body = { company_name: 'UTech', smtp_password: '', telegram_bot_token: '   ', chase_ach_account: null };
  assert.deepStrictEqual(toSavableSettings(body), { company_name: 'UTech' });
});

test('new secrets are saved and the display-only fields are never stored', () => {
  const saved = toSavableSettings({
    company_name: 'UTech', smtp_password: 'new-pass', telegram_bot_token: '9:XYZ', chase_ach_account: '5551234',
    smtp_password_set: true, telegram_bot_token_set: true, chase_ach_account_last4: '9397',
  });
  assert.deepStrictEqual(saved, {
    company_name: 'UTech', smtp_password: 'new-pass', telegram_bot_token: '9:XYZ', chase_ach_account: '5551234',
  });
});

test('an empty request saves nothing', () => {
  assert.deepStrictEqual(toSavableSettings(undefined), {});
});
