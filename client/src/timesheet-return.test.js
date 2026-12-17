import { canReturnToEngineer, getReturnConfirmMessage, formatReturnedNote } from './timesheet-return';

describe('canReturnToEngineer', () => {
  it('offers the button to admins on approved hourly timesheets', () => {
    expect(canReturnToEngineer({ status: 'approved', project_type: 'hourly' }, true)).toBe(true);
    expect(canReturnToEngineer({ status: 'approved', project_type: 'fixed_monthly' }, true)).toBe(true);
  });

  it('hides it from engineers, other statuses and whole-sheet submissions', () => {
    expect(canReturnToEngineer({ status: 'approved', project_type: 'hourly' }, false)).toBe(false);
    expect(canReturnToEngineer({ status: 'submitted', project_type: 'hourly' }, true)).toBe(false);
    expect(canReturnToEngineer({ status: 'approved', project_type: 'fixed_price' }, true)).toBe(false);
    expect(canReturnToEngineer({ status: 'approved', project_type: 'piece_rate' }, true)).toBe(false);
  });
});

describe('canReturnToEngineer once invoiced or paid', () => {
  const approved = { status: 'approved', project_type: 'hourly' };

  it('hides it when a list row has invoiced days', () => {
    expect(canReturnToEngineer({ ...approved, has_invoiced_days: 1 }, true)).toBe(false);
    expect(canReturnToEngineer({ ...approved, has_invoiced_days: 0 }, true)).toBe(true);
  });

  it('hides it when an opened timesheet has an invoiced day', () => {
    expect(canReturnToEngineer({ ...approved, entries: [{ invoice_id: null }, { invoice_id: 5 }] }, true)).toBe(false);
    expect(canReturnToEngineer({ ...approved, entries: [{ invoice_id: null }] }, true)).toBe(true);
  });

  it('hides it when the sheet is invoiced as a whole or paid', () => {
    expect(canReturnToEngineer({ ...approved, invoice_id: 3 }, true)).toBe(false);
    expect(canReturnToEngineer({ ...approved, paid_date: '2026-12-12' }, true)).toBe(false);
  });
});

describe('getReturnConfirmMessage', () => {
  it('names the engineer and explains the resubmit', () => {
    const message = getReturnConfirmMessage('Marwan Dabbous');
    expect(message).toMatch(/Return this approved timesheet to Marwan Dabbous\?/);
    expect(message).toMatch(/submit it again/);
  });

  it('falls back when the name is missing', () => {
    expect(getReturnConfirmMessage('')).toMatch(/to the engineer\?/);
  });
});

describe('formatReturnedNote', () => {
  it('is empty when the timesheet was never returned', () => {
    expect(formatReturnedNote(null)).toBe('');
  });

  it('reads the stored UTC time as a date', () => {
    expect(formatReturnedNote('2026-12-17 15:30:00', 'America/New_York')).toBe('Returned to the engineer on Dec 17, 2026');
  });
});
