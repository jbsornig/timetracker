const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { addColumns, readTaxNameFields, saveTaxNameFields, TaxNameError, getTaxNames, logTaxNameChanges } = require('./tax-name');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE user_profile_history (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, changed_by TEXT,
      field_name TEXT, old_value TEXT, new_value TEXT);
    INSERT INTO users (id, name) VALUES (1, 'John Smith');
  `);
  addColumns(db);
  return db;
}

test('existing engineers default to filing under their own name', () => {
  const db = makeDb();
  const user = db.prepare('SELECT company_name, tax_name_type FROM users WHERE id = 1').get();
  assert.deepEqual({ ...user }, { company_name: '', tax_name_type: 'person' });
  addColumns(db); // running the migration again is harmless
});

test('reads and trims the company name and the 1099 choice', () => {
  assert.deepEqual(readTaxNameFields({ company_name: '  Blazer Automation LLC ', tax_name_type: 'company' }),
    { company_name: 'Blazer Automation LLC', legal_name: '', tax_name_type: 'company' });
  assert.deepEqual(readTaxNameFields({ company_name: '', tax_name_type: 'person' }),
    { company_name: '', legal_name: '', tax_name_type: 'person' });
});

test('missing fields fall back to person with no company', () => {
  assert.deepEqual(readTaxNameFields({}), { company_name: '', legal_name: '', tax_name_type: 'person' });
});

test('filing under the company needs a company name', () => {
  assert.throws(() => readTaxNameFields({ company_name: '  ', tax_name_type: 'company' }), TaxNameError);
  assert.throws(() => readTaxNameFields({ company_name: '', tax_name_type: 'company' }), /Enter a company name/);
});

test('refuses an unknown 1099 choice', () => {
  assert.throws(() => readTaxNameFields({ company_name: 'X', tax_name_type: 'other' }), /1099 name must be Person or Company/);
});

test('the chosen name comes first and the other name second', () => {
  assert.deepEqual(getTaxNames({ name: 'John Smith', company_name: 'Blazer Automation LLC', tax_name_type: 'company' }),
    { tax_name: 'Blazer Automation LLC', tax_name_second_line: 'John Smith' });
  assert.deepEqual(getTaxNames({ name: 'John Smith', company_name: 'Blazer Automation LLC', tax_name_type: 'person' }),
    { tax_name: 'John Smith', tax_name_second_line: 'Blazer Automation LLC' });
});

test('with no company there is no second line', () => {
  assert.deepEqual(getTaxNames({ name: 'John Smith', company_name: '', tax_name_type: 'person' }),
    { tax_name: 'John Smith', tax_name_second_line: '' });
  assert.deepEqual(getTaxNames({ name: 'John Smith', company_name: null, tax_name_type: null }),
    { tax_name: 'John Smith', tax_name_second_line: '' });
});

test('changes are recorded in the profile history, unchanged fields are not', () => {
  const db = makeDb();
  const before = { company_name: '', legal_name: '', tax_name_type: 'person' };
  logTaxNameChanges(db, 1, 'admin', before, { company_name: 'Blazer Automation LLC', legal_name: 'Jonathan Smith', tax_name_type: 'company' });
  logTaxNameChanges(db, 1, 'admin', before, before);
  const rows = db.prepare('SELECT field_name, old_value, new_value, changed_by FROM user_profile_history ORDER BY id').all();
  assert.deepEqual(rows.map(r => ({ ...r })), [
    { field_name: 'company_name', old_value: '', new_value: 'Blazer Automation LLC', changed_by: 'admin' },
    { field_name: 'legal_name', old_value: '', new_value: 'Jonathan Smith', changed_by: 'admin' },
    { field_name: 'tax_name_type', old_value: 'person', new_value: 'company', changed_by: 'admin' },
  ]);
});

test('the legal name replaces the everyday name on either line', () => {
  const user = { name: 'Matt Holland', legal_name: 'Matthew D. Holland', company_name: 'MH LLC' };
  assert.deepEqual(getTaxNames({ ...user, tax_name_type: 'person' }), { tax_name: 'Matthew D. Holland', tax_name_second_line: 'MH LLC' });
  assert.deepEqual(getTaxNames({ ...user, tax_name_type: 'company' }), { tax_name: 'MH LLC', tax_name_second_line: 'Matthew D. Holland' });
});

test('a page that does not send the legal name keeps it, a blank one clears it', () => {
  const current = { legal_name: 'Mary T Bradford' };
  assert.equal(readTaxNameFields({ company_name: '' }, current).legal_name, 'Mary T Bradford');
  assert.equal(readTaxNameFields({ legal_name: ' ' }, current).legal_name, '');
  assert.equal(readTaxNameFields({ legal_name: ' Ann ' }, current).legal_name, 'Ann');
});

test('saves all three fields', () => {
  const db = makeDb();
  const fields = { company_name: 'A LLC', legal_name: 'Jonathan Smith', tax_name_type: 'company' };
  saveTaxNameFields(db, 1, fields);
  assert.deepEqual({ ...db.prepare('SELECT company_name, legal_name, tax_name_type FROM users WHERE id = 1').get() }, fields);
});
