// Wording for the payments an engineer sees on My Earnings and the printed report

export function getPaymentsNote(basis) {
  return basis === 'date_paid'
    ? 'Payments are listed by the date they were paid, which matches your 1099.'
    : 'Payments are listed by the pay period they cover, not the date they were paid.';
}

export function hasPaymentsBeforeTimeTracker(payments) {
  return (payments || []).some((payment) => payment.before_timetracker);
}

// Why the timesheet total is lower than the amount paid, or '' when it needs no explanation
export function getTimesheetsNote(payments) {
  return hasPaymentsBeforeTimeTracker(payments)
    ? "Work before March 2026 isn't in this total. It was done before TimeTracker, so it has no timesheets."
    : '';
}
