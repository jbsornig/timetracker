const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { getPoCharges, readChargeFilters, splitOvertime, PoChargesError } = require('./po-charges');

function createDatabase() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE projects (id INTEGER PRIMARY KEY, customer_id INTEGER, name TEXT, po_number TEXT, project_type TEXT,
      overtime_type TEXT DEFAULT 'none', requires_daily_logs INTEGER DEFAULT 1, total_cost REAL DEFAULT 0, unit_price REAL DEFAULT 0,
      billing_method TEXT DEFAULT 'percentage', monthly_invoice_amount REAL DEFAULT 0);
    CREATE TABLE engineer_projects (user_id INTEGER, project_id INTEGER, bill_rate REAL DEFAULT 0, ot_bill_rate REAL DEFAULT 0,
      pay_rate REAL DEFAULT 0, ot_pay_rate REAL DEFAULT 0, total_payment REAL DEFAULT 0);
    CREATE TABLE invoices (id INTEGER PRIMARY KEY, invoice_number TEXT, voided_date DATE, total_amount REAL DEFAULT 0,
      project_id INTEGER, period_start DATE, period_end DATE, total_hours REAL DEFAULT 0, notes TEXT);
    CREATE TABLE vendors (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE purchase_orders (id INTEGER PRIMARY KEY, po_number TEXT, vendor_id INTEGER, project_id INTEGER, total_amount REAL, invoice_notes TEXT);
    CREATE TABLE po_payments (id INTEGER PRIMARY KEY, purchase_order_id INTEGER, amount REAL, payment_date DATE, invoice_id INTEGER);
    CREATE TABLE timesheets (id INTEGER PRIMARY KEY, user_id INTEGER, project_id INTEGER, status TEXT, week_ending DATE,
      period_start DATE, period_end DATE, percentage INTEGER DEFAULT 0, amount REAL DEFAULT 0, ot_hours REAL DEFAULT 0,
      units REAL DEFAULT 0, po_line_number INTEGER, bill_unit_price REAL, invoice_id INTEGER);
    CREATE TABLE timesheet_entries (id INTEGER PRIMARY KEY, timesheet_id INTEGER, entry_date DATE, hours REAL, description TEXT, invoice_id INTEGER);
    CREATE TABLE customer_po_lines (project_id INTEGER, line_number INTEGER, description TEXT);
    INSERT INTO customers VALUES (1, 'Acme');
    INSERT INTO users VALUES (10, 'Ann'), (11, 'Bob');
    INSERT INTO invoices (id, invoice_number, voided_date) VALUES (500, 'INV-500', NULL), (501, 'INV-501', '2026-11-01');
  `);
  return db;
}

function addProject(db, id, fields) {
  const p = { project_type: 'hourly', overtime_type: 'none', requires_daily_logs: 1, total_cost: 0, unit_price: 0,
    billing_method: 'percentage', monthly_invoice_amount: 0, ...fields };
  db.prepare(`INSERT INTO projects (id, customer_id, name, po_number, project_type, overtime_type, requires_daily_logs, total_cost, unit_price,
    billing_method, monthly_invoice_amount) VALUES (?, 1, 'P', 'PO-1', ?, ?, ?, ?, ?, ?, ?)`).run(id, p.project_type, p.overtime_type,
    p.requires_daily_logs, p.total_cost, p.unit_price, p.billing_method, p.monthly_invoice_amount);
}

function addTimesheet(db, id, fields) {
  const t = { user_id: 10, project_id: 1, status: 'approved', week_ending: null, period_start: null, period_end: null,
    percentage: 0, amount: 0, ot_hours: 0, units: 0, po_line_number: null, bill_unit_price: null, invoice_id: null, ...fields };
  db.prepare(`INSERT INTO timesheets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, t.user_id, t.project_id, t.status,
    t.week_ending, t.period_start, t.period_end, t.percentage, t.amount, t.ot_hours, t.units, t.po_line_number, t.bill_unit_price, t.invoice_id);
}

function addEntry(db, timesheetId, date, hours, invoiceId = null) {
  db.prepare('INSERT INTO timesheet_entries (timesheet_id, entry_date, hours, description, invoice_id) VALUES (?, ?, ?, ?, ?)')
    .run(timesheetId, date, hours, `work ${date}`, invoiceId);
}

function setupHourly(overtimeType = 'none') {
  const db = createDatabase();
  addProject(db, 1, { overtime_type: overtimeType });
  db.exec('INSERT INTO engineer_projects VALUES (10, 1, 100, 150, 60, 90, 0)');
  addTimesheet(db, 1, { week_ending: '2026-12-06' });
  addEntry(db, 1, '2026-12-01', 10, 500);
  addEntry(db, 1, '2026-12-02', 8);
  return db;
}

