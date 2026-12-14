// PO charges: every individual charge against one PO over a date range (or all time).
// Hourly and fixed-monthly POs list one row per day worked; fixed-price and
// piece-rate POs list one row per submission. Each row carries what the customer is
// billed, what the engineer is paid, its status and the invoice it went out on.
// Hourly amounts use the CURRENT assignment rates, the same way invoices are priced.

const { getFixedPriceRows } = require('./po-charges-fixed-price');

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAILY_OT_THRESHOLD = 8;
const WEEKLY_OT_THRESHOLD = 40;
const HISTORICAL_PREFIX = 'HIST-';
const HISTORICAL_NOTE = /Historical import - (.+?) -/;

class PoChargesError extends Error {}

function roundTo(value, places) {
  const factor = 10 ** places;
  return Math.round(Number((value * factor).toPrecision(15))) / factor;
}

const roundMoney = value => roundTo(value, 2);
const roundHours = value => roundTo(value, 2);

function readChargeFilters(query) {
  const projectId = Number(query.project_id);
  if (!Number.isInteger(projectId) || projectId <= 0) throw new PoChargesError('Pick a PO first.');
  const from = query.from || '';
  const to = query.to || '';
  if ((from && !DATE_PATTERN.test(from)) || (to && !DATE_PATTERN.test(to))) {
    throw new PoChargesError('Dates must look like 2026-12-31.');
  }
  if (from && to && from > to) throw new PoChargesError('The From date is after the To date.');
  const userId = query.user_id ? Number(query.user_id) : null;
  if (userId !== null && (!Number.isInteger(userId) || userId <= 0)) throw new PoChargesError('Unknown engineer.');
  return { projectId, from, to, userId, includeDrafts: query.include_drafts === '1' || query.include_drafts === 'true' };
}

// Splits each entry's hours into straight time and overtime the way invoices do:
// a monthly timesheet's OT hours are spread over its days, daily_8 counts hours past 8
// each day, weekly_40 counts hours past 40 in the timesheet, in date order.
function splitOvertime(entries, { overtimeType, isMonthly, timesheetOtHours }) {
  if (isMonthly) {
    const total = entries.reduce((sum, e) => sum + (e.hours || 0), 0);
    const share = total > 0 ? Math.min(timesheetOtHours || 0, total) / total : 0;
    return entries.map(e => ({ ...e, ot_hours: (e.hours || 0) * share, st_hours: (e.hours || 0) * (1 - share) }));
  }
  if (overtimeType === 'daily_8') {
    return entries.map(e => {
      const hours = e.hours || 0;
      return { ...e, st_hours: Math.min(hours, DAILY_OT_THRESHOLD), ot_hours: Math.max(0, hours - DAILY_OT_THRESHOLD) };
    });
  }
  if (overtimeType === 'weekly_40') {
    const sorted = [...entries].sort((a, b) => a.entry_date.localeCompare(b.entry_date));
    return sorted.reduce(({ rows, used }, e) => {
      const hours = e.hours || 0;
      const st = Math.max(0, Math.min(hours, WEEKLY_OT_THRESHOLD - used));
      return { rows: [...rows, { ...e, st_hours: st, ot_hours: hours - st }], used: used + st };
    }, { rows: [], used: 0 }).rows;
  }
  return entries.map(e => ({ ...e, st_hours: e.hours || 0, ot_hours: 0 }));
}

// An OT rate of 0 means OT is paid/billed at the straight rate, as on invoices.
function priceHours(stHours, otHours, rate, otRate) {
  return stHours * (rate || 0) + otHours * (otRate > 0 ? otRate : (rate || 0));
}

function getChargeStatus(row) {
  if (row.invoice_number) return 'invoiced';
  return row.status;
}

function buildStatusClause(includeDrafts) {
  return includeDrafts ? "ts.status != 'rejected'" : "ts.status IN ('submitted', 'approved')";
}

