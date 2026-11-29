import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';

const MONO = { fontFamily: 'DM Mono, monospace' };
const PAID_LABELS = { paid: 'Paid', partial: 'Partly paid', unpaid: 'Not yet paid' };
const PAID_BADGES = { paid: 'badge-approved', partial: 'badge-warning', unpaid: 'badge-draft' };

function formatCurrency(amount) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount || 0);
}

function formatHours(hours) {
  return (hours || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatMonth(month) {
  const [year, mon] = month.split('-').map(Number);
  return new Date(year, mon - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

function getProjectLabel(project) {
  const closed = project.status === 'active' ? '' : ` (${project.status})`;
  return `${project.customer_name} — ${project.name}${closed}`;
}

// How "remaining" was worked out. Shown on screen only: it mentions bill rates and PO dollars.
function describeRemaining(statement) {
  const { remaining, rates, engineer } = statement;
  const poLeft = formatCurrency(remaining.po_available);
  if (remaining.basis === 'allocation') {
    const base = `Allocation of ${formatHours(remaining.allocated_hours)} hrs minus ${formatHours(remaining.used_hours)} hrs used.`;
    return remaining.limited_by_po
      ? `${base} Capped by the PO: only ${poLeft} is left, which buys ${formatHours(remaining.hours)} hrs at the ${formatCurrency(rates.bill_rate)}/hr bill rate.`
      : base;
  }
  if (remaining.basis === 'sole') {
    return `${engineer.name} is the only engineer on this PO, so all of the ${poLeft} left is theirs: ${poLeft} ÷ ${formatCurrency(rates.bill_rate)}/hr bill rate.`;
  }
  if (remaining.basis === 'shared') {
    return `Several engineers share this PO and ${engineer.name} has no allocation. Set Max hours on their assignment in Projects to show what's left.`;
  }
  return 'This project has no PO amount, so there is nothing to count down from.';
}

function SummaryItem({ label, value, sub }) {
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '10px 14px' }}>
      <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-muted)' }}>{label}</div>
      <div style={{ ...MONO, fontSize: 20, fontWeight: 600, marginTop: 2 }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

function StatementBody({ statement }) {
  const { engineer, project, rates, months, totals, remaining } = statement;
  const hasOvertime = totals.ot_hours > 0;
  const hasRemaining = remaining.hours !== null;
  const today = new Date().toLocaleDateString('en-US');

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>{engineer.name}</h2>
        <div style={{ color: 'var(--text-muted)', fontSize: 14, marginTop: 2 }}>
          {project.customer_name} · {project.po_number && !project.name.includes(project.po_number) ? `${project.po_number} · ` : ''}{project.name} · as of {today}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 8 }}>
        <SummaryItem label="Your rate" value={`${formatCurrency(rates.pay_rate)}/hr`}
          sub={rates.ot_pay_rate > 0 ? `Overtime ${formatCurrency(rates.ot_pay_rate)}/hr` : null} />
        <SummaryItem label="Hours to date" value={formatHours(totals.hours)} />
        <SummaryItem label="Pay to date" value={formatCurrency(totals.pay)} />
        <SummaryItem label="Hours remaining" value={hasRemaining ? formatHours(remaining.hours) : '—'} />
        <SummaryItem label="Pay remaining" value={hasRemaining ? formatCurrency(remaining.pay) : '—'}
          sub={hasRemaining ? 'at your straight-time rate' : null} />
      </div>
      <div className="no-print" style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 16 }}>
        {describeRemaining(statement)}
      </div>

      {months.length === 0 ? (
        <div className="empty-state"><h3>No hours yet</h3><p>No submitted or approved time on this project.</p></div>
      ) : (
        <div className="table-wrap">
          <table>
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
              {months.map(m => (
                <tr key={`${m.month}-${m.historical}`}>
                  <td>
                    {formatMonth(m.month)}
                    {m.historical && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}> · before TimeTracker</span>}
                  </td>
                  {hasOvertime && <td style={{ ...MONO, textAlign: 'right' }}>{formatHours(m.st_hours)}</td>}
                  {hasOvertime && <td style={{ ...MONO, textAlign: 'right' }}>{formatHours(m.ot_hours)}</td>}
                  <td style={{ ...MONO, textAlign: 'right' }}>{formatHours(m.hours)}</td>
                  <td style={{ ...MONO, textAlign: 'right' }}>{formatCurrency(m.pay)}</td>
                  <td>
                    <span className={`badge ${PAID_BADGES[m.paid_status]}`}>{PAID_LABELS[m.paid_status]}</span>
                    {m.awaiting_approval_hours > 0 && (
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                        {formatHours(m.awaiting_approval_hours)} hrs awaiting approval
                      </div>
                    )}
                  </td>
                </tr>
              ))}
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
    </>
  );
}

export default function EngineerStatementReport() {
  const [engineers, setEngineers] = useState([]);
  const [engineerId, setEngineerId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [statement, setStatement] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch('/reports/engineer-statement/options')
      .then(setEngineers)
      .catch(e => setError(e.message));
  }, []);

  useEffect(() => {
    if (!engineerId || !projectId) {
      setStatement(null);
      return;
    }
    setLoading(true);
    setError('');
    apiFetch(`/reports/engineer-statement?user_id=${engineerId}&project_id=${projectId}`)
      .then(setStatement)
      .catch(e => { setStatement(null); setError(e.message); })
      .finally(() => setLoading(false));
  }, [engineerId, projectId]);

  const engineer = engineers.find(e => String(e.id) === engineerId);
  const projects = engineer
    ? [...engineer.projects].sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1))
    : [];

  const handleEngineerChange = (value) => {
    setEngineerId(value);
    const next = engineers.find(e => String(e.id) === value);
    const active = next ? next.projects.filter(p => p.status === 'active') : [];
    setProjectId(active.length === 1 ? String(active[0].id) : '');
  };

  return (
    <div className="card">
      <div className="no-print" style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 16 }}>
        <div className="form-group" style={{ margin: 0, minWidth: 200 }}>
          <label className="form-label" htmlFor="statement-engineer">Engineer</label>
          <select id="statement-engineer" className="form-input" value={engineerId} onChange={e => handleEngineerChange(e.target.value)}>
            <option value="">Choose an engineer</option>
            {engineers.map(e => <option key={e.id} value={String(e.id)}>{e.name}</option>)}
          </select>
        </div>
        <div className="form-group" style={{ margin: 0, minWidth: 320, flex: 1 }}>
          <label className="form-label" htmlFor="statement-project">Hourly project</label>
          <select id="statement-project" className="form-input" value={projectId} disabled={!engineer}
            onChange={e => setProjectId(e.target.value)}>
            <option value="">{engineer ? 'Choose a project' : 'Choose an engineer first'}</option>
            {projects.map(p => <option key={p.id} value={String(p.id)}>{getProjectLabel(p)}</option>)}
          </select>
        </div>
        {statement && <button className="btn btn-secondary" type="button" onClick={() => window.print()}>Print</button>}
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {loading && <p style={{ color: 'var(--text-muted)' }}>Loading…</p>}
      {!loading && statement && <StatementBody statement={statement} />}
      {!loading && !statement && !error && (
        <div className="empty-state no-print">
          <h3>Pick an engineer and project</h3>
          <p>Shows their hours and pay by month at their own rate, and the hours and pay they have left.</p>
        </div>
      )}
    </div>
  );
}
