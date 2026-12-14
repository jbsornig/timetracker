// Helpers for the PO History "Charges" section: date ranges, the request and the CSV.

export const RANGE_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'this-month', label: 'This month' },
  { value: 'last-month', label: 'Last month' },
  { value: 'this-year', label: 'This year' },
  { value: 'last-year', label: 'Last year' },
  { value: 'custom', label: 'Custom dates' },
];

const STATUS_LABELS = { invoiced: 'Invoiced', approved: 'Approved', submitted: 'Submitted', draft: 'Draft', not_invoiced: 'Not invoiced' };

function pad(value) {
  return String(value).padStart(2, '0');
}

function getMonthRange(year, monthIndex) {
  const first = new Date(year, monthIndex, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  return {
    from: `${first.getFullYear()}-${pad(first.getMonth() + 1)}-01`,
    to: `${last.getFullYear()}-${pad(last.getMonth() + 1)}-${pad(last.getDate())}`,
  };
}

// today is "YYYY-MM-DD" in the user's own time zone
export function getRangeDates(range, today, custom = {}) {
  const [year, month] = today.split('-').map(Number);
  switch (range) {
    case 'this-month': return getMonthRange(year, month - 1);
    case 'last-month': return getMonthRange(year, month - 2);
    case 'this-year': return { from: `${year}-01-01`, to: `${year}-12-31` };
    case 'last-year': return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
    case 'custom': return { from: custom.from || '', to: custom.to || '' };
    default: return { from: '', to: '' };
  }
}

export function getRangeError({ from, to }) {
  if (from && to && from > to) return 'The From date is after the To date.';
  return '';
}

export function buildChargesQuery({ projectId, engineerId, from, to, includeDrafts }) {
  const params = new URLSearchParams({ project_id: String(projectId) });
  if (engineerId) params.set('user_id', String(engineerId));
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (includeDrafts) params.set('include_drafts', '1');
  return `/reports/po-charges?${params.toString()}`;
}

export function getStatusLabel(status) {
  return STATUS_LABELS[status] || status;
}

export function describeRange({ from, to }) {
  if (!from && !to) return 'All dates';
  if (!from) return `Through ${to}`;
  if (!to) return `From ${from}`;
  return `${from} to ${to}`;
}

function escapeCsv(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function money(value) {
  return value === null || value === undefined ? '' : value.toFixed(2);
}

function buildDayRows(report) {
  const header = ['Date', 'Engineer', 'Hours', 'OT Hours', 'Bill Rate', 'Billed', 'Engineer Pay', 'Status', 'Invoice #', 'Description'];
  const rows = report.rows.map(r => [r.date_end ? `${r.date} to ${r.date_end}` : r.date, r.engineer_name, r.hours, r.ot_hours, money(r.bill_rate), money(r.bill_amount),
    money(r.pay_amount), getStatusLabel(r.status), r.invoice_number || '', r.description]);
  const totals = ['Total', '', report.totals.hours, report.totals.ot_hours, '', money(report.totals.bill_amount),
    money(report.totals.pay_amount), '', '', ''];
  return [header, ...rows, totals];
}

function buildSubmissionRows(report) {
  const pieceRate = report.project.project_type === 'piece_rate';
  const header = ['Period Start', 'Period End', 'Engineer', 'Description',
    ...(pieceRate ? ['Units', 'Unit Price'] : []), 'Billed', 'Engineer Pay', 'Status', 'Invoice #'];
  const rows = report.rows.map(r => [r.date, r.date_end || '', r.engineer_name, r.description,
    ...(pieceRate ? [r.units, money(r.unit_price)] : []), money(r.bill_amount), money(r.pay_amount),
    getStatusLabel(r.status), r.invoice_number || '']);
  const totals = ['Total', '', '', '', ...(pieceRate ? [report.totals.units, ''] : []),
    money(report.totals.bill_amount), money(report.totals.pay_amount), '', ''];
  return [header, ...rows, totals];
}

export function buildChargesCsv(report) {
  const { project } = report;
  const title = [[`${project.customer_name} — ${project.name}`, `PO ${project.po_number || ''}`, describeRange(report.filters)], []];
  const body = report.row_kind === 'day' ? buildDayRows(report) : buildSubmissionRows(report);
  return [...title, ...body].map(row => row.map(escapeCsv).join(',')).join('\r\n');
}

export function getChargesFilename(report) {
  const po = (report.project.po_number || report.project.name).replace(/[^A-Za-z0-9]+/g, '_');
  const { from, to } = report.filters;
  const range = from || to ? `${from || 'start'}_to_${to || 'today'}` : 'all';
  return `PO_${po}_charges_${range}.csv`;
}