function getDailyRows(db, project, filters) {
  const params = [project.id];
  const conditions = ['ts.project_id = ?', buildStatusClause(filters.includeDrafts), 'te.hours > 0'];
  if (filters.userId) { conditions.push('ts.user_id = ?'); params.push(filters.userId); }
  const entries = db.prepare(`
    SELECT te.id, te.timesheet_id, te.entry_date, te.hours, te.description,
      ts.user_id, ts.status, COALESCE(ts.ot_hours, 0) AS timesheet_ot_hours, u.name AS engineer_name,
      ep.bill_rate, ep.ot_bill_rate, ep.pay_rate, ep.ot_pay_rate,
      inv.invoice_number
    FROM timesheet_entries te
    JOIN timesheets ts ON ts.id = te.timesheet_id
    JOIN users u ON u.id = ts.user_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    LEFT JOIN invoices inv ON inv.id = te.invoice_id AND inv.voided_date IS NULL
    WHERE ${conditions.join(' AND ')}
    ORDER BY te.entry_date, u.name
  `).all(...params);

  const isMonthly = project.project_type !== 'fixed_price' && project.requires_daily_logs === 0;
  const isFixedMonthly = project.project_type === 'fixed_monthly';
  const byTimesheet = entries.reduce((groups, e) => ({ ...groups, [e.timesheet_id]: [...(groups[e.timesheet_id] || []), e] }), {});

  // OT is worked out over the whole timesheet before the date range trims it
  const split = Object.values(byTimesheet).flatMap(group => splitOvertime(group, {
    overtimeType: project.overtime_type,
    isMonthly,
    timesheetOtHours: group[0].timesheet_ot_hours,
  }));

  return split
    .filter(e => (!filters.from || e.entry_date >= filters.from) && (!filters.to || e.entry_date <= filters.to))
    .sort((a, b) => a.entry_date.localeCompare(b.entry_date) || a.engineer_name.localeCompare(b.engineer_name))
    .map(e => ({
      kind: 'day',
      date: e.entry_date,
      engineer_name: e.engineer_name,
      description: e.description || '',
      hours: e.hours,
      ot_hours: e.ot_hours,
      bill_rate: isFixedMonthly ? null : e.bill_rate || 0,
      bill_amount: isFixedMonthly ? null : priceHours(e.st_hours, e.ot_hours, e.bill_rate, e.ot_bill_rate),
      pay_amount: isFixedMonthly ? null : priceHours(e.st_hours, e.ot_hours, e.pay_rate, e.ot_pay_rate),
      status: getChargeStatus(e),
      invoice_number: e.invoice_number || null,
    }));
}

function getSubmissionRows(db, project, filters) {
  const params = [project.id];
  const conditions = ['ts.project_id = ?', buildStatusClause(filters.includeDrafts)];
  if (filters.userId) { conditions.push('ts.user_id = ?'); params.push(filters.userId); }
  // A submission counts when its period overlaps the range
  if (filters.from) { conditions.push('COALESCE(ts.period_end, ts.week_ending) >= ?'); params.push(filters.from); }
  if (filters.to) { conditions.push('COALESCE(ts.period_start, ts.week_ending) <= ?'); params.push(filters.to); }
  const submissions = db.prepare(`
    SELECT ts.id, ts.status, ts.invoice_id, ts.period_start, ts.period_end, ts.week_ending, ts.percentage, ts.amount,
      ts.units, ts.po_line_number, ts.bill_unit_price, u.name AS engineer_name, ep.total_payment,
      pl.description AS line_description, inv.invoice_number
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    LEFT JOIN customer_po_lines pl ON pl.project_id = ts.project_id AND pl.line_number = ts.po_line_number
    LEFT JOIN invoices inv ON inv.id = ts.invoice_id AND inv.voided_date IS NULL
    WHERE ${conditions.join(' AND ')}
    ORDER BY COALESCE(ts.period_start, ts.week_ending), ts.po_line_number, u.name
  `).all(...params);

  return project.project_type === 'piece_rate'
    ? submissions.map(s => toPieceRateRow(s, project))
    : getFixedPriceRows(db, submissions, project, filters);
}

