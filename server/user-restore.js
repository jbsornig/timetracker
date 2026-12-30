// Restoring a backup re-creates each user with every saved column, including the password hash.
// Backups made before a column existed get that column's normal default.

const COLUMN_DEFAULTS = {
  id: null, name: null, email: null, password: null, role: 'engineer', engineer_id: null,
  holiday_pay_eligible: 0, holiday_pay_rate: 0, holiday_pay_rates: null, holiday_pay_end_date: null, last_login: null,
  bank_routing: null, bank_account: null, bank_account_type: 'checking',
  bank_routing_2: null, bank_account_2: null, bank_account_type_2: 'checking',
  bank_pct_1: 100, bank_pct_2: 0, pay_delay_months: 0, hold_december_pay: 0,
  address: '', city: '', state: '', zip: '', start_date: '', phone: '', tax_id: '',
  carrier: '', active: 1, exclude_from_costs: 0, company_name: '', legal_name: '', tax_name_type: 'person',
};

const COLUMNS = Object.keys(COLUMN_DEFAULTS);

function restoreUser(db, user) {
  const values = COLUMNS.map(column => user[column] ?? COLUMN_DEFAULTS[column]);
  // created_at only when the backup has it, so older backups fall back to the table default
  const columns = user.created_at ? [...COLUMNS, 'created_at'] : COLUMNS;
  if (user.created_at) values.push(user.created_at);
  db.prepare(`INSERT INTO users (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...values);
}

module.exports = { restoreUser };
