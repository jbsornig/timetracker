// "Return to Engineer" for approved timesheets. The server decides whether it's allowed
// (not invoiced, not paid); this only decides where the button shows and what it says.

const RETURNABLE_TYPES = ['hourly', 'fixed_monthly'];

// Hidden once invoiced or paid, since the server would refuse it anyway
export function canReturnToEngineer(timesheet, isAdmin) {
  return Boolean(isAdmin)
    && timesheet.status === 'approved'
    && RETURNABLE_TYPES.includes(timesheet.project_type)
    && !timesheet.paid_date
    && !isInvoiced(timesheet);
}

// List rows carry has_invoiced_days; an opened timesheet carries its entries
function isInvoiced(timesheet) {
  if (timesheet.invoice_id || timesheet.has_invoiced_days) return true;
  return (timesheet.entries || []).some((entry) => entry.invoice_id);
}

export function getReturnConfirmMessage(engineerName) {
  const name = engineerName || 'the engineer';
  return `Return this approved timesheet to ${name}?\n\n`
    + 'It goes back to draft so they can change it. They will need to submit it again, and you will approve it again.';
}

// returned_at is stored by SQLite as UTC "YYYY-MM-DD HH:MM:SS"
export function formatReturnedNote(returnedAt, timeZone) {
  if (!returnedAt) return '';
  const date = new Date(`${String(returnedAt).replace(' ', 'T')}Z`);
  const label = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone });
  return `Returned to the engineer on ${label}`;
}
