import { get1099Minimum, getDefaultFilingYear, getFilingYears, countReady } from './form-1099';

test('minimum is $600 before 2026 and $2,000 from 2026', () => {
  expect(get1099Minimum('2025')).toBe(600);
  expect(get1099Minimum('2026')).toBe(2000);
});

test('January opens on last year, December on this year', () => {
  expect(getDefaultFilingYear(new Date(2027, 0, 5))).toBe(2026);
  expect(getDefaultFilingYear(new Date(2026, 11, 30))).toBe(2026);
});

test('lists recent years, newest first', () => {
  expect(getFilingYears(new Date(2027, 0, 5))).toEqual([2027, 2026, 2025, 2024]);
});

test('counts forms with nothing missing', () => {
  expect(countReady([{ missing: [] }, { missing: ['City'] }])).toBe(1);
  expect(countReady([])).toBe(0);
});