function toPieceRateRow(s, project) {
  const unitPrice = s.bill_unit_price ?? project.unit_price ?? 0;
  const lineLabel = s.po_line_number ? `PO line ${s.po_line_number}` : '';
  return {
    kind: 'submission',
    date: s.period_start || s.week_ending,
    date_end: s.period_end || null,
    engineer_name: s.engineer_name,
    description: [lineLabel, s.line_description].filter(Boolean).join(' — '),
    po_line_number: s.po_line_number,
    units: s.units || 0,
    unit_price: unitPrice,
    bill_amount: (s.units || 0) * unitPrice,
    pay_amount: s.amount || 0,
    status: getChargeStatus(s),
    invoice_number: s.invoice_number || null,
  };
}

function sumField(rows, field, round) {
  return round(rows.reduce((sum, row) => sum + (row[field] || 0), 0));
}

// Months billed before TimeTracker were imported as HIST- invoices with no daily detail;
// the notes name the engineer ("Historical import - <name> - PO ...")
function getHistoricalRows(db, project, filters) {
  const params = [project.id, `${HISTORICAL_PREFIX}%`];
  const conditions = ['project_id = ?', 'voided_date IS NULL', 'invoice_number LIKE ?'];
  if (filters.from) { conditions.push('period_end >= ?'); params.push(filters.from); }
  if (filters.to) { conditions.push('period_start <= ?'); params.push(filters.to); }
  if (filters.userId) {
    const engineer = db.prepare('SELECT name FROM users WHERE id = ?').get(filters.userId);
    if (!engineer) return [];
    conditions.push('notes LIKE ?');
    params.push(`%Historical import - ${engineer.name} -%`);
  }
  const invoices = db.prepare(`
    SELECT invoice_number, period_start, period_end, total_hours, total_amount, notes
    FROM invoices WHERE ${conditions.join(' AND ')} ORDER BY period_start
  `).all(...params);

  return invoices.map(inv => ({
    kind: 'historical',
    date: inv.period_start,
    date_end: inv.period_end,
    engineer_name: (HISTORICAL_NOTE.exec(inv.notes || '') || [])[1] || '',
    description: 'Billed before TimeTracker (no daily detail)',
    hours: inv.total_hours || 0,
    ot_hours: 0,
    bill_rate: null,
    bill_amount: inv.total_amount || 0,
    pay_amount: null,
    status: 'invoiced',
    invoice_number: inv.invoice_number,
  }));
}

function roundOrNull(value, round) {
  return value === null || value === undefined ? value : round(value);
}

// Rows are rounded for display only; totals come from the unrounded amounts, as on invoices
function roundRow(row) {
  return {
    ...row,
    ...(row.hours !== undefined && { hours: roundHours(row.hours), ot_hours: roundHours(row.ot_hours) }),
    bill_amount: roundOrNull(row.bill_amount, roundMoney),
    pay_amount: roundOrNull(row.pay_amount, roundMoney),
  };
}

function getPoCharges(db, filters) {
  const project = db.prepare(`
    SELECT p.id, p.name, p.po_number, p.project_type, p.overtime_type, p.requires_daily_logs,
      p.total_cost, p.unit_price, p.billing_method, p.monthly_invoice_amount, c.name AS customer_name
    FROM projects p JOIN customers c ON c.id = p.customer_id WHERE p.id = ?
  `).get(filters.projectId);
  if (!project) throw new PoChargesError('That PO no longer exists.');

  const bySubmission = ['fixed_price', 'piece_rate'].includes(project.project_type);
  const rows = bySubmission
    ? getSubmissionRows(db, project, filters)
    : [...getHistoricalRows(db, project, filters), ...getDailyRows(db, project, filters)];
  return {
    project,
    filters: { from: filters.from || null, to: filters.to || null, user_id: filters.userId, include_drafts: filters.includeDrafts },
    row_kind: bySubmission ? 'submission' : 'day',
    rows: rows.map(roundRow),
    totals: {
      count: rows.length,
      hours: sumField(rows, 'hours', roundHours),
      ot_hours: sumField(rows, 'ot_hours', roundHours),
      units: sumField(rows, 'units', roundHours),
      bill_amount: sumField(rows, 'bill_amount', roundMoney),
      pay_amount: sumField(rows, 'pay_amount', roundMoney),
      invoiced_amount: roundMoney(rows.filter(r => r.invoice_number).reduce((s, r) => s + (r.bill_amount || 0), 0)),
    },
  };
}

module.exports = { getPoCharges, readChargeFilters, splitOvertime, PoChargesError };
