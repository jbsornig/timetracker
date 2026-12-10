// Late timesheets on the payroll report: approved after the payroll that covered their
// dates had already run. Nothing is paid unless the admin ticks "Add to this payroll".

export function addIncludedLateRows(payrollRows, lateRows, includedIds, paidUserIds = new Set()) {
  const included = lateRows.filter((row) =>
    includedIds.includes(row.late_timesheet_id) && getLateTimesheetStatus(row, paidUserIds) === 'available');
  return [...payrollRows, ...included];
}

export function toggleLateTimesheet(includedIds, timesheetId) {
  return includedIds.includes(timesheetId)
    ? includedIds.filter((id) => id !== timesheetId)
    : [...includedIds, timesheetId];
}

// An engineer already paid for this period has their report row zeroed out, so a late
// timesheet can't ride along; it waits for the next period's payroll.
export function getLateTimesheetStatus(row, paidUserIds) {
  return paidUserIds.has(row.user_id) ? 'engineer-paid' : 'available';
}
