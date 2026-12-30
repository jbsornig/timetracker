import { getRateOn, getUpcomingRates, getYearlyHolidayPay, sortRates } from './holiday-pay';

const RAISE = [{ rate: 36, start_date: null }, { rate: '38', start_date: '2027-01-01' }];
const HOLIDAYS = [
  { id: 1, name: 'MLK Day', date: '2027-01-18', hours: 8 },
  { id: 2, name: 'Christmas Day', date: '2026-12-25', hours: 8 },
  { id: 3, name: 'Old Holiday', date: '2025-12-25', hours: 8 },
];

test('the rate is the one in effect that day', () => {
  expect(getRateOn(RAISE, null, '2026-12-31')).toBe(36);
  expect(getRateOn(RAISE, null, '2027-01-01')).toBe(38);
  expect(getRateOn([RAISE[1]], null, '2026-12-31')).toBe(0);
  expect(getRateOn(RAISE, '2026-12-31', '2027-01-01')).toBe(0);
});

test('rates typed out of order still work', () => {
  expect(getRateOn([...RAISE].reverse(), null, '2026-12-31')).toBe(36);
  expect(sortRates([...RAISE].reverse())).toEqual(RAISE);
});

test('a half-typed rate counts as zero', () => {
  expect(getRateOn([{ rate: '', start_date: '' }], '', '2026-12-31')).toBe(0);
});

test('a raise still being typed does not change the preview', () => {
  const original = { rate: 36, start_date: null };
  expect(getRateOn([original, { rate: '', start_date: '' }], '', '2026-12-31')).toBe(36);
  expect(getRateOn([original, { rate: '38', start_date: '' }], '', '2026-12-31')).toBe(36);
});

test('upcoming rates are the ones that start after today', () => {
  expect(getUpcomingRates(RAISE, '2026-12-30')).toEqual([RAISE[1]]);
  expect(getUpcomingRates(RAISE, '2027-01-01')).toEqual([]);
  expect(getUpcomingRates(undefined, '2027-01-01')).toEqual([]);
});

test('yearly pay covers this year and later, each holiday at its own rate', () => {
  const years = getYearlyHolidayPay(HOLIDAYS, RAISE, null, 2026);
  expect(years.map(({ year, total }) => [year, total])).toEqual([['2026', 288], ['2027', 304]]);
  expect(years[1].holidays[0]).toMatchObject({ name: 'MLK Day', pay: 304 });
});
