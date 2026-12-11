import { summarizeLineUnits, getLineUnitsError, buildPoLinesRequest, getWholeMonth } from './po-line-units';

const LINES = [
  { line_number: 1, description: 'Concept and PLC Interface Spec', remaining_units: 1000, pay_per_unit: 0.9 },
  { line_number: 2, description: 'IDPro Sealer Quality Inspection', remaining_units: 13000, pay_per_unit: 0.9 },
  { line_number: 3, description: 'IDPro Show Position Acknowledge', remaining_units: 0, pay_per_unit: 0.9 },
];

describe('summarizeLineUnits', () => {
  it('totals units and pay over the filled-in lines', () => {
    const summary = summarizeLineUnits(LINES, { 1: '1000', 2: '5000.5' });
    expect(summary.filledCount).toBe(2);
    expect(summary.totalUnits).toBe(6000.5);
    expect(summary.totalPay).toBe(5400.45);
    expect(summary.rows[1].pay).toBe(4500.45);
  });

  it('treats blank and missing boxes as zero', () => {
    const summary = summarizeLineUnits(LINES, { 1: '' });
    expect(summary.filledCount).toBe(0);
    expect(summary.totalPay).toBe(0);
  });

  it('flags a line over its remaining units', () => {
    expect(summarizeLineUnits(LINES, { 1: '1001' }).rows[0].over).toBe(true);
    expect(summarizeLineUnits(LINES, { 1: '1000' }).rows[0].over).toBe(false);
  });
});

describe('getLineUnitsError', () => {
  it('asks for at least one line', () => {
    expect(getLineUnitsError(LINES, {})).toBe('Enter units on at least one PO line');
  });

  it('names the line that is over', () => {
    expect(getLineUnitsError(LINES, { 2: '10', 3: '1' })).toBe('Only 0 units are left on PO line 3');
  });

  it('names a line with a negative or non-numeric value', () => {
    expect(getLineUnitsError(LINES, { 1: '-5' })).toBe('Units on PO line 1 must be a positive number');
    expect(getLineUnitsError(LINES, { 2: 'abc' })).toBe('Units on PO line 2 must be a positive number');
  });

  it('is empty when the units fit', () => {
    expect(getLineUnitsError(LINES, { 1: '1000', 2: '13000' })).toBe('');
  });
});

describe('buildPoLinesRequest', () => {
  it('sends only the filled-in lines as numbers', () => {
    expect(buildPoLinesRequest(LINES, { 1: '', 2: '250', 3: '0' })).toEqual([{ po_line_number: 2, units: 250 }]);
  });
});

describe('getWholeMonth', () => {
  it('turns any day into the first and last day of its month', () => {
    expect(getWholeMonth('2026-12-11')).toEqual({ period_start: '2026-12-01', period_end: '2026-12-31' });
    expect(getWholeMonth('2028-02-01')).toEqual({ period_start: '2028-02-01', period_end: '2028-02-29' });
  });
});
