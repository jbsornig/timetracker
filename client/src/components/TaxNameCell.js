import React from 'react';
import { getNameInApp } from '../tax-name';

function describeTaxId(row) {
  if (row.tax_id_masked) return `Tax ID ${row.tax_id_masked}`;
  return row.has_tax_id ? 'Tax ID on file' : 'No Tax ID on file';
}

// A contractor on a 1099 report: the name the 1099 is filed under, the other name on the second
// line, and the last four digits of the Tax ID
export default function TaxNameCell({ row }) {
  const firstName = row.tax_name || row.engineer_name;
  const nameInApp = row.tax_name ? getNameInApp(row) : '';
  return (
    <>
      <strong>{firstName}</strong>
      {row.tax_name_second_line && (
        <div style={{ fontSize: 12, color: '#64748b' }}>{row.tax_name_second_line}</div>
      )}
      {nameInApp && <div style={{ fontSize: 11, color: '#64748b' }}>In the app: {nameInApp}</div>}
      <div style={{ fontSize: 11, color: row.has_tax_id ? '#64748b' : '#dc2626', fontFamily: 'DM Mono, monospace' }}>
        {describeTaxId(row)}
      </div>
    </>
  );
}
