import React, { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../api';
import { getDefaultFilingYear, getFilingYears, countReady } from '../form-1099';
import { getNameInApp } from '../tax-name';

const MONO = { fontFamily: 'DM Mono, monospace' };
const MUTED = { fontSize: 12, color: '#64748b' };
const PROBLEM = { fontSize: 12, color: '#dc2626', fontWeight: 600 };

function formatCurrency(amount) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount || 0);
}

function formatLongDate(dateStr) {
  return new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}

// Shows the last four digits until Show is pressed. The full number is fetched one person at a time.
function TaxIdCell({ form }) {
  const [fullTaxId, setFullTaxId] = useState('');
  const [error, setError] = useState('');

  if (!form.has_tax_id) return <span style={PROBLEM}>None on file</span>;

  const toggle = async () => {
    setError('');
    if (fullTaxId) return setFullTaxId('');
    try {
      const data = await apiFetch(`/users/${form.user_id}/tax-id`);
      if (!data.tax_id) return setError('Could not read it');
      return setFullTaxId(data.tax_id);
    } catch (e) {
      return setError(e.message);
    }
  };

  return (
    <div style={{ whiteSpace: 'nowrap' }}>
      <span style={MONO}>{fullTaxId || form.tax_id_masked || 'On file'}</span>
      <button className="btn btn-ghost btn-sm no-print" style={{ fontSize: 11, padding: '2px 8px', marginLeft: 6 }} onClick={toggle} aria-label={`${fullTaxId ? 'Hide' : 'Show'} tax ID for ${form.engineer_name}`}>
        {fullTaxId ? 'Hide' : 'Show'}
      </button>
      {error && <div style={PROBLEM}>{error}</div>}
    </div>
  );
}

function PayerDetails({ payer }) {
  return (
    <div style={{ marginBottom: 16, fontSize: 13 }}>
      <div style={{ fontWeight: 600 }}>Payer (the same on every form)</div>
      <div>{[payer.name, payer.address, payer.city_state_zip, payer.phone].filter(Boolean).join(' · ')}</div>
      <div>EIN <span style={MONO}>{payer.ein || '—'}</span></div>
      {payer.missing.length > 0 && <div style={PROBLEM}>Missing in Settings: {payer.missing.join(', ')}</div>}
    </div>
  );
}

function FormsTable({ sheet }) {
  return (
    <div className="table-wrap">
      <table style={{ fontSize: 12 }}>
        <thead>
          <tr>
            <th>Recipient</th><th>SSN or EIN</th><th>Street Address</th><th>City</th><th>State</th><th>ZIP</th>
            <th style={{ textAlign: 'right' }}>Box 1a</th><th>Status</th>
          </tr>
        </thead>
        <tbody>
          {sheet.forms.map((form) => (
            <tr key={form.user_id}>
              <td><strong>{form.tax_name}</strong>{form.tax_name_second_line && <div style={MUTED}>{form.tax_name_second_line}</div>}
                {getNameInApp(form) && <div style={{ ...MUTED, fontSize: 11 }}>In the app: {getNameInApp(form)}</div>}</td>
              <td><TaxIdCell form={form} /></td>
              <td>{form.address || '—'}</td>
              <td>{form.city || '—'}</td>
              <td>{form.state || '—'}</td>
              <td style={MONO}>{form.zip || '—'}</td>
              <td style={{ ...MONO, textAlign: 'right', fontWeight: 600 }}>
                {formatCurrency(form.box_1a)}
                {form.reimbursements > 0 && <div style={PROBLEM}>Includes {formatCurrency(form.reimbursements)} reimbursed</div>}
              </td>
              <td>
                {form.missing.length === 0
                  ? <span style={{ color: '#15803d', fontWeight: 600 }}>Ready</span>
                  : <span style={PROBLEM}>Needs: {form.missing.join(', ')}</span>}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr style={{ background: '#f8fafc', fontWeight: 600 }}>
            <td colSpan={6}>Total ({sheet.forms.length} {sheet.forms.length === 1 ? 'form' : 'forms'})</td>
            <td style={{ ...MONO, textAlign: 'right' }}>{formatCurrency(sheet.total)}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function LeftOffList({ people }) {
  if (people.length === 0) return null;
  return (
    <div style={{ marginTop: 20, fontSize: 13 }}>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>Left off this list</div>
      {people.map((person) => (
        <div key={person.user_id} style={{ marginBottom: 4 }}>
          <strong>{person.engineer_name}</strong> <span style={MONO}>{formatCurrency(person.box_1a)}</span>
          <span style={{ ...MUTED, marginLeft: 8 }}>{person.reason}</span>
        </div>
      ))}
    </div>
  );
}

export default function Form1099Worksheet() {
  const [year, setYear] = useState(getDefaultFilingYear());
  const [sheet, setSheet] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    setSheet(null);
    try {
      setSheet(await apiFetch(`/engineer-payments/1099-worksheet?year=${year}`));
    } catch (e) {
      setError(e.message);
    }
  }, [year]);

  useEffect(() => { load(); }, [load]);

  const readyCount = sheet ? countReady(sheet.forms) : 0;

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <div style={{ fontWeight: 600, fontSize: 15 }}>1099-NEC Worksheet — Tax Year {year}</div>
        <div className="no-print" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select className="form-select" aria-label="Tax year" value={year} onChange={(e) => setYear(Number(e.target.value))} style={{ width: 100 }}>
            {getFilingYears().map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
          <button className="btn btn-secondary btn-sm" onClick={load}>Refresh</button>
          <button className="btn btn-secondary btn-sm" onClick={() => window.print()}>Print</button>
        </div>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {!sheet && !error && <div style={MUTED}>Loading...</div>}
      {sheet && (
        <>
          <div style={{ marginBottom: 16, fontSize: 13 }}>
            <strong>{readyCount} of {sheet.forms.length} ready.</strong> Due to engineers and the IRS by <strong>{formatLongDate(sheet.due_date)}</strong>.
          </div>
          <PayerDetails payer={sheet.payer} />
          <FormsTable key={sheet.year} sheet={sheet} />
          <LeftOffList people={sheet.left_off} />
          <div style={{ ...MUTED, marginTop: 16 }}>
            Box 1a is everything paid from January 1 to December 31, {sheet.year}, by date paid. A 1099-NEC is required at {formatCurrency(sheet.minimum)} or more.
            Fix legal and company names, addresses and tax IDs under Users, then press Refresh.
          </div>
        </>
      )}
    </div>
  );
}
