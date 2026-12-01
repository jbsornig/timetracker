// The company letterhead that printed purchase orders and invoices show. Pages get only
// these settings, never the full settings table (mail password, bank account, tokens).

const COMPANY_DETAIL_KEYS = [
  'company_name',
  'company_address',
  'company_city_state_zip',
  'company_phone',
  'company_fax',
  'company_email',
  'company_logo',
  'invoice_sales_person',
];

function getCompanyDetails(settings) {
  return Object.fromEntries(COMPANY_DETAIL_KEYS.filter(key => settings[key] != null).map(key => [key, settings[key]]));
}

module.exports = { getCompanyDetails };
