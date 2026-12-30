const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { restoreUser } = require('./user-restore');

// The users table as it stands in production
function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL,
      role TEXT DEFAULT 'engineer', engineer_id TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      holiday_pay_eligible INTEGER DEFAULT 0, holiday_pay_rate REAL DEFAULT 0, last_login DATETIME,
      holiday_pay_rates TEXT, holiday_pay_end_date TEXT, hold_december_pay INTEGER DEFAULT 0,
      bank_routing TEXT, bank_account TEXT, bank_account_type TEXT DEFAULT 'checking',
      bank_routing_2 TEXT, bank_account_2 TEXT, bank_account_type_2 TEXT DEFAULT 'checking',
      bank_pct_1 INTEGER DEFAULT 100, bank_pct_2 INTEGER DEFAULT 0, pay_delay_months INTEGER DEFAULT 0,
      address TEXT DEFAULT '', city TEXT DEFAULT '', state TEXT DEFAULT '', zip TEXT DEFAULT '', start_date TEXT DEFAULT '',
      phone TEXT DEFAULT '', tax_id TEXT DEFAULT '', carrier TEXT DEFAULT '', active INTEGER DEFAULT 1,
      exclude_from_costs INTEGER DEFAULT 0, company_name TEXT DEFAULT '', legal_name TEXT DEFAULT '', tax_name_type TEXT DEFAULT 'person'
    );
  `);
  return db;
}

const ENGINEER = {
  id: 43, name: 'John Smith', email: 'john@example.test', password: '$2a$10$hash', role: 'engineer', engineer_id: 'ENG-003',
  created_at: '2025-01-15 10:00:00', holiday_pay_eligible: 1, holiday_pay_rate: 85, hold_december_pay: 1,
  holiday_pay_rates: '[{"rate":85,"start_date":null}]', holiday_pay_end_date: '2027-06-30', last_login: '2026-12-01 08:00:00',
  bank_routing: '111000025', bank_account: '1234567', bank_account_type: 'savings',
  bank_routing_2: '222000111', bank_account_2: '7654321', bank_account_type_2: 'checking',
  bank_pct_1: 80, bank_pct_2: 20, pay_delay_months: 1,
  address: '1 Main St', city: 'Vance', state: 'AL', zip: '35490', start_date: '2025-01-20',
  phone: '(205) 555-0100', tax_id: 'iv:tag:cipher', carrier: 'verizon', active: 0, exclude_from_costs: 1,
  company_name: 'Blazer Automation LLC', legal_name: 'Jonathan Smith', tax_name_type: 'company',
};

test('a backed-up user comes back exactly as it was saved', () => {
  const source = makeDb();
  const columns = Object.keys(ENGINEER);
  source.prepare(`INSERT INTO users (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...columns.map(c => ENGINEER[c]));
  const backedUp = source.prepare('SELECT * FROM users').get();

  const target = makeDb();
  restoreUser(target, backedUp);
  assert.deepEqual({ ...target.prepare('SELECT * FROM users').get() }, { ...backedUp });
});

test('inactive engineers stay inactive and keep their carrier and cost setting', () => {
  const db = makeDb();
  restoreUser(db, ENGINEER);
  const row = db.prepare('SELECT active, carrier, exclude_from_costs FROM users WHERE id = 43').get();
  assert.deepEqual({ ...row }, { active: 0, carrier: 'verizon', exclude_from_costs: 1 });
});

test('an older backup without the newer fields gets the normal defaults', () => {
  const db = makeDb();
  const { carrier, active, exclude_from_costs, company_name, legal_name, tax_name_type, ...older } = ENGINEER;
  restoreUser(db, older);
  const row = db.prepare('SELECT active, carrier, exclude_from_costs, company_name, legal_name, tax_name_type FROM users WHERE id = 43').get();
  assert.deepEqual({ ...row }, { active: 1, carrier: '', exclude_from_costs: 0, company_name: '', legal_name: '', tax_name_type: 'person' });
});
