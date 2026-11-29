const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { getEngineerStatement, listStatementOptions, toEngineerView } = require('./engineer-statement');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, role TEXT DEFAULT 'engineer', active INTEGER DEFAULT 1,
      pay_delay_months INTEGER DEFAULT 0);
    CREATE TABLE projects (id INTEGER PRIMARY KEY, customer_id INTEGER, name TEXT, po_number TEXT, po_amount REAL,
      project_type TEXT, status TEXT DEFAULT 'active', overtime_type TEXT, hours_plan TEXT);
    CREATE TABLE engineer_projects (id INTEGER PRIMARY KEY, user_id INTEGER, project_id INTEGER, pay_rate REAL,
      bill_rate REAL, ot_pay_rate REAL, ot_bill_rate REAL, max_hours REAL);
    CREATE TABLE timesheets (id INTEGER PRIMARY KEY, user_id INTEGER, project_id INTEGER, status TEXT,
      ot_hours REAL DEFAULT 0, paid_date TEXT);
    CREATE TABLE timesheet_entries (id INTEGER PRIMARY KEY, timesheet_id INTEGER, entry_date TEXT, hours REAL, invoice_id INTEGER);
    CREATE TABLE invoices (id INTEGER PRIMARY KEY, project_id INTEGER, invoice_number TEXT, period_start TEXT,
      total_hours REAL, total_amount REAL, voided_date TEXT, notes TEXT);
    INSERT INTO customers VALUES (1, 'Mercedes');
    INSERT INTO users (id, name) VALUES (63, 'Matt Holland'), (64, 'Ana Ruiz');
    INSERT INTO projects (id, customer_id, name, po_number, po_amount, project_type)
      VALUES (1, 1, 'Reliability', 'PO 5005', 50000, 'hourly'), (2, 1, 'Fixed job', 'PO 6006', 1000, 'fixed_price');
    INSERT INTO engineer_projects (user_id, project_id, pay_rate, bill_rate, ot_pay_rate, ot_bill_rate, max_hours)
      VALUES (63, 1, 94.5, 102, 0, 0, 0), (63, 2, 50, 60, 0, 0, 0);
  `);
  return db;
}

function addTimesheet(db, { id, userId = 63, status = 'approved', otHours = 0, paidDate = null, entries }) {
  db.prepare('INSERT INTO timesheets (id, user_id, project_id, status, ot_hours, paid_date) VALUES (?, ?, 1, ?, ?, ?)')
    .run(id, userId, status, otHours, paidDate);
  entries.forEach(([date, hours]) => {
    db.prepare('INSERT INTO timesheet_entries (timesheet_id, entry_date, hours) VALUES (?, ?, ?)').run(id, date, hours);
  });
}

test('groups hours by month at the engineer pay rate and splits a week across months', () => {
  const db = makeDb();
  addTimesheet(db, { id: 1, paidDate: '2026-11-05', entries: [['2026-10-30', 8], ['2026-10-31', 2]] });
  addTimesheet(db, { id: 2, entries: [['2026-10-31', 2], ['2026-11-01', 6]] });
  const { months, totals } = getEngineerStatement(db, 63, 1);
  assert.deepStrictEqual(months.map(m => [m.month, m.st_hours, m.pay, m.paid_status]), [
    ['2026-10', 12, 1134, 'partial'],
    ['2026-11', 6, 567, 'unpaid'],
  ]);
  assert.deepStrictEqual(totals, { st_hours: 18, ot_hours: 0, hours: 18, pay: 1701 });
});

function addPayments(db, rows) {
  db.exec(`CREATE TABLE engineer_payments (id INTEGER PRIMARY KEY, user_id INTEGER, amount REAL, payment_date TEXT,
    period_start TEXT, period_end TEXT, notes TEXT, payment_type TEXT DEFAULT 'payroll')`);
  rows.forEach(r => db.prepare('INSERT INTO engineer_payments (user_id, amount, payment_date, period_start, period_end, notes) VALUES (63, ?, ?, ?, ?, ?)')
    .run(r.amount, r.date, r.start, r.end, r.notes));
}

test('a historical-import payroll payment for the whole month marks it paid when timesheets were not stamped', () => {
  const db = makeDb();
  addPayments(db, [{ amount: 945, date: '2026-04-24', start: '2026-03-01', end: '2026-03-31', notes: 'Historical import - Payroll for 2026-03-01 to 2026-03-31' }]);
  addTimesheet(db, { id: 1, entries: [['2026-03-10', 10]] });
  assert.strictEqual(getEngineerStatement(db, 63, 1).months[0].paid_status, 'paid');
});

test('an engineer paid a month behind: the November payroll pays October, not November', () => {
  const db = makeDb();
  db.prepare('UPDATE users SET pay_delay_months = 1 WHERE id = 63').run();
  addPayments(db, [{ amount: 945, date: '2026-11-24', start: '2026-11-01', end: '2026-11-30', notes: 'Payroll for 2026-11-01 to 2026-11-30' }]);
  addTimesheet(db, { id: 1, entries: [['2026-10-20', 8]] });
  addTimesheet(db, { id: 2, entries: [['2026-11-02', 8]] });
  assert.deepStrictEqual(getEngineerStatement(db, 63, 1).months.map(m => [m.month, m.paid_status]), [
    ['2026-10', 'paid'],
    ['2026-11', 'unpaid'],
  ]);
});

test('an engineer paid in the same month: the March payroll pays March', () => {
  const db = makeDb();
  addPayments(db, [{ amount: 945, date: '2026-04-06', start: '2026-03-01', end: '2026-03-31', notes: 'ACH payroll for 2026-03-01 to 2026-03-31' }]);
  addTimesheet(db, { id: 1, entries: [['2026-03-10', 10]] });
  addTimesheet(db, { id: 2, entries: [['2026-04-10', 10]] });
  assert.deepStrictEqual(getEngineerStatement(db, 63, 1).months.map(m => [m.month, m.paid_status]), [
    ['2026-03', 'paid'],
    ['2026-04', 'unpaid'],
  ]);
});

test('submitted hours that are not approved yet are flagged in their month', () => {
  const db = makeDb();
  addTimesheet(db, { id: 1, entries: [['2026-11-01', 5.75]] });
  addTimesheet(db, { id: 2, status: 'submitted', entries: [['2026-11-03', 2.75]] });
  const [month] = getEngineerStatement(db, 63, 1).months;
  assert.deepStrictEqual([month.hours, month.awaiting_approval_hours, month.paid_status], [8.5, 2.75, 'unpaid']);
});

test('overtime is paid at the OT pay rate, or the straight rate when none is set', () => {
  const db = makeDb();
  db.prepare('UPDATE engineer_projects SET ot_pay_rate = 140 WHERE user_id = 63 AND project_id = 1').run();
  addTimesheet(db, { id: 1, otHours: 5, entries: [['2026-10-26', 25]] });
  const [month] = getEngineerStatement(db, 63, 1).months;
  assert.deepStrictEqual([month.st_hours, month.ot_hours, month.pay], [20, 5, 20 * 94.5 + 5 * 140]);
});

test('drafts and other engineers are left out', () => {
  const db = makeDb();
  addTimesheet(db, { id: 1, status: 'draft', entries: [['2026-10-26', 8]] });
  addTimesheet(db, { id: 2, userId: 64, entries: [['2026-10-26', 8]] });
  assert.deepStrictEqual(getEngineerStatement(db, 63, 1).months, []);
});

test('imported historical invoices show as paid months', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO invoices (project_id, invoice_number, period_start, total_hours, total_amount, notes)
    VALUES (1, 'HIST-1006', '2026-01-01', 140.75, 14356.5, 'Historical import - Matt Holland - PO 1013874757'),
           (1, 'HIST-2000', '2026-01-01', 10, 1020, 'Historical import - Ana Ruiz - PO 5005')`).run();
  const [month] = getEngineerStatement(db, 63, 1).months;
  assert.deepStrictEqual(month, {
    month: '2026-01', st_hours: 140.75, ot_hours: 0, hours: 140.75, pay: 13300.88, paid_status: 'paid', awaiting_approval_hours: 0, historical: true,
  });
});

