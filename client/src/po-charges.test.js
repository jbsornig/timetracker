import { getRangeDates, getRangeError, buildChargesQuery, buildChargesCsv, getChargesFilename, describeRange } from './po-charges';

const PROJECT = { customer_name: 'Acme', name: 'Line 4', po_number: '1013877091', project_type: 'hourly' };

describe('getRangeDates', () => {
  it('gives no dates for All', () => {
    expect(getRangeDates('all', '2026-12-14')).toEqual({ from: '', to: '' });
  });

  it('works out this and last month, across a year end', () => {
    expect(getRangeDates('this-month', '2026-02-10')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(getRangeDates('last-month', '2026-01-10')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
  });

  it('works out the years and passes custom dates through', () => {
    expect(getRangeDates('last-year', '2026-12-14')).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    expect(getRangeDates('custom', '2026-12-14', { from: '2026-03-01' })).toEqual({ from: '2026-03-01', to: '' });
  });
});

describe('getRangeError', () => {
  it('flags a reversed range only', () => {
    expect(getRangeError({ from: '2026-12-31', to: '2026-12-01' })).toMatch(/after/);
    expect(getRangeError({ from: '2026-12-01', to: '' })).toBe('');
  });
});

describe('buildChargesQuery', () => {
  it('sends only the filters that are set', () => {
    expect(buildChargesQuery({ projectId: 3194 })).toBe('/reports/po-charges?project_id=3194');
    expect(buildChargesQuery({ projectId: 1, engineerId: '78', from: '2026-12-01', to: '2026-12-31', includeDrafts: true }))
      .toBe('/reports/po-charges?project_id=1&user_id=78&from=2026-12-01&to=2026-12-31&include_drafts=1');
  });
});

describe('describeRange', () => {
  it('reads naturally for open-ended ranges', () => {
    expect(describeRange({ from: null, to: null })).toBe('All dates');
    expect(describeRange({ from: '2026-01-01', to: null })).toBe('From 2026-01-01');
  });
});

describe('buildChargesCsv', () => {
  it('writes one line per day with totals, quoting commas', () => {
    const report = {
      project: PROJECT, filters: { from: null, to: null }, row_kind: 'day',
      rows: [{ date: '2026-12-01', engineer_name: 'Ann', hours: 10, ot_hours: 2, bill_rate: 100, bill_amount: 1100,
        pay_amount: 660, status: 'invoiced', invoice_number: 'INV-1', description: 'Wiring, testing' }],
      totals: { hours: 10, ot_hours: 2, bill_amount: 1100, pay_amount: 660 },
    };
    const lines = buildChargesCsv(report).split('\r\n');
    expect(lines[0]).toBe('Acme — Line 4,PO 1013877091,All dates');
    expect(lines[3]).toBe('2026-12-01,Ann,10,2,100.00,1100.00,660.00,Invoiced,INV-1,"Wiring, testing"');
    expect(lines[4]).toBe('Total,,10,2,,1100.00,660.00,,,');
  });

  it('adds units and unit price for piece-rate submissions', () => {
    const report = {
      project: { ...PROJECT, project_type: 'piece_rate' }, filters: { from: '2026-12-01', to: '2026-12-31' }, row_kind: 'submission',
      rows: [{ date: '2026-12-01', date_end: '2026-12-31', engineer_name: 'Ann', description: 'PO line 2', units: 13000,
        unit_price: 1, bill_amount: 13000, pay_amount: 11700, status: 'approved', invoice_number: null }],
      totals: { units: 13000, bill_amount: 13000, pay_amount: 11700 },
    };
    const lines = buildChargesCsv(report).split('\r\n');
    expect(lines[2]).toBe('Period Start,Period End,Engineer,Description,Units,Unit Price,Billed,Engineer Pay,Status,Invoice #');
    expect(lines[3]).toBe('2026-12-01,2026-12-31,Ann,PO line 2,13000,1.00,13000.00,11700.00,Approved,');
  });
});

describe('getChargesFilename', () => {
  it('names the file by PO and range', () => {
    expect(getChargesFilename({ project: PROJECT, filters: { from: null, to: null } })).toBe('PO_1013877091_charges_all.csv');
    expect(getChargesFilename({ project: PROJECT, filters: { from: '2026-12-01', to: null } }))
      .toBe('PO_1013877091_charges_2026-12-01_to_today.csv');
  });
});
