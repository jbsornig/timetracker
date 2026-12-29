import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import Modal from './Modal';

// What one project in the batch invoice generator would bill: each approved timesheet in
// the period, plus the timesheets there that are not approved yet.

const MUTED = '#64748b';
const OT_COLOR = '#ea580c';
const CELL = { padding: '8px 6px', fontSize: 13 };
const NUM = { ...CELL, textAlign: 'right', fontFamily: 'DM Mono, monospace', fontVariantNumeric: 'tabular-nums' };
const HEAD = { padding: '8px 6px', fontSize: 12, textAlign: 'left' };
const HEAD_NUM = { ...HEAD, textAlign: 'right' };
const STATUS_LABELS = { draft: 'Draft', submitted: 'Submitted', rejected: 'Rejected' };
const STATUS_BADGES = { draft: 'badge-draft', submitted: 'badge-submitted', rejected: 'badge-danger' };

const money = (value) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value || 0);
const hours = (value) => (value || 0).toFixed(2);

function shortDate(dateStr) {
  if (!dateStr) return '—';
  return new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function fullDate(dateStr) {
  if (!dateStr) return '—';
  return new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' });
}

function dayRange(line) {
  if (!line.first_date) return '';
  return line.first_date === line.last_date
    ? shortDate(line.first_date)
    : `${shortDate(line.first_date)} – ${shortDate(line.last_date)}`;
}

function HourlyTable({ lines, isFixedMonthly }) {
  const totalHours = lines.reduce((sum, l) => sum + l.hours, 0);
  const totalOt = lines.reduce((sum, l) => sum + l.ot_hours, 0);
  const totalAmount = lines.reduce((sum, l) => sum + (l.amount || 0), 0);
  return (
    <div className="table-wrap">
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ borderBottom: '2px solid var(--border)' }}>
            <th style={HEAD}>Week Ending</th>
            <th style={HEAD}>Engineer</th>
            <th style={HEAD}>Days Billed</th>
            <th style={HEAD_NUM}>Reg Hrs</th>
            {!isFixedMonthly && <th style={HEAD_NUM}>Rate</th>}
            {!isFixedMonthly && <th style={HEAD_NUM}>OT Hrs</th>}
            {!isFixedMonthly && <th style={HEAD_NUM}>OT Rate</th>}
            {!isFixedMonthly && <th style={{ ...HEAD_NUM, fontWeight: 700 }}>Amount</th>}
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.timesheet_id} style={{ borderBottom: '1px solid var(--border)' }}>
              <td style={CELL}>{fullDate(line.week_ending)}</td>
              <td style={CELL}>{line.engineer_name}</td>
              <td style={{ ...CELL, color: MUTED, fontSize: 12 }}>{dayRange(line)}</td>
              <td style={NUM}>{hours(line.regular_hours)}</td>
              {!isFixedMonthly && <td style={NUM}>{money(line.bill_rate)}</td>}
              {!isFixedMonthly && <td style={{ ...NUM, color: line.ot_hours > 0 ? OT_COLOR : MUTED }}>{line.ot_hours > 0 ? hours(line.ot_hours) : '—'}</td>}
              {!isFixedMonthly && <td style={{ ...NUM, color: line.ot_hours > 0 ? OT_COLOR : MUTED }}>{line.ot_hours > 0 ? money(line.ot_bill_rate) : '—'}</td>}
              {!isFixedMonthly && <td style={{ ...NUM, fontWeight: 600 }}>{money(line.amount)}</td>}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr style={{ borderTop: '2px solid var(--border)', fontWeight: 700 }}>
            <td colSpan={3} style={CELL}>Total ({hours(totalHours)} hrs)</td>
            <td style={NUM}>{hours(totalHours - totalOt)}</td>
            {!isFixedMonthly && <td style={NUM}></td>}
            {!isFixedMonthly && <td style={{ ...NUM, color: totalOt > 0 ? OT_COLOR : MUTED }}>{totalOt > 0 ? hours(totalOt) : '—'}</td>}
            {!isFixedMonthly && <td style={NUM}></td>}
            {!isFixedMonthly && <td style={{ ...NUM, color: '#16a34a' }}>{money(totalAmount)}</td>}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function FixedTable({ lines, isPieceRate }) {
  return (
    <div className="table-wrap">
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ borderBottom: '2px solid var(--border)' }}>
            <th style={HEAD}>Engineer</th>
            <th style={HEAD}>Period</th>
            <th style={HEAD_NUM}>{isPieceRate ? 'Units' : '% Complete'}</th>
            <th style={HEAD_NUM}>Engineer Amount</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.timesheet_id} style={{ borderBottom: '1px solid var(--border)' }}>
              <td style={CELL}>{line.engineer_name}</td>
              <td style={CELL}>
                {line.period_start ? `${fullDate(line.period_start)} – ${fullDate(line.period_end)}` : fullDate(line.week_ending)}
              </td>
              <td style={NUM}>{isPieceRate ? (line.units || 0) : `${line.percentage || 0}%`}</td>
              <td style={NUM}>{money(line.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NotReadyList({ timesheets }) {
  if (timesheets.length === 0) {
    return <div style={{ fontSize: 13, color: MUTED, marginTop: 16 }}>Every timesheet in this period is approved.</div>;
  }
  return (
    <div style={{ marginTop: 20 }}>
      <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 4 }}>Not approved yet (not on this invoice)</div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {timesheets.map((ts) => (
            <tr key={ts.timesheet_id} style={{ borderBottom: '1px solid var(--border)' }}>
              <td style={CELL}>Week ending {fullDate(ts.week_ending)}</td>
              <td style={CELL}>{ts.engineer_name}</td>
              <td style={CELL}><span className={`badge ${STATUS_BADGES[ts.status] || ''}`}>{STATUS_LABELS[ts.status] || ts.status}</span></td>
              <td style={NUM}>{hours(ts.hours)} hrs</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ReadyInvoiceDetailModal({ project, periodStart, periodEnd, onClose }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const query = `period_start=${periodStart}&period_end=${periodEnd}`;
    apiFetch(`/invoices/find-ready/${project.id}?${query}`)
      .then(setDetail)
      .catch((e) => setError(e.message));
  }, [project.id, periodStart, periodEnd]);

  const type = project.project_type;
  const isFixed = type === 'fixed_price' || type === 'piece_rate';
  return (
    <Modal title={`Invoice Preview: ${project.project_name}`} onClose={onClose} wide>
      <div style={{ fontSize: 13, color: MUTED, marginBottom: 12 }}>
        {project.po_number && <span>PO {project.po_number.replace(/^PO\s*/i, '')} · </span>}
        {project.customer_name} · {fullDate(periodStart)} – {fullDate(periodEnd)}
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {!detail && !error && <div style={{ color: MUTED }}>Loading...</div>}
      {detail && (
        <>
          {detail.duplicate_days?.length > 0 && (
            <div className="alert alert-warning">
              <strong>Duplicate day, so it may be billed twice:</strong>
              {detail.duplicate_days.map((day) => <div key={day}>{day}</div>)}
            </div>
          )}
          {detail.lines.length === 0 && <div style={{ color: MUTED, fontSize: 13 }}>No timesheets to bill (vendor PO work only).</div>}
          {detail.lines.length > 0 && (isFixed
            ? <FixedTable lines={detail.lines} isPieceRate={type === 'piece_rate'} />
            : <HourlyTable lines={detail.lines} isFixedMonthly={type === 'fixed_monthly'} />)}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12, fontSize: 14 }}>
            <span>Estimated invoice:</span>
            <strong style={{ color: '#16a34a', fontFamily: 'DM Mono, monospace' }}>{money(project.estimated_amount)}</strong>
          </div>
          {type === 'fixed_monthly' && (
            <div style={{ fontSize: 12, color: MUTED, textAlign: 'right' }}>Bills each engineer's fixed monthly amount.</div>
          )}
          <NotReadyList timesheets={detail.not_ready} />
        </>
      )}
    </Modal>
  );
}
