import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import { summarizeLineUnits } from '../po-line-units';

// Piece-rate projects with customer PO lines: an engineer reports units against the PO lines
// they are assigned to, one box per line, and is paid each line's rate per unit.

function formatMoney(amount) {
  return `$${(amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// Loads the PO lines the engineer (or the engineer an admin is acting as) reports units on
export function useMyPoLines(projectId, actingUserId, enabled) {
  const [state, setState] = useState({ lines: [], loading: false, error: '' });

  useEffect(() => {
    if (!enabled || !projectId) {
      setState({ lines: [], loading: false, error: '' });
      return undefined;
    }
    let cancelled = false;
    setState({ lines: [], loading: true, error: '' });
    const query = actingUserId ? `?user_id=${encodeURIComponent(actingUserId)}` : '';
    apiFetch(`/projects/${projectId}/my-po-lines${query}`)
      .then(lines => { if (!cancelled) setState({ lines, loading: false, error: '' }); })
      .catch(err => { if (!cancelled) setState({ lines: [], loading: false, error: `Could not load PO lines: ${err.message}` }); });
    return () => { cancelled = true; };
  }, [projectId, actingUserId, enabled]);

  return state;
}

const cellStyle = { padding: '6px 8px', borderBottom: '1px solid #e2e8f0', fontSize: 13 };
const numberCellStyle = { ...cellStyle, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };

function formatUnits(value) {
  return (value || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export default function PoLineUnitsPanel({ lines, lineUnits, onUnitsChange }) {
  const summary = summarizeLineUnits(lines, lineUnits);

  return (
    <div style={{ background: '#f0f9ff', padding: 12, borderRadius: 8, marginBottom: 16 }}>
      <div style={{ fontSize: 13, color: '#0369a1', fontWeight: 600, marginBottom: 4 }}>Piece Rate — Units per PO Line</div>
      <div style={{ fontSize: 12, color: '#64748b', marginBottom: 8 }}>
        Enter units on each line you're billing this month. Leave the others blank.
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', background: '#fff' }}>
          <thead>
            <tr style={{ color: '#475569', textAlign: 'left' }}>
              <th style={cellStyle}>Line</th>
              <th style={{ ...numberCellStyle, textAlign: 'right' }}>Left</th>
              <th style={{ ...numberCellStyle, textAlign: 'right' }}>Units</th>
              <th style={{ ...numberCellStyle, textAlign: 'right' }}>Your Pay</th>
            </tr>
          </thead>
          <tbody>
            {summary.rows.map(({ line, over, invalid, pay, units }) => {
              const lineNumber = line.line_number;
              const inputId = `po-line-units-${lineNumber}`;
              const full = line.remaining_units <= 0;
              return (
                <tr key={lineNumber}>
                  <td style={cellStyle}>
                    <label htmlFor={inputId}>
                      <strong>{lineNumber}</strong> — {line.description || 'No description'}
                    </label>
                    <div style={{ fontSize: 11, color: '#64748b' }}>{formatMoney(line.pay_per_unit)}/unit</div>
                  </td>
                  <td style={numberCellStyle}>{formatUnits(Math.max(0, line.remaining_units))}</td>
                  <td style={numberCellStyle}>
                    <input
                      id={inputId}
                      className="form-input"
                      type="number"
                      min="0"
                      step="any"
                      disabled={full}
                      placeholder={full ? 'Used up' : ''}
                      value={lineUnits[lineNumber] ?? ''}
                      onChange={(e) => onUnitsChange(lineNumber, e.target.value)}
                      aria-invalid={over || invalid}
                      style={{ width: 110, textAlign: 'right', borderColor: over || invalid ? '#dc2626' : undefined }}
                    />
                    {over && <div style={{ fontSize: 11, color: '#dc2626' }}>Only {formatUnits(line.remaining_units)} left</div>}
                  </td>
                  <td style={numberCellStyle}>{units > 0 ? formatMoney(pay) : ''}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr style={{ fontWeight: 600 }}>
              <td style={cellStyle}>Total ({summary.filledCount} {summary.filledCount === 1 ? 'line' : 'lines'})</td>
              <td style={numberCellStyle} />
              <td style={numberCellStyle}>{formatUnits(summary.totalUnits)}</td>
              <td style={{ ...numberCellStyle, color: '#16a34a' }}>{formatMoney(summary.totalPay)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
