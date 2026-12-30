// An engineer's 1099 is filed under their own name or their company's, whichever matches the
// Tax ID on their W-9.

const HISTORY_FIELD_LABELS = {
  company_name: 'Company Name',
  legal_name: 'Legal Name',
  tax_name_type: '1099 Name',
  start_date: 'Start Date',
  bank_details_viewed: 'Bank Numbers Viewed',
};

const TAX_NAME_TYPE_LABELS = { person: 'Person', company: 'Company' };

// The problem with the company name and 1099 choice, or '' when they can be saved
export function getTaxNameError(form) {
  if (form.tax_name_type === 'company' && !String(form.company_name || '').trim()) {
    return 'Enter a company name to file the 1099 under the company';
  }
  return '';
}

// The two names as the 1099 shows them: the chosen one first, the other underneath
export function describeTaxName(form) {
  const companyName = String(form.company_name || '').trim();
  const personName = String(form.legal_name || '').trim() || String(form.name || '').trim();
  if (form.tax_name_type === 'company' && companyName) return { first: companyName, second: personName };
  return { first: personName, second: companyName };
}

// The everyday name, when neither line of the 1099 shows it
export function getNameInApp(row) {
  return [row.tax_name, row.tax_name_second_line].includes(row.engineer_name) ? '' : row.engineer_name;
}

export function getHistoryFieldLabel(fieldName) {
  return HISTORY_FIELD_LABELS[fieldName] || fieldName;
}

export function getHistoryValueLabel(fieldName, value) {
  if (fieldName === 'bank_details_viewed') return '—'; // a look, not a change
  if (fieldName === 'tax_name_type') return TAX_NAME_TYPE_LABELS[value] || value;
  return value;
}
