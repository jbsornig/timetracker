import React from 'react';

// One engineer's statement for one hourly project: hours and pay by month at their own
// rate, plus what's left. Shared by the admin report and the engineer's Earnings page.
// audience="admin" adds an on-screen note with bill-rate/PO detail that never prints.

const MONO = { fontFamily: 'DM Mono, monospace' };
const PAID_LABELS = { paid: 'Paid', partial: 'Partly paid', unpaid: 'Not yet paid' };
const PAID_BADGES = { paid: 'badge-approved', partial: 'badge-warning', unpaid: 'badge-draft' };
const PRINT_CLASS = 'printing-statement';
const PRINT_CONTAINER_ID = 'statement-print-container';

export function formatCurrency(amount) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount || 0);
}

function formatHours(hours) {
  return (hours || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatMonth(month) {
  const [year, mon] = month.split('-').map(Number);
  return new Date(year, mon - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

export function getProjectLabel(project) {
  const closed = project.status === 'active' ? '' : ` (${project.status})`;
  return `${project.customer_name} — ${project.name}${closed}`;
}

// Prints only the statement, in a compact one-page layout (see .printing-statement in
// index.css). The statement is copied into its own container at the top of <body> and
// everything else is display:none, so the rest of the page can't add blank pages.
export function printStatement() {
  const source = document.querySelector('.statement-print-root');
  if (!source) return;
  document.getElementById(PRINT_CONTAINER_ID)?.remove();
  const container = document.createElement('div');
  container.id = PRINT_CONTAINER_ID;
  container.appendChild(source.cloneNode(true));
  document.body.appendChild(container);
  document.body.classList.add(PRINT_CLASS);
  // Both only take effect when printing, so cleaning up late (or never) is harmless on screen.
  window.addEventListener('afterprint', () => {
    document.body.classList.remove(PRINT_CLASS);
    container.remove();
  }, { once: true });
  window.print();
}

// Safe for the engineer to read and to print: hours only, no rates or dollars of the customer.
function describeRemainingForEngineer(remaining) {
  if (remaining.basis === 'allocation') {
    const base = `Allocated ${formatHours(remaining.allocated_hours)} hrs, ${formatHours(remaining.used_hours)} hrs used.`;
    return remaining.limited_by_po ? `${base} Limited by what is left on the PO.` : base;
  }
  if (remaining.basis === 'sole') return 'Based on what is left on the PO.';
  if (remaining.basis === 'shared') return 'Remaining hours have not been set for you on this project yet.';
  return 'This project has no set limit.';
}

function describeRemainingForAdmin(statement) {
  const { remaining, rates, engineer } = statement;
  const poLeft = formatCurrency(remaining.po_available);
  if (remaining.basis === 'allocation' && remaining.limited_by_po) {
    return `Capped by the PO: ${poLeft} left buys ${formatHours(remaining.hours)} hrs at the ${formatCurrency(rates.bill_rate)}/hr bill rate.`;
  }
  if (remaining.basis === 'sole') {
    return `${engineer.name} is the only engineer on this PO: ${poLeft} left ÷ ${formatCurrency(rates.bill_rate)}/hr bill rate.`;
  }
  if (remaining.basis === 'shared') return 'Set Max hours on their assignment in Projects to show what is left.';
  return null;
}

function SummaryItem({ label, value, sub }) {
  return (
    <div className="statement-summary-item">
      <div className="statement-summary-label">{label}</div>
      <div className="statement-summary-value" style={MONO}>{value}</div>
      {sub && <div className="statement-summary-sub">{sub}</div>}
    </div>
  );
}

function MonthRow({ month, hasOvertime }) {
  return (
    <tr>
      <td>
        {formatMonth(month.month)}
        {month.historical && <span className="statement-muted"> · before TimeTracker</span>}
      </td>
      {hasOvertime && <td style={{ ...MONO, textAlign: 'right' }}>{formatHours(month.st_hours)}</td>}
      {hasOvertime && <td style={{ ...MONO, textAlign: 'right' }}>{formatHours(month.ot_hours)}</td>}
      <td style={{ ...MONO, textAlign: 'right' }}>{formatHours(month.hours)}</td>
      <td style={{ ...MONO, textAlign: 'right' }}>{formatCurrency(month.pay)}</td>
      <td>
        <span className={`badge ${PAID_BADGES[month.paid_status]}`}>{PAID_LABELS[month.paid_status]}</span>
        {month.awaiting_approval_hours > 0 && (
          <div className="statement-muted">{formatHours(month.awaiting_approval_hours)} hrs awaiting approval</div>
        )}
      </td>
    </tr>
  );
}

export default function EngineerStatement({ statement, audience = 'engineer' }) {
  const { engineer, project, rates, months, totals, remaining } = statement;
  const hasOvertime = totals.ot_hours > 0;
  const hasRemaining = remaining.hours !== null;
  const showPoNumber = project.po_number && !project.name.includes(project.po_number);
  const adminNote = audience === 'admin' ? describeRemainingForAdmin(statement) : null;

  return (
    <div className="statement-print-root">
      <div className="statement-heading">
        <h2>{engineer.name}</h2>
        <div className="statement-muted">
          {project.customer_name} · {showPoNumber ? `${project.po_number} · ` : ''}{project.name} · as of {new Date().toLocaleDateString('en-US')}
        </div>
      </div>

      <div className="statement-summary">
        <SummaryItem label={audience === 'admin' ? 'Pay rate' : 'Your rate'} value={`${formatCurrency(rates.pay_rate)}/hr`}
          sub={rates.ot_pay_rate > 0 ? `OT ${formatCurrency(rates.ot_pay_rate)}/hr` : null} />
        <SummaryItem label="Hours to date" value={formatHours(totals.hours)} />
        <SummaryItem label="Pay to date" value={formatCurrency(totals.pay)} />
        <SummaryItem label="Hours remaining" value={hasRemaining ? formatHours(remaining.hours) : '—'} />
        <SummaryItem label="Pay remaining" value={hasRemaining ? formatCurrency(remaining.pay) : '—'}
          sub={hasRemaining ? 'at straight-time rate' : null} />
      </div>
      <div className="statement-note">
        {describeRemainingForEngineer(remaining)}
        {adminNote && <span className="no-print"> {adminNote}</span>}
      </div>

      {months.length === 0 ? (
        <div className="empty-state"><h3>No hours yet</h3><p>No submitted or approved time on this project.</p></div>
      ) : (
        <div className="table-wrap">
          <table className="statement-table">
            <thead>
              <tr>
                <th>Month</th>
                {hasOvertime && <th style={{ textAlign: 'right' }}>Regular Hrs</th>}
                {hasOvertime && <th style={{ textAlign: 'right' }}>OT Hrs</th>}
                <th style={{ textAlign: 'right' }}>Hours</th>
                <th style={{ textAlign: 'right' }}>Pay</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {months.map(m => <MonthRow key={`${m.month}-${m.historical}`} month={m} hasOvertime={hasOvertime} />)}
            </tbody>
            <tfoot>
              <tr style={{ fontWeight: 700 }}>
                <td>Total</td>
                {hasOvertime && <td style={{ ...MONO, textAlign: 'right' }}>{formatHours(totals.st_hours)}</td>}
                {hasOvertime && <td style={{ ...MONO, textAlign: 'right' }}>{formatHours(totals.ot_hours)}</td>}
                <td style={{ ...MONO, textAlign: 'right' }}>{formatHours(totals.hours)}</td>
                <td style={{ ...MONO, textAlign: 'right' }}>{formatCurrency(totals.pay)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
