const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { maskBankFields, viewBankDetails } = require('./bank-details');

const ENGINEER = {
  id: 7, name: 'John Smith', bank_routing: '011000015', bank_account: '1234567890', bank_account_type: 'savings',
  bank_routing_2: '021000021', bank_account_2: '0098765', bank_account_type_2: 'checking', bank_pct_1: 80, bank_pct_2: 20,
};

function makeDb(engineer = ENGINEER) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, bank_routing TEXT, bank_account TEXT, bank_account_type TEXT,
      bank_routing_2 TEXT, bank_account_2 TEXT, bank_account_type_2 TEXT, bank_pct_1 INTEGER, bank_pct_2 INTEGER);
    CREATE TABLE user_profile_history (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, changed_by TEXT NOT NULL,
      field_name TEXT NOT NULL, old_value TEXT, new_value TEXT, changed_at DATETIME DEFAULT CURRENT_TIMESTAMP);
  `);
  const columns = Object.keys(engineer);
  db.prepare(`INSERT INTO users (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...Object.values(engineer));
  return db;
}

const getHistory = (db) => db.prepare('SELECT * FROM user_profile_history').all();

test('the user list carries only the last 4 digits', () => {
  const listed = JSON.parse(JSON.stringify(maskBankFields(ENGINEER)));
  assert.equal(listed.bank_routing_masked, '****0015');
  assert.equal(listed.bank_account_masked, '****7890');
  assert.equal(listed.bank_account_2_masked, '****8765');
  assert.equal(listed.has_banking, true);
  assert.equal(listed.has_split, true);
  assert.equal(listed.bank_account_type, 'savings');
  const text = JSON.stringify(listed);
  for (const number of ['011000015', '1234567890', '021000021', '0098765']) assert.ok(!text.includes(number));
});

test('a user without bank details lists as having none', () => {
  const listed = maskBankFields({ id: 1, bank_routing: null, bank_account: null, bank_pct_2: 0 });
  assert.equal(listed.bank_routing_masked, null);
  assert.equal(listed.has_banking, false);
  assert.equal(listed.has_split, false);
});

test('viewing returns full numbers with leading zeros', () => {
  assert.deepEqual(viewBankDetails(makeDb(), 7, 'Pat Admin'), {
    user_id: 7, bank_routing: '011000015', bank_account: '1234567890', bank_routing_2: '021000021', bank_account_2: '0098765',
  });
});

test('each view records who looked and when, without the numbers', () => {
  const db = makeDb();
  viewBankDetails(db, 7, 'Pat Admin');
  viewBankDetails(db, 7, 'Pat Admin');
  const history = getHistory(db);
  assert.equal(history.length, 2);
  assert.equal(history[0].user_id, 7);
  assert.equal(history[0].changed_by, 'Pat Admin');
  assert.equal(history[0].field_name, 'bank_details_viewed');
  assert.ok(history[0].changed_at);
  assert.ok(!JSON.stringify(history).includes('011000015'));
});

test('an unknown user returns nothing and records nothing', () => {
  const db = makeDb();
  assert.equal(viewBankDetails(db, 99, 'Pat Admin'), null);
  assert.equal(getHistory(db).length, 0);
});

test('numbers are not returned when the view cannot be recorded', () => {
  const db = makeDb();
  db.exec('DROP TABLE user_profile_history');
  assert.throws(() => viewBankDetails(db, 7, 'Pat Admin'));
});