test('the only engineer on a PO gets the whole remaining balance in hours', () => {
  const db = makeDb();
  db.prepare("INSERT INTO invoices (project_id, invoice_number, period_start, total_hours, total_amount) VALUES (1, '5035', '2026-03-01', 100, 10200)").run();
  addTimesheet(db, { id: 1, entries: [['2026-04-01', 10]] });
  const { remaining } = getEngineerStatement(db, 63, 1);
  // 50,000 - 10,200 invoiced - 1,020 not yet invoiced = 38,780 => 380.2 hrs at $102
  assert.deepStrictEqual(remaining, {
    basis: 'sole', po_available: 38780, allocated_hours: null, used_hours: 10, hours: 380.2, pay: 35928.9, limited_by_po: false,
  });
});

test('an engineer with an allocation gets allocation minus hours used', () => {
  const db = makeDb();
  db.prepare("INSERT INTO engineer_projects (user_id, project_id, pay_rate, bill_rate, max_hours) VALUES (64, 1, 80, 100, 50)").run();
  db.prepare('UPDATE engineer_projects SET max_hours = 120 WHERE user_id = 63 AND project_id = 1').run();
  addTimesheet(db, { id: 1, entries: [['2026-04-01', 20]] });
  const { remaining } = getEngineerStatement(db, 63, 1);
  assert.deepStrictEqual([remaining.basis, remaining.allocated_hours, remaining.used_hours, remaining.hours, remaining.pay],
    ['allocation', 120, 20, 100, 9450]);
});

