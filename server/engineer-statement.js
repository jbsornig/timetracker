// Engineer statement: an engineer's hours on an hourly PO month by month, priced at
// THEIR pay rate (not the customer bill rate), plus how many hours and how much pay
// they have left. Remaining comes from their allocation (assignment max hours), capped
// by what the PO balance can still pay for; the only engineer on a PO gets the whole
// balance; a shared PO with no allocation has no remaining figure.

const { getHoursBudget } = require('./hours-budget');

const COUNTED_STATUSES = ['submitted', 'approved'];
const HISTORICAL_PREFIX = 'HIST-';

function roundTo(value, places) {
  const factor = 10 ** places;
  return Math.round(Number((value * factor).toPrecision(15))) / factor;
}

const roundMoney = value => roundTo(value, 2);
const roundHours = value => roundTo(value, 2);

function getPaidStatus(paidHours, totalHours) {
  if (totalHours <= 0 || paidHours <= 0) return 'unpaid';
  return paidHours >= totalHours - 0.001 ? 'paid' : 'partial';
}

function getAssignment(db, userId, projectId) {
  return db.prepare(`
    SELECT ep.*, u.name AS engineer_name, COALESCE(u.pay_delay_months, 0) AS pay_delay_months
    FROM engineer_projects ep JOIN users u ON u.id = ep.user_id
    WHERE ep.user_id = ? AND ep.project_id = ?
  `).get(userId, projectId);
}

// Hours per month from timesheet entries; a timesheet's OT is spread over its entries.
function getTimesheetMonths(db, userId, projectId) {
  const placeholders = COUNTED_STATUSES.map(() => '?').join(', ');
  const rows = db.prepare(`
    SELECT ts.id AS timesheet_id, COALESCE(ts.ot_hours, 0) AS ot_hours, ts.paid_date, ts.status,
      substr(te.entry_date, 1, 7) AS month, SUM(te.hours) AS hours,
      (SELECT COALESCE(SUM(hours), 0) FROM timesheet_entries WHERE timesheet_id = ts.id) AS timesheet_hours
    FROM timesheets ts JOIN timesheet_entries te ON te.timesheet_id = ts.id
    WHERE ts.user_id = ? AND ts.project_id = ? AND ts.status IN (${placeholders}) AND te.hours > 0
    GROUP BY ts.id, month
  `).all(userId, projectId, ...COUNTED_STATUSES);

  return rows.reduce((months, row) => {
    const otShare = row.timesheet_hours > 0 ? Math.min(row.ot_hours, row.timesheet_hours) / row.timesheet_hours : 0;
    const current = months[row.month] || { st_hours: 0, ot_hours: 0, paid_hours: 0, awaiting_approval_hours: 0 };
    return {
      ...months,
      [row.month]: {
        st_hours: current.st_hours + row.hours * (1 - otShare),
        ot_hours: current.ot_hours + row.hours * otShare,
        paid_hours: current.paid_hours + (row.paid_date ? row.hours : 0),
        awaiting_approval_hours: current.awaiting_approval_hours + (row.status === 'submitted' ? row.hours : 0),
      },
    };
  }, {});
}

// Months billed before TimeTracker, imported as HIST- invoices naming the engineer.
function getHistoricalMonths(db, engineerName, projectId) {
  return db.prepare(`
    SELECT substr(period_start, 1, 7) AS month, COALESCE(SUM(total_hours), 0) AS hours
    FROM invoices
    WHERE project_id = ? AND voided_date IS NULL AND invoice_number LIKE ? AND notes LIKE ?
    GROUP BY month
  `).all(projectId, `${HISTORICAL_PREFIX}%`, `%Historical import - ${engineerName} -%`);
}

function getLastDayOfMonth(month) {
  const [year, mon] = month.split('-').map(Number);
  return `${month}-${String(new Date(year, mon, 0).getDate()).padStart(2, '0')}`;
}