describe('readChargeFilters', () => {
  it('reads a PO with no dates as all time', () => {
    assert.deepEqual(readChargeFilters({ project_id: '7' }), { projectId: 7, from: '', to: '', userId: null, includeDrafts: false });
  });

  it('rejects a missing PO, bad dates and a reversed range', () => {
    assert.throws(() => readChargeFilters({}), PoChargesError);
    assert.throws(() => readChargeFilters({ project_id: '1', from: '12/01/2026' }), /2026-12-31/);
    assert.throws(() => readChargeFilters({ project_id: '1', from: '2026-12-31', to: '2026-12-01' }), /after/);
  });
});

describe('splitOvertime', () => {
  it('counts hours past 8 each day for daily_8', () => {
    const rows = splitOvertime([{ entry_date: '2026-12-01', hours: 10 }], { overtimeType: 'daily_8' });
    assert.deepEqual([rows[0].st_hours, rows[0].ot_hours], [8, 2]);
  });

  it('counts hours past 40 in date order for weekly_40', () => {
    const entries = [{ entry_date: '2026-12-02', hours: 15 }, { entry_date: '2026-12-01', hours: 30 }];
    const rows = splitOvertime(entries, { overtimeType: 'weekly_40' });
    assert.deepEqual(rows.map(r => [r.entry_date, r.st_hours, r.ot_hours]), [['2026-12-01', 30, 0], ['2026-12-02', 10, 5]]);
  });

  it('spreads a monthly timesheet\'s OT over its days', () => {
    const rows = splitOvertime([{ hours: 30 }, { hours: 10 }], { isMonthly: true, timesheetOtHours: 8 });
    assert.deepEqual(rows.map(r => r.ot_hours), [6, 2]);
  });
});

describe('getPoCharges — hourly', () => {
  it('lists each day with bill, pay, status and invoice', () => {
    const result = getPoCharges(setupHourly(), readChargeFilters({ project_id: '1' }));
    assert.equal(result.row_kind, 'day');
    assert.deepEqual(result.rows.map(r => [r.date, r.hours, r.bill_amount, r.pay_amount, r.status, r.invoice_number]), [
      ['2026-12-01', 10, 1000, 600, 'invoiced', 'INV-500'],
      ['2026-12-02', 8, 800, 480, 'approved', null],
    ]);
    assert.deepEqual([result.totals.hours, result.totals.bill_amount, result.totals.invoiced_amount], [18, 1800, 1000]);
  });

  it('totals the unrounded amounts so they match the invoice', () => {
    const db = setupHourly();
    db.exec('UPDATE engineer_projects SET bill_rate = 82.335');
    const result = getPoCharges(db, readChargeFilters({ project_id: '1' }));
    assert.deepEqual(result.rows.map(r => r.bill_amount), [823.35, 658.68]);
    assert.equal(result.totals.bill_amount, 1482.03);
  });

  it('prices overtime at the OT rates', () => {
    const result = getPoCharges(setupHourly('daily_8'), readChargeFilters({ project_id: '1' }));
    assert.deepEqual([result.rows[0].ot_hours, result.rows[0].bill_amount, result.rows[0].pay_amount], [2, 1100, 660]);
  });

  it('trims to the date range and leaves out drafts unless asked', () => {
    const db = setupHourly();
    addTimesheet(db, 2, { status: 'draft', week_ending: '2026-12-13' });
    addEntry(db, 2, '2026-12-08', 4);
    assert.deepEqual(getPoCharges(db, readChargeFilters({ project_id: '1', from: '2026-12-02' })).rows.map(r => r.date), ['2026-12-02']);
    const withDrafts = getPoCharges(db, readChargeFilters({ project_id: '1', include_drafts: '1' }));
    assert.deepEqual(withDrafts.rows.map(r => r.status), ['invoiced', 'approved', 'draft']);
  });

  it('never counts a voided invoice or a rejected timesheet', () => {
    const db = setupHourly();
    db.exec('UPDATE timesheet_entries SET invoice_id = 501 WHERE entry_date = \'2026-12-01\'');
    addTimesheet(db, 2, { status: 'rejected', week_ending: '2026-12-13' });
    addEntry(db, 2, '2026-12-08', 4);
    const result = getPoCharges(db, readChargeFilters({ project_id: '1', include_drafts: '1' }));
    assert.deepEqual(result.rows.map(r => [r.date, r.status]), [['2026-12-01', 'approved'], ['2026-12-02', 'approved']]);
  });

  it('adds months billed before TimeTracker as one row each', () => {
    const db = setupHourly();
    db.exec(`INSERT INTO invoices (id, invoice_number, project_id, period_start, period_end, total_hours, total_amount, notes) VALUES
      (600, 'HIST-1006', 1, '2026-01-01', '2026-01-31', 140, 14000, 'Historical import - Ann - PO PO-1'),
      (601, 'HIST-1007', 2, '2026-01-01', '2026-01-31', 99, 9900, 'Historical import - Ann - PO other')`);
    const result = getPoCharges(db, readChargeFilters({ project_id: '1' }));
    assert.deepEqual(result.rows[0], {
      kind: 'historical', date: '2026-01-01', date_end: '2026-01-31', engineer_name: 'Ann',
      description: 'Billed before TimeTracker (no daily detail)', hours: 140, ot_hours: 0, bill_rate: null,
      bill_amount: 14000, pay_amount: null, status: 'invoiced', invoice_number: 'HIST-1006',
    });
    assert.equal(result.totals.bill_amount, 15800);
    assert.equal(getPoCharges(db, readChargeFilters({ project_id: '1', from: '2026-02-01' })).rows.length, 2);
    assert.equal(getPoCharges(db, readChargeFilters({ project_id: '1', user_id: '11' })).rows.length, 0);
  });

  it('filters to one engineer', () => {
    const db = setupHourly();
    addTimesheet(db, 2, { user_id: 11, week_ending: '2026-12-06' });
    addEntry(db, 2, '2026-12-03', 5);
    const result = getPoCharges(db, readChargeFilters({ project_id: '1', user_id: '11' }));
    assert.deepEqual(result.rows.map(r => r.engineer_name), ['Bob']);
  });
});

