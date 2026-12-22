const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { addDailyOvertime, buildHourlyInvoiceLines } = require('./invoice-overtime');
const { getInvoiceForEmail, buildInvoicePdf } = require('./invoice-pdf');

const TIMESHEET = {
  engineer_name: 'Pat Engineer', week_ending: '2026-12-13', bill_rate: 92.11, ot_bill_rate: 138.17,
  overtime_type: 'weekly_40', requires_daily_logs: 1, ot_hours: 0,
};
const week = (...hours) => hours.map((h, i) => ({ entry_date: `2026-12-${String(7 + i).padStart(2, '0')}`, hours: h }));
const otByDay = (entries) => entries.map((e) => e.ot_hours);

test('hours over 40 in a week become their own overtime line', () => {
  const { lineItems, entries } = buildHourlyInvoiceLines(TIMESHEET, week(8, 8, 9, 8, 8, 2, 0));
  assert.deepEqual(lineItems.map((l) => [l.engineer, l.hours, l.rate]), [
    ['Pat Engineer', 40, 92.11], ['Pat Engineer (OT)', 3, 138.17],
  ]);
  assert.deepEqual(otByDay(entries), [0, 0, 0, 0, 1, 2, 0]);
});

test('a week of 40 hours or less, or a project without overtime, stays one line', () => {
  assert.equal(buildHourlyInvoiceLines(TIMESHEET, week(8, 8, 8, 8, 8)).lineItems.length, 1);
  const noOvertime = { ...TIMESHEET, overtime_type: 'none' };
  const result = buildHourlyInvoiceLines(noOvertime, week(10, 10, 10, 10, 10));
  assert.equal(result.lineItems.length, 1);
  assert.equal(result.lineItems[0].hours, 50);
  assert.deepEqual(otByDay(result.entries), [0, 0, 0, 0, 0]);
});

test('daily overtime counts the hours over 8 on each day', () => {
  const entries = week(10, 6, 9);
  const split = addDailyOvertime(entries, { overtimeType: 'daily_8', regularHours: 22, otHours: 3 });
  assert.deepEqual(otByDay(split), [2, 0, 1]);
  assert.equal(entries[0].ot_hours, undefined);
});

test('a monthly timesheet uses the overtime hours entered on it', () => {
  const monthly = { ...TIMESHEET, requires_daily_logs: 0, ot_hours: 161, bill_rate: 85, ot_bill_rate: 105 };
  const { lineItems } = buildHourlyInvoiceLines(monthly, [{ entry_date: '2026-11-30', hours: 334 }]);
  assert.deepEqual(lineItems.map((l) => [l.hours, l.amount]), [[173, 14705], [161, 16905]]);
});

function makeInvoiceDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, address TEXT, supplier_number TEXT, payment_terms TEXT,
      ap_email TEXT, email TEXT, currency_symbol TEXT, send_invoice_to_self INTEGER, invoice_layout TEXT);
    CREATE TABLE customer_contacts (id INTEGER PRIMARY KEY, name TEXT, email TEXT);
    CREATE TABLE projects (id INTEGER PRIMARY KEY, customer_id INTEGER, contact_id INTEGER, name TEXT, description TEXT,
      po_number TEXT, location TEXT, include_timesheets INTEGER, show_invoice_period INTEGER, project_type TEXT,
      unit_price REAL, invoice_cc_emails TEXT, overtime_type TEXT, requires_daily_logs INTEGER);
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, engineer_id TEXT);
    CREATE TABLE engineer_projects (user_id INTEGER, project_id INTEGER, bill_rate REAL, ot_bill_rate REAL,
      monthly_bill REAL, monthly_pay REAL);
    CREATE TABLE timesheets (id INTEGER PRIMARY KEY, user_id INTEGER, project_id INTEGER, status TEXT,
      week_ending TEXT, ot_hours REAL, invoice_id INTEGER);
    CREATE TABLE timesheet_entries (id INTEGER PRIMARY KEY, timesheet_id INTEGER, entry_date TEXT, hours REAL,
      start_time TEXT, end_time TEXT, shift TEXT, description TEXT, invoice_id INTEGER);
    CREATE TABLE invoices (id INTEGER PRIMARY KEY, project_id INTEGER, invoice_number TEXT, period_start TEXT,
      period_end TEXT, total_hours REAL, total_amount REAL, created_at TEXT, print_notes TEXT);
    CREATE TABLE invoice_adjustments (id INTEGER PRIMARY KEY, invoice_id INTEGER, description TEXT, hours REAL,
      rate REAL, amount REAL);
    INSERT INTO customers (id, name, payment_terms) VALUES (1, 'Customer', 'Net 30');
    INSERT INTO projects (id, customer_id, name, description, po_number, include_timesheets, show_invoice_period,
      project_type, overtime_type, requires_daily_logs)
      VALUES (1, 1, 'Renewal', 'Process Eng.', '101', 1, 1, 'hourly', 'weekly_40', 1);
    INSERT INTO users VALUES (1, 'Pat Engineer', 'ENG-1');
    INSERT INTO engineer_projects VALUES (1, 1, 92.11, 138.17, 0, 0);
    INSERT INTO timesheets VALUES (1, 1, 1, 'approved', '2026-12-13', 0, NULL);
    INSERT INTO invoices VALUES (9, 1, '5405', '2026-12-01', '2026-12-31', 43, 4098.91, '2026-12-18 12:00:00', NULL);
  `);
  const insert = db.prepare('INSERT INTO timesheet_entries (timesheet_id, entry_date, hours, invoice_id) VALUES (1, ?, ?, 9)');
  week(8, 8, 9, 8, 8, 2, 0).forEach((e) => insert.run(e.entry_date, e.hours));
  return db;
}

test('the emailed PDF shows the overtime line, so its lines add up to the total', () => {
  const db = makeInvoiceDb();
  const { html } = buildInvoicePdf(db, getInvoiceForEmail(db, 9), {});
  const invoicePage = html.split('Daily Time Report')[0];
  assert.match(invoicePage, /Pat Engineer \(OT\)/);
  assert.match(invoicePage, /\$138\.17/);
  assert.match(invoicePage, /\$414\.51/);
  assert.doesNotMatch(invoicePage, /3,960\.73/);
  assert.equal(invoicePage.match(/\$4,098\.91/g).length, 3);
});

test('the emailed timesheet page splits the overtime hours and totals them at the overtime rate', () => {
  const db = makeInvoiceDb();
  const { html } = buildInvoicePdf(db, getInvoiceForEmail(db, 9), {});
  const timesheetPage = html.split('Daily Time Report')[1];
  assert.match(timesheetPage, /OT = \$138\.17\/hr/);
  assert.match(timesheetPage, />40\.00<[\s\S]*>3\.00<[\s\S]*>43\.00</);
  assert.match(timesheetPage, /Total: \$4,098\.91/);
});
