import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import { getLocalToday } from '../local-date';
import {
  RANGE_OPTIONS, getRangeDates, getRangeError, buildChargesQuery, buildChargesCsv, getChargesFilename, getStatusLabel,
} from '../po-charges';

const MONO = { fontFamily: 'DM Mono, monospace', textAlign: 'right', fontVariantNumeric: 'tabular-nums' };
// Long day descriptions show two lines; the full text is in the tooltip and the CSV
const DESCRIPTION_CLAMP = {
  width: 280, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden',
};
const STATUS_BADGES = { invoiced: 'badge-active', approved: 'badge-approved', submitted: 'badge-submitted', draft: 'badge-draft', not_invoiced: 'badge-warning' };

function formatCurrency(amount) {
  if (amount === null || amount === undefined) return '—';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount);
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  return new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' });
}

function formatNumber(value) {
  return (value || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function downloadCsv(report) {
  const blob = new Blob([buildChargesCsv(report)], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = getChargesFilename(report);
  link.click();
  URL.revokeObjectURL(url);
}

function StatusBadge({ row }) {
  return (
    <span className={`badge ${STATUS_BADGES[row.status] || ''}`}>
      {getStatusLabel(row.status)}{row.invoice_number ? ` · ${row.invoice_number}` : ''}
    </span>
  );
}

function DayTable({ report }) {
  const showOt = report.totals.ot_hours > 0;
  const fixedMonthly = report.project.project_type === 'fixed_monthly';
  return (
    <table>
      <thead>
        <tr>
          <th>Date</th><th>Engineer</th><th style={{ textAlign: 'right' }}>Hours</th>
          {showOt && <th style={{ textAlign: 'right' }}>OT</th>}
          {!fixedMonthly && <><th style={{ textAlign: 'right' }}>Rate</th><th style={{ textAlign: 'right' }}>Billed</th><th style={{ textAlign: 'right' }}>Engineer Pay</th></>}
          <th>Status</th><th>Description</th>
        </tr>
      </thead>
      <tbody>
        {report.rows.map((r, i) => (
          <tr key={`${r.date}-${r.engineer_name}-${i}`}>
            <td style={{ whiteSpace: 'nowrap' }}>{formatDate(r.date)}{r.date_end ? ` — ${formatDate(r.date_end)}` : ''}</td>
            <td>{r.engineer_name}</td>
            <td style={MONO}>{formatNumber(r.hours)}</td>
            {showOt && <td style={{ ...MONO, color: r.ot_hours > 0 ? '#7c3aed' : '#94a3b8' }}>{formatNumber(r.ot_hours)}</td>}
            {!fixedMonthly && <>
              <td style={MONO}>{formatCurrency(r.bill_rate)}</td>
              <td style={MONO}>{formatCurrency(r.bill_amount)}</td>
              <td style={{ ...MONO, color: '#64748b' }}>{formatCurrency(r.pay_amount)}</td>
            </>}
            <td style={{ whiteSpace: 'nowrap' }}><StatusBadge row={r} /></td>
            <td style={{ fontSize: 12, color: '#475569' }}>
              <div title={r.description} style={DESCRIPTION_CLAMP}>{r.description}</div>
            </td>
          </tr>
        ))}
        <tr style={{ fontWeight: 700, borderTop: '2px solid var(--border)' }}>
          <td colSpan={2}>Total ({report.totals.count} {report.totals.count === 1 ? 'entry' : 'entries'})</td>
          <td style={MONO}>{formatNumber(report.totals.hours)}</td>
          {showOt && <td style={MONO}>{formatNumber(report.totals.ot_hours)}</td>}
          {!fixedMonthly && <><td></td><td style={MONO}>{formatCurrency(report.totals.bill_amount)}</td><td style={{ ...MONO, color: '#64748b' }}>{formatCurrency(report.totals.pay_amount)}</td></>}
          <td colSpan={2}></td>
        </tr>
      </tbody>
    </table>
  );
}

function SubmissionTable({ report }) {
  const pieceRate = report.project.project_type === 'piece_rate';
  const payLabel = report.rows.some(r => r.kind === 'vendor') ? 'Pay / Vendor Cost' : 'Engineer Pay';
  return (
    <table>
      <thead>
        <tr>
          <th>Period</th><th>Engineer</th><th>Description</th>
          {pieceRate && <><th style={{ textAlign: 'right' }}>Units</th><th style={{ textAlign: 'right' }}>Unit Price</th></>}
          <th style={{ textAlign: 'right' }}>Billed</th><th style={{ textAlign: 'right' }}>{payLabel}</th><th>Status</th>
        </tr>
      </thead>
      <tbody>
        {report.rows.map((r, i) => (
          <tr key={`${r.date}-${r.description}-${i}`}>
            <td style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{formatDate(r.date)}{r.date_end ? ` — ${formatDate(r.date_end)}` : ''}</td>
            <td>{r.engineer_name}</td>
            <td>{r.description}</td>
            {pieceRate && <><td style={MONO}>{formatNumber(r.units)}</td><td style={MONO}>{formatCurrency(r.unit_price)}</td></>}
            <td style={MONO}>{formatCurrency(r.bill_amount)}</td>
            <td style={{ ...MONO, color: '#64748b' }}>{formatCurrency(r.pay_amount)}</td>
            <td style={{ whiteSpace: 'nowrap' }}><StatusBadge row={r} /></td>
          </tr>
        ))}
        <tr style={{ fontWeight: 700, borderTop: '2px solid var(--border)' }}>
          <td colSpan={3}>Total ({report.totals.count} {report.totals.count === 1 ? 'entry' : 'entries'})</td>
          {pieceRate && <><td style={MONO}>{formatNumber(report.totals.units)}</td><td></td></>}
          <td style={MONO}>{formatCurrency(report.totals.bill_amount)}</td>
          <td style={{ ...MONO, color: '#64748b' }}>{formatCurrency(report.totals.pay_amount)}</td>
          <td></td>
        </tr>
      </tbody>
    </table>
  );
}

// Every individual charge against the PO picked in PO History, for a date range or all time
export default function PoChargesSection({ projectId, engineerId }) {
  const [range, setRange] = useState('all');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [includeDrafts, setIncludeDrafts] = useState(false);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const { from, to } = getRangeDates(range, getLocalToday(), custom);
  const rangeError = getRangeError({ from, to });

  useEffect(() => {
    if (!projectId || rangeError) {
      setReport(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    apiFetch(buildChargesQuery({ projectId, engineerId, from, to, includeDrafts }))
      .then(data => { if (!cancelled) setReport(data); })
      .catch(e => { if (!cancelled) { setReport(null); setError(e.message); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [projectId, engineerId, from, to, includeDrafts, rangeError]);

  const uninvoiced = report ? report.totals.bill_amount - report.totals.invoiced_amount : 0;

  return (
    <div style={{ marginBottom: 24 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
        <h4 style={{ margin: 0, fontSize: 14 }}>Charges{report ? ` (${report.totals.count})` : ''}</h4>
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div>
            <label className="form-label" htmlFor="po-charges-range">Dates</label>
            <select id="po-charges-range" className="form-select" value={range} onChange={e => setRange(e.target.value)}>
              {RANGE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          {range === 'custom' && (
            <>
              <div>
                <label className="form-label" htmlFor="po-charges-from">From</label>
                <input id="po-charges-from" type="date" className="form-input" value={custom.from} onChange={e => setCustom({ ...custom, from: e.target.value })} />
              </div>
              <div>
                <label className="form-label" htmlFor="po-charges-to">To</label>
                <input id="po-charges-to" type="date" className="form-input" value={custom.to} onChange={e => setCustom({ ...custom, to: e.target.value })} />
              </div>
            </>
          )}
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, paddingBottom: 8 }}>
            <input type="checkbox" checked={includeDrafts} onChange={e => setIncludeDrafts(e.target.checked)} />
            Include drafts
          </label>
          <button type="button" className="btn btn-secondary" disabled={!report || report.rows.length === 0} onClick={() => downloadCsv(report)}>
            Export CSV
          </button>
        </div>
      </div>

      {rangeError && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{rangeError}</div>}
      {error && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{error}</div>}
      {loading && !report && <div style={{ padding: 20, color: '#94a3b8', textAlign: 'center' }}>Loading charges...</div>}

      {report && report.rows.length === 0 && (
        <div style={{ padding: 20, color: '#94a3b8', textAlign: 'center' }}>No charges for these dates.</div>
      )}

      {report && report.rows.length > 0 && (
        <>
          {report.totals.bill_amount > 0 && (
            <div style={{ display: 'flex', gap: 20, fontSize: 13, color: '#475569', marginBottom: 8, flexWrap: 'wrap' }}>
              <span>Billed: <strong>{formatCurrency(report.totals.bill_amount)}</strong></span>
              <span>Already invoiced: <strong>{formatCurrency(report.totals.invoiced_amount)}</strong></span>
              <span>Not invoiced yet: <strong style={{ color: uninvoiced > 0.005 ? '#d97706' : undefined }}>{formatCurrency(uninvoiced)}</strong></span>
            </div>
          )}
          <div className="table-wrap" style={{ maxHeight: 520, overflowY: 'auto', opacity: loading ? 0.6 : 1 }}>
            {report.row_kind === 'day' ? <DayTable report={report} /> : <SubmissionTable report={report} />}
          </div>
          {report.row_kind === 'day' && (
            <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 6 }}>
              Daily amounts use the engineer's current rates on this PO; the invoices below show what was actually billed.
            </div>
          )}
        </>
      )}
    </div>
  );
}
