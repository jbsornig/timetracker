import { getPaymentsNote, getTimesheetsNote } from './earnings-payments';

describe('getPaymentsNote', () => {
  it('says which date the payments go by', () => {
    expect(getPaymentsNote('date_paid')).toMatch(/date they were paid, which matches your 1099/);
    expect(getPaymentsNote('pay_period')).toMatch(/pay period they cover/);
  });
});

describe('getTimesheetsNote', () => {
  it('explains the gap only when there are payments from before TimeTracker', () => {
    expect(getTimesheetsNote([{ before_timetracker: false }, { before_timetracker: true }])).toMatch(/before March 2026/);
    expect(getTimesheetsNote([{ before_timetracker: false }])).toBe('');
    expect(getTimesheetsNote(undefined)).toBe('');
  });
});
