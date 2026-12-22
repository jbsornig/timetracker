// Overtime on invoice documents: the invoice's line items and the daily hours on its
// timesheet pages, split the same way the invoice total was calculated.
const { splitOvertime } = require('./invoice-ready-detail');

const DAILY_REGULAR_HOURS = 8;

// Adds ot_hours to each day. Weekly and monthly overtime falls on the last hours worked.
function addDailyOvertime(entries, { overtimeType, isMonthlyTimesheet, regularHours, otHours }) {
  if (!(otHours > 0)) return entries.map((entry) => ({ ...entry, ot_hours: 0 }));
  const isDailyOvertime = !isMonthlyTimesheet && overtimeType === 'daily_8';
  return entries.map((entry, index) => {
    const hours = entry.hours || 0;
    const workedBefore = entries.slice(0, index).reduce((sum, e) => sum + (e.hours || 0), 0);
    const regularAvailable = isDailyOvertime ? DAILY_REGULAR_HOURS : Math.max(0, regularHours - workedBefore);
    return { ...entry, ot_hours: Math.max(0, hours - regularAvailable) };
  });
}

// One hourly timesheet as invoice line items (regular, then overtime) plus its split hours
function buildHourlyInvoiceLines(timesheet, entries) {
  const billRate = timesheet.bill_rate || 0;
  const otBillRate = timesheet.ot_bill_rate || 0;
  const isMonthlyTimesheet = timesheet.requires_daily_logs === 0;
  const { regularHours, otHours } = splitOvertime({
    entries,
    overtimeType: timesheet.overtime_type,
    isMonthlyTimesheet,
    timesheetOtHours: timesheet.ot_hours,
    otBillRate,
  });
  const regularLine = {
    engineer: timesheet.engineer_name, hours: regularHours, rate: billRate,
    amount: regularHours * billRate, week_ending: timesheet.week_ending,
  };
  const otLine = {
    engineer: `${timesheet.engineer_name} (OT)`, hours: otHours, rate: otBillRate,
    amount: otHours * otBillRate, week_ending: timesheet.week_ending, is_overtime: true,
  };
  return {
    lineItems: otHours > 0 ? [regularLine, otLine] : [regularLine],
    entries: addDailyOvertime(entries, {
      overtimeType: timesheet.overtime_type, isMonthlyTimesheet, regularHours, otHours,
    }),
  };
}

module.exports = { addDailyOvertime, buildHourlyInvoiceLines };