describe('getPoCharges — by submission', () => {
  it('lists piece-rate submissions per PO line', () => {
    const db = createDatabase();
    addProject(db, 1, { project_type: 'piece_rate', unit_price: 1 });
    db.exec("INSERT INTO customer_po_lines VALUES (1, 2, 'Sealer inspection')");
    addTimesheet(db, 1, { period_start: '2026-12-01', period_end: '2026-12-31', units: 13000, amount: 11700, po_line_number: 2, bill_unit_price: 1, invoice_id: 500 });
    const result = getPoCharges(db, readChargeFilters({ project_id: '1', from: '2026-12-15', to: '2026-12-20' }));
    assert.equal(result.row_kind, 'submission');
    assert.deepEqual(result.rows.map(r => [r.description, r.units, r.bill_amount, r.pay_amount, r.invoice_number]), [
      ['PO line 2 — Sealer inspection', 13000, 13000, 11700, 'INV-500'],
    ]);
    assert.equal(getPoCharges(db, readChargeFilters({ project_id: '1', to: '2026-11-30' })).rows.length, 0);
  });

  it('bills a fixed-price claim as the same share of the PO total', () => {
    const db = createDatabase();
    addProject(db, 1, { project_type: 'fixed_price', total_cost: 20000 });
    db.exec('INSERT INTO engineer_projects (user_id, project_id, total_payment) VALUES (10, 1, 10000)');
    addTimesheet(db, 1, { period_start: '2026-12-01', period_end: '2026-12-31', percentage: 25, amount: 0 });
    const [row] = getPoCharges(db, readChargeFilters({ project_id: '1' })).rows;
    assert.deepEqual([row.description, row.pay_amount, row.bill_amount], ['25% complete', 2500, 5000]);
  });

  it('bills an invoiced claim at what its invoice actually charged, less vendor lines', () => {
    const db = createDatabase();
    addProject(db, 1, { project_type: 'fixed_price', total_cost: 20000 });
    db.exec(`INSERT INTO engineer_projects (user_id, project_id, total_payment) VALUES (10, 1, 10000), (11, 1, 10000);
      UPDATE invoices SET total_amount = 9000 WHERE id = 500;
      INSERT INTO vendors VALUES (1, 'Panel Shop');
      INSERT INTO purchase_orders VALUES (1, 'VPO-1', 1, 1, 4000, NULL);
      INSERT INTO po_payments VALUES (1, 1, 1000, '2026-12-05', 500);`);
    addTimesheet(db, 1, { period_start: '2026-12-01', period_end: '2026-12-31', amount: 3000, invoice_id: 500 });
    addTimesheet(db, 2, { user_id: 11, period_start: '2026-12-01', period_end: '2026-12-31', amount: 1000, invoice_id: 500 });
    const result = getPoCharges(db, readChargeFilters({ project_id: '1' }));
    // vendor: 1000 of 4000 paid = 25% of 20000 = 5000; engineers share the other 4000 by pay, 3:1
    assert.deepEqual(result.rows.map(r => [r.engineer_name, r.bill_amount, r.pay_amount, r.status]), [
      ['Ann', 3000, 3000, 'invoiced'], ['Bob', 1000, 1000, 'invoiced'], ['Panel Shop', 5000, 1000, 'invoiced'],
    ]);
    assert.equal(result.totals.bill_amount, 9000);
  });

  it('prices an uninvoiced monthly installment at the installment amount', () => {
    const db = createDatabase();
    addProject(db, 1, { project_type: 'fixed_price', total_cost: 60000, billing_method: 'monthly_installment', monthly_invoice_amount: 20000 });
    addTimesheet(db, 1, { period_start: '2026-12-01', period_end: '2026-12-31', amount: 18000 });
    assert.equal(getPoCharges(db, readChargeFilters({ project_id: '1' })).rows[0].bill_amount, 20000);
  });

  it('reports a missing PO', () => {
    assert.throws(() => getPoCharges(createDatabase(), readChargeFilters({ project_id: '9' })), /no longer exists/);
  });
});
