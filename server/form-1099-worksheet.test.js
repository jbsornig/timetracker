const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { getDueDate, getMinimum, buildWorksheet } = require('./form-1099-worksheet');

const GOOD_ADDRESS = { address: '1 Main St', city: 'Moody', state: 'AL', zip: '35004' };
const SETTINGS = { company_name: 'UTech', company_address: '9 Oak', company_city_state_zip: 'Moody, AL 35004', company_phone: '555', company_ein: '12-3456789', smtp_pass: 'secret' };

function build(people, year = 2026, settings = SETTINGS) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, engineer_id TEXT, email TEXT, role TEXT DEFAULT 'engineer', company_name TEXT, legal_name TEXT,
      tax_name_type TEXT, tax_id TEXT, address TEXT, city TEXT, state TEXT, zip TEXT, exclude_from_costs INTEGER);
    CREATE TABLE engineer_payments (id INTEGER PRIMARY KEY, user_id INTEGER, amount REAL, payment_date TEXT, payment_type TEXT);
  `);
  const addUser = db.prepare(`INSERT INTO users (id, name, legal_name, company_name, tax_name_type, tax_id, address, city, state, zip, exclude_from_costs)
    VALUES (@id, @name, @legal_name, @company_name, @tax_name_type, @tax_id, @address, @city, @state, @zip, @owner)`);
  const addPayment = db.prepare('INSERT INTO engineer_payments (user_id, amount, payment_date, payment_type) VALUES (?, ?, ?, ?)');
  people.forEach((person, index) => {
    addUser.run({ id: index + 1, company_name: '', legal_name: '', tax_name_type: 'person', tax_id: '123-45-6789', ...GOOD_ADDRESS, owner: 0, ...person, payments: undefined });
    (person.payments || [[5000, '2026-05-01']]).forEach(([amount, date, type]) => addPayment.run(index + 1, amount, date, type || 'payroll'));
  });
  return buildWorksheet(db, year, settings, (stored) => (stored === 'unreadable' ? '' : stored));
}

test('due date moves off a weekend', () => {
  assert.equal(getDueDate(2026), '2027-02-01');
  assert.equal(getDueDate(2027), '2028-01-31');
  assert.equal(getDueDate(2025), '2026-02-02');
});

test('minimum rises to $2,000 for 2026', () => {
  assert.equal(getMinimum(2025), 600);
  assert.equal(getMinimum(2026), 2000);
});

test('a complete person is ready, with box 1a in cents and the tax ID masked', () => {
  const sheet = build([{ name: 'Ann', state: 'al', payments: [[1000.004, '2026-01-01'], [2000.5, '2026-12-31'], [900, '2027-01-02']] }]);
  const [ann] = sheet.forms;
  assert.equal(ann.box_1a, 3000.5);
  assert.equal(ann.state, 'AL');
  assert.deepEqual(ann.missing, []);
  assert.equal(ann.tax_id_masked, '***-**-6789');
  assert.ok(!JSON.stringify(sheet).includes('123-45'));
  assert.equal(sheet.total, 3000.5);
});

test('missing details are listed', () => {
  const { forms } = build([{ name: 'Ann', tax_id: '', address: ' ', city: '', state: 'Alabama', zip: '350' }]);
  assert.deepEqual(forms[0].missing, ['SSN or EIN', 'Street address', 'City', 'State (2 letters)', 'ZIP code']);
});

test('a tax ID that is not nine digits is flagged, one that cannot be read is not called missing', () => {
  const { forms } = build([{ name: 'Ann', tax_id: '123-45' }, { name: 'Bob', tax_id: 'unreadable' }]);
  assert.deepEqual(forms[0].missing, ['SSN or EIN is not 9 digits']);
  assert.deepEqual(forms[1].missing, []);
  assert.equal(forms[1].has_tax_id, true);
});

test('owner, Canadian address and small amounts are left off with a reason', () => {
  const sheet = build([
    { name: 'Owner', owner: 1 }, { name: 'Sam', state: '', zip: 'N9A 1B2', tax_id: '' },
    { name: 'Small', payments: [[1999.99, '2026-02-01']] }, { name: 'Edge', payments: [[2000, '2026-02-01']] },
  ]);
  assert.deepEqual(sheet.forms.map((f) => f.engineer_name), ['Edge']);
  assert.deepEqual(sheet.left_off.map((r) => r.engineer_name), ['Owner', 'Sam', 'Small']);
  assert.ok(sheet.left_off.every((r) => r.reason));
  assert.equal(sheet.total, 2000);
});

test('company filing puts the company first and the person second', () => {
  const [form] = build([{ name: 'Ann', company_name: 'Ann LLC', tax_name_type: 'company' }]).forms;
  assert.equal(form.tax_name, 'Ann LLC');
  assert.equal(form.tax_name_second_line, 'Ann');
});

test('reimbursements are pointed out', () => {
  const [form] = build([{ name: 'Ann', payments: [[5000, '2026-02-01'], [250, '2026-03-01', 'reimbursement']] }]).forms;
  assert.equal(form.reimbursements, 250);
});

test('payer holds only the form fields and says what is missing', () => {
  const { payer } = build([], 2026, { ...SETTINGS, company_ein: '' });
  assert.equal(payer.name, 'UTech');
  assert.deepEqual(payer.missing, ['EIN']);
  assert.ok(!JSON.stringify(payer).includes('secret'));
});

test('the legal name is used on the form', () => {
  const [form] = build([{ name: 'Tabatha', legal_name: 'Mary T' }]).forms;
  assert.equal(form.tax_name, 'Mary T');
  assert.equal(form.engineer_name, 'Tabatha');
});