test('an allocation is capped by what the PO can still pay for', () => {
  const db = makeDb();
  db.prepare('UPDATE projects SET po_amount = 3060 WHERE id = 1').run();
  db.prepare('UPDATE engineer_projects SET max_hours = 500 WHERE user_id = 63 AND project_id = 1').run();
  const { remaining } = getEngineerStatement(db, 63, 1);
  assert.deepStrictEqual([remaining.hours, remaining.limited_by_po], [30, true]);
});

test('a shared PO with no allocation has no remaining figure', () => {
  const db = makeDb();
  db.prepare("INSERT INTO engineer_projects (user_id, project_id, pay_rate, bill_rate, max_hours) VALUES (64, 1, 80, 100, 0)").run();
  const { remaining } = getEngineerStatement(db, 63, 1);
  assert.deepStrictEqual([remaining.basis, remaining.hours, remaining.pay], ['shared', null, null]);
});

test('refuses non-hourly projects and engineers not on the project', () => {
  const db = makeDb();
  assert.strictEqual(getEngineerStatement(db, 63, 2).error, 'not_hourly');
  assert.strictEqual(getEngineerStatement(db, 64, 1).error, 'not_assigned');
});

test('options list each engineer with only their hourly projects', () => {
  const db = makeDb();
  assert.deepStrictEqual(listStatementOptions(db), [
    { id: 63, name: 'Matt Holland', projects: [{ id: 1, name: 'Reliability', po_number: 'PO 5005', customer_name: 'Mercedes', status: 'active' }] },
  ]);
});

test('options can be limited to one engineer', () => {
  const db = makeDb();
  db.prepare("INSERT INTO engineer_projects (user_id, project_id, pay_rate, bill_rate) VALUES (64, 1, 80, 100)").run();
  assert.deepStrictEqual(listStatementOptions(db, 64).map(e => e.name), ['Ana Ruiz']);
});

test('the engineer view leaves out bill rates and PO dollars', () => {
  const db = makeDb();
  addTimesheet(db, { id: 1, entries: [['2026-04-01', 10]] });
  const view = toEngineerView(getEngineerStatement(db, 63, 1));
  const text = JSON.stringify(view);
  assert.ok(!/bill_rate|po_available|po_amount/.test(text), text);
  assert.deepStrictEqual(view.rates, { pay_rate: 94.5, ot_pay_rate: 0, max_hours: 0 });
  assert.deepStrictEqual([view.remaining.basis, view.remaining.hours, view.remaining.pay], ['sole', 480.2, 45378.9]);
  assert.strictEqual(view.months.length, 1);
});
