import React from 'react';
import { getYearlyHolidayPay } from '../holiday-pay';

const NEW_RATE = { rate: '', start_date: '' };

function formatShortDate(date) {
  return new Date(date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function RateRow({ entry, index, canRemove, onChange, onRemove }) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
      <input
        className="form-input" type="number" step="0.01" min="0" placeholder="0.00" style={{ flex: 1, minWidth: 0 }}
        aria-label={`Holiday pay rate ${index + 1}`}
        value={entry.rate}
        onChange={(e) => onChange({ ...entry, rate: e.target.value })}
      />
      <input
        className="form-input" type="date" style={{ flex: 1, minWidth: 0 }}
        aria-label={`Start date for rate ${index + 1}`}
        value={entry.start_date || ''}
        onChange={(e) => onChange({ ...entry, start_date: e.target.value })}
      />
      <button
        type="button" className="btn btn-secondary btn-sm" style={{ visibility: canRemove ? 'visible' : 'hidden' }}
        aria-label={`Remove rate ${index + 1}`} onClick={onRemove}
      >
        Remove
      </button>
    </div>
  );
}

function YearPreview({ year, holidays, total }) {
  return (
    <div style={{ background: '#f8fafc', borderRadius: 8, padding: '12px 16px', marginTop: 8 }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: '#64748b', marginBottom: 8 }}>{year} Holidays ({holidays.length})</div>
      {holidays.map((holiday) => (
        <div key={holiday.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', fontSize: 13 }}>
          <span style={{ color: '#1e293b' }}>{holiday.name}</span>
          <span style={{ color: '#64748b' }}>{formatShortDate(holiday.date)} · {holiday.hours}h · ${holiday.pay.toFixed(2)}</span>
        </div>
      ))}
      <div style={{ borderTop: '1px solid #e2e8f0', marginTop: 8, paddingTop: 8, fontSize: 12, color: '#64748b' }}>
        Est. {year} holiday pay: <strong style={{ color: '#1e293b' }}>${total.toFixed(2)}</strong>
      </div>
    </div>
  );
}

// The Holiday Pay part of the engineer form. onChange gets only the fields that changed.
export default function HolidayPayFields({ eligible, wasEligible, rates, endDate, holidays, onChange }) {
  const setRates = (nextRates) => onChange({ holiday_pay_rates: nextRates });
  const toggleEligible = (checked) => onChange({
    holiday_pay_eligible: checked,
    ...(checked && rates.length === 0 && { holiday_pay_rates: [NEW_RATE] }),
  });

  return (
    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, marginTop: 16 }}>
      <div style={{ fontWeight: 600, marginBottom: 12 }}>Holiday Pay Settings</div>
      <div className="form-group">
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
          <input type="checkbox" checked={eligible} onChange={(e) => toggleEligible(e.target.checked)} style={{ width: 18, height: 18 }} />
          <span>Eligible for Holiday Pay</span>
        </label>
        {wasEligible && !eligible && (
          <div style={{ fontSize: 13, color: '#b45309', marginTop: 6 }}>
            Unticking this also removes their holiday pay from past payroll reports. To stop it from a certain date, leave it ticked and enter a last day instead.
          </div>
        )}
      </div>
      {eligible && (
        <>
          <div className="form-group">
            <div style={{ display: 'flex', gap: 8 }}>
              <span className="form-label" style={{ flex: 1 }}>Rate ($/hr)</span>
              <span className="form-label" style={{ flex: 1 }}>Starts</span>
              <span style={{ width: 74 }} />
            </div>
            {rates.map((entry, index) => (
              <RateRow
                key={index} entry={entry} index={index} canRemove={rates.length > 1}
                onChange={(next) => setRates(rates.map((other, i) => (i === index ? next : other)))}
                onRemove={() => setRates(rates.filter((_, i) => i !== index))}
              />
            ))}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRates([...rates, NEW_RATE])}>+ Add a raise</button>
            <div className="form-hint">
              Each holiday is paid at the rate in effect that day. Leave the start date blank on the original rate. For a raise, add a line and keep the old one.
            </div>
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="holiday-pay-end">Last Day for Holiday Pay (optional)</label>
            <input
              id="holiday-pay-end" className="form-input" type="date" value={endDate || ''}
              onChange={(e) => onChange({ holiday_pay_end_date: e.target.value })}
            />
            <div className="form-hint">Holidays after this date aren't paid. Earlier ones stay as they were.</div>
          </div>
          {getYearlyHolidayPay(holidays, rates, endDate, new Date().getFullYear()).map((preview) => (
            <YearPreview key={preview.year} {...preview} />
          ))}
        </>
      )}
    </div>
  );
}
