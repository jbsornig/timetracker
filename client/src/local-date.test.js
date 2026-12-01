import { toLocalDateStr, getLocalToday } from './local-date';

describe('toLocalDateStr', () => {
  it('uses the local calendar day, not the UTC one', () => {
    // 9:23 PM on Nov 30 local time is already Dec 1 in UTC for US time zones
    const lateEvening = new Date(2026, 10, 30, 21, 23);
    expect(toLocalDateStr(lateEvening)).toBe('2026-11-30');
  });

  it('pads single-digit months and days', () => {
    expect(toLocalDateStr(new Date(2026, 0, 5, 8, 0))).toBe('2026-01-05');
  });
});

describe('getLocalToday', () => {
  it('returns today in YYYY-MM-DD for the local time zone', () => {
    expect(getLocalToday()).toBe(toLocalDateStr(new Date()));
  });
});
