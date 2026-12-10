import React from 'react';
import { getLateTimesheetStatus } from '../late-timesheets';

// Timesheets approved after the payroll for their dates had already been paid. Some were
// genuinely missed; others were paid but never marked paid. The admin decides each one.

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function formatDates(start, end) {
  const format = (dateStr) => new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return start === end ? format(start) : `${format(start)} – ${format(end)}`;
}

export default function LateTimesheetsPanel({ lateRows, includedIds, paidUserIds, onToggle, onMarkAlreadyPaid, busyId }) {
  if (lateRows.length === 0) return null;
  return (
    <div className="card no-print" style={{ borderLeft: '4px solid #f59e0b', marginBottom: 16 }}>
      <div className="card-title" style={{ marginBottom: 4 }}>Late timesheets: check before paying</div>
      <p className="form-hint" style={{ marginTop: 0, marginBottom: 12 }}>
        These were approved after the payroll for their dates had already been paid, so no report picks them up.
        If one was missed, add it to this payroll. If it was paid back then, mark it already paid so it stops showing here.
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Add</th>
              <th>Engineer</th>
              <th>Timesheet</th>
              <th>PO</th>
              <th>Work dated</th>
              <th style={{ textAlign: 'right' }}>Hours</th>
              <th style={{ textAlign: 'right' }}>Pay</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lateRows.map((row) => {
              const status = getLateTimesheetStatus(row, paidUserIds);
              const checkboxId = `late-ts-${row.late_timesheet_id}`;
              return (
                <tr key={row.late_timesheet_id}>
                  <td>
                    <input
                      id={checkboxId}
                      type="checkbox"
                      checked={status === 'available' && includedIds.includes(row.late_timesheet_id)}
                      disabled={status !== 'available'}
                      onChange={() => onToggle(row.late_timesheet_id)}
                      title={status === 'available' ? 'Add to this payroll' : 'Already paid for this period: add it in next period\'s payroll'}
                      style={{ width: 16, height: 16 }}
                    />
                  </td>
                  <td><label htmlFor={checkboxId} style={{ cursor: 'pointer' }}><strong>{row.engineer_name}</strong></label></td>
                  <td style={{ fontFamily: 'DM Mono, monospace', fontSize: 13 }}>#{row.late_timesheet_id}</td>
                  <td style={{ fontSize: 13 }}>{row.po_number}</td>
                  <td style={{ fontSize: 13 }}>{formatDates(row.carry_start, row.carry_end)}</td>
                  <td style={{ textAlign: 'right', fontFamily: 'DM Mono, monospace' }}>{(row.total_hours || 0).toFixed(2)}</td>
                  <td style={{ textAlign: 'right', fontFamily: 'DM Mono, monospace' }}>{currency.format(row.total_pay || 0)}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {status === 'engineer-paid' && (
                      <span style={{ fontSize: 11, color: '#64748b', marginRight: 8 }}>Paid for this period, add next time</span>
                    )}
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => onMarkAlreadyPaid(row)}
                      disabled={busyId === row.late_timesheet_id}
                    >
                      {busyId === row.late_timesheet_id ? 'Saving…' : 'Already paid'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
