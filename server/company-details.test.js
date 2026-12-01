const test = require('node:test');
const assert = require('node:assert');
const { getCompanyDetails } = require('./company-details');

test('keeps the letterhead fields a printed PO or invoice shows', () => {
  const settings = {
    company_name: 'UTech', company_address: '1 Main', company_city_state_zip: 'Lapeer, MI', company_phone: '555',
    company_fax: '556', company_email: 'ap@utech.example', company_logo: 'data:image/png;base64,AA', invoice_sales_person: 'Jim',
  };
  assert.deepStrictEqual(getCompanyDetails(settings), settings);
});

test('never passes along passwords, tokens, bank or signature settings', () => {
  const shown = getCompanyDetails({
    company_name: 'UTech', smtp_email: 'm@x.com', smtp_password: 'secret', telegram_bot_token: 't', chase_ach_account: '123',
    signature_image: 'data:', company_ein: '12-345', next_invoice_number: '5300',
  });
  assert.deepStrictEqual(shown, { company_name: 'UTech' });
});
