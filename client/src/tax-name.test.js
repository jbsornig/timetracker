import { getTaxNameError, describeTaxName, getHistoryFieldLabel, getHistoryValueLabel } from './tax-name';

describe('getTaxNameError', () => {
  it('needs a company name when filing under the company', () => {
    expect(getTaxNameError({ tax_name_type: 'company', company_name: '  ' })).toBe('Enter a company name to file the 1099 under the company');
  });

  it('is fine filing under the person, with or without a company', () => {
    expect(getTaxNameError({ tax_name_type: 'person', company_name: '' })).toBe('');
    expect(getTaxNameError({ tax_name_type: 'company', company_name: 'Blazer Automation LLC' })).toBe('');
  });
});

describe('describeTaxName', () => {
  it('puts the chosen name first', () => {
    const form = { name: 'John Smith', company_name: 'Blazer Automation LLC' };
    expect(describeTaxName({ ...form, tax_name_type: 'company' })).toEqual({ first: 'Blazer Automation LLC', second: 'John Smith' });
    expect(describeTaxName({ ...form, tax_name_type: 'person' })).toEqual({ first: 'John Smith', second: 'Blazer Automation LLC' });
  });

  it('has no second line without a company', () => {
    expect(describeTaxName({ name: 'John Smith', company_name: '', tax_name_type: 'person' })).toEqual({ first: 'John Smith', second: '' });
  });
});

describe('profile history labels', () => {
  it('names the new fields in plain words', () => {
    expect(getHistoryFieldLabel('company_name')).toBe('Company Name');
    expect(getHistoryFieldLabel('tax_name_type')).toBe('1099 Name');
    expect(getHistoryFieldLabel('city')).toBe('city');
    expect(getHistoryValueLabel('tax_name_type', 'company')).toBe('Company');
    expect(getHistoryValueLabel('city', 'Detroit')).toBe('Detroit');
  });

  it('shows a bank number view as a look, not a change', () => {
    expect(getHistoryFieldLabel('bank_details_viewed')).toBe('Bank Numbers Viewed');
    expect(getHistoryValueLabel('bank_details_viewed', '')).toBe('—');
  });
});