function shiftMonth(month, offset) {
  const [year, mon] = month.split('-').map(Number);
  const shifted = new Date(year, mon - 1 + offset, 1);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, '0')}`;
}

function hasPaymentCovering(db, userId, month, historical) {
  return Boolean(db.prepare(`
    SELECT 1 FROM engineer_payments
    WHERE user_id = ? AND payment_type = 'payroll' AND period_start <= ? AND period_end >= ?
      AND COALESCE(notes, '') ${historical ? '' : 'NOT'} LIKE 'Historical import%'
    LIMIT 1
  `).get(userId, `${month}-01`, getLastDayOfMonth(month)));
}

// Timesheets aren't always stamped paid (early payroll), so a payroll payment also
// vouches for a month. Its period is the PAY month: an engineer paid N months behind
// (users.pay_delay_months) is paid for work month M by the payroll for M + N.
// Historical-import payments were labeled by work month, so they are never shifted.
function isMonthCoveredByPayroll(db, userId, month, payDelayMonths) {
  const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'engineer_payments'").get();
  if (!hasTable) return false;
  return hasPaymentCovering(db, userId, month, true)
    || hasPaymentCovering(db, userId, shiftMonth(month, payDelayMonths), false);
}

function markPayrollCoveredMonths(db, userId, payDelayMonths, months) {
  return months.map(m => (m.paid_status !== 'paid' && isMonthCoveredByPayroll(db, userId, m.month, payDelayMonths)
    ? { ...m, paid_status: 'paid' }
    : m));
}

function buildMonths(timesheetMonths, historicalMonths, rates) {
  const otRate = rates.ot_pay_rate > 0 ? rates.ot_pay_rate : rates.pay_rate;
  const fromTimesheets = Object.entries(timesheetMonths).map(([month, m]) => {
    const hours = m.st_hours + m.ot_hours;
    return {
      month,
      st_hours: roundHours(m.st_hours),
      ot_hours: roundHours(m.ot_hours),
      hours: roundHours(hours),
      pay: roundMoney(m.st_hours * rates.pay_rate + m.ot_hours * otRate),
      paid_status: getPaidStatus(m.paid_hours, hours),
      awaiting_approval_hours: roundHours(m.awaiting_approval_hours),
      historical: false,
    };
  });
  const fromHistory = historicalMonths.map(h => ({
    month: h.month,
    st_hours: roundHours(h.hours),
    ot_hours: 0,
    hours: roundHours(h.hours),
    pay: roundMoney(h.hours * rates.pay_rate),
    paid_status: 'paid',
    awaiting_approval_hours: 0,
    historical: true,
  }));
  return [...fromHistory, ...fromTimesheets].sort((a, b) => a.month.localeCompare(b.month));
}

function sumMonths(months) {
  const totals = months.reduce((sum, m) => ({
    st_hours: sum.st_hours + m.st_hours,
    ot_hours: sum.ot_hours + m.ot_hours,
    hours: sum.hours + m.hours,
    pay: sum.pay + m.pay,
  }), { st_hours: 0, ot_hours: 0, hours: 0, pay: 0 });
  return {
    st_hours: roundHours(totals.st_hours),
    ot_hours: roundHours(totals.ot_hours),
    hours: roundHours(totals.hours),
    pay: roundMoney(totals.pay),
  };
}

function getRemaining(db, projectId, assignment, usedHours) {
  const budget = getHoursBudget(db, projectId);
  const poAvailable = budget.project.po_amount > 0 ? roundMoney(Math.max(0, budget.available)) : null;
  const poHours = poAvailable !== null && assignment.bill_rate > 0 ? poAvailable / assignment.bill_rate : null;
  const assignedCount = budget.engineers.filter(e => e.assigned).length;
  const base = { po_available: poAvailable, allocated_hours: null, used_hours: usedHours, limited_by_po: false };

  if (assignment.max_hours > 0) {
    const allocationLeft = Math.max(0, assignment.max_hours - usedHours);
    const limited = poHours !== null && poHours < allocationLeft;
    const hours = roundHours(limited ? poHours : allocationLeft);
    return { ...base, basis: 'allocation', allocated_hours: assignment.max_hours, hours, pay: roundMoney(hours * assignment.pay_rate), limited_by_po: limited };
  }
  if (assignedCount <= 1 && poHours !== null) {
    const hours = roundHours(poHours);
    return { ...base, basis: 'sole', hours, pay: roundMoney(hours * assignment.pay_rate) };
  }
  const basis = assignedCount > 1 ? 'shared' : 'no_po_amount';
  return { ...base, basis, hours: null, pay: null };
}

function getEngineerStatement(db, userId, projectId) {
  const project = db.prepare(`
    SELECT p.id, p.name, p.po_number, p.po_amount, p.project_type, p.status, c.name AS customer_name
    FROM projects p JOIN customers c ON c.id = p.customer_id WHERE p.id = ?
  `).get(projectId);
  if (!project) return { error: 'project_not_found' };
  if (project.project_type !== 'hourly') return { error: 'not_hourly' };

  const assignment = getAssignment(db, userId, projectId);
  if (!assignment) return { error: 'not_assigned' };

  const rates = {
    pay_rate: assignment.pay_rate || 0,
    ot_pay_rate: assignment.ot_pay_rate || 0,
    bill_rate: assignment.bill_rate || 0,
  };
  const months = markPayrollCoveredMonths(db, userId, assignment.pay_delay_months || 0, buildMonths(
    getTimesheetMonths(db, userId, projectId),
    getHistoricalMonths(db, assignment.engineer_name, projectId),
    rates,
  ));
  const totals = sumMonths(months);

  return {
    engineer: { id: userId, name: assignment.engineer_name },
    project,
    rates: { ...rates, max_hours: assignment.max_hours || 0 },
    months,
    totals,
    remaining: getRemaining(db, projectId, { ...assignment, ...rates }, totals.hours),
  };
}

// What an engineer may see about their own statement: no customer bill rate and no
// PO dollar figures, only hours and their own pay.
function toEngineerView(statement) {
  const { bill_rate: _billRate, ...rates } = statement.rates;
  const { po_amount: _poAmount, ...project } = statement.project;
  const { po_available: _poAvailable, ...remaining } = statement.remaining;
  return { ...statement, rates, project, remaining };
}

function listStatementOptions(db, userId = null) {
  const rows = db.prepare(`
    SELECT u.id AS user_id, u.name AS engineer_name, p.id, p.name, p.po_number, p.status, c.name AS customer_name
    FROM engineer_projects ep
    JOIN users u ON u.id = ep.user_id
    JOIN projects p ON p.id = ep.project_id
    JOIN customers c ON c.id = p.customer_id
    WHERE p.project_type = 'hourly' AND (? IS NULL OR u.id = ?)
    ORDER BY u.name, c.name, p.name
  `).all(userId, userId);
  const byEngineer = rows.reduce((map, row) => {
    const current = map.get(row.user_id) || { id: row.user_id, name: row.engineer_name, projects: [] };
    const project = { id: row.id, name: row.name, po_number: row.po_number, customer_name: row.customer_name, status: row.status };
    return new Map(map).set(row.user_id, { ...current, projects: [...current.projects, project] });
  }, new Map());
  return [...byEngineer.values()];
}

module.exports = { getEngineerStatement, listStatementOptions, toEngineerView };
