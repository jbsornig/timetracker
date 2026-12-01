import { splitSavedSecrets } from './secret-settings';

describe('splitSavedSecrets', () => {
  it('turns the server summary into blank fields plus what is saved', () => {
    const { values, saved } = splitSavedSecrets({
      company_name: 'UTech', smtp_password_set: true, telegram_bot_token_set: false, chase_ach_account_last4: '9397',
    });
    expect(values).toEqual({ company_name: 'UTech', smtp_password: '', telegram_bot_token: '', chase_ach_account: '' });
    expect(saved).toEqual({ smtp_password: true, telegram_bot_token: false, chase_ach_account: '9397' });
  });

  it('treats missing summary fields as nothing saved', () => {
    const { saved } = splitSavedSecrets({ company_name: 'UTech' });
    expect(saved).toEqual({ smtp_password: false, telegram_bot_token: false, chase_ach_account: '' });
  });
});
