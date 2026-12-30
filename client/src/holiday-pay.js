// Holiday pay rates with start dates, for previewing on the Users page. The server's
// holiday-pay.js is what payroll uses; the rule here is the same: a holiday is paid at the
// rate in effect that day.

const DEFAULT_HOLIDAY_HOURS = 8;

// Earliest first; the original rate has no start date
export function sortRates(rates) {
  return [...rates].sort((a, b) => (a.start_date || '').localeCompare(b.start_date || ''));
}

// Leaves out lines still being typed: no rate yet, or a raise with no start date yet
function getFinishedRates(rates) {
  const withRate = sortRates(rates).filter((entry) => Number(entry.rate) > 0);
  return withRate.filter((entry, index) => entry.start_date || index === 0);
}

export function getRateOn(rates, endDate, date) {
  if (endDate && date > endDate) return 0;
  const started = getFinishedRates(rates).filter((entry) => !entry.start_date || entry.start_date <= date);
  return started.length > 0 ? Number(started[started.length - 1].rate) || 0 : 0;
}

export function getUpcomingRates(rates, today) {
  return sortRates(rates || []).filter((entry) => entry.start_date && entry.start_date > today);
}

// [{ year, holidays: [{ ...holiday, hours, pay }], total }] from firstYear on
export function getYearlyHolidayPay(holidays, rates, endDate, firstYear) {
  const priced = holidays
    .filter((holiday) => Number(holiday.date.slice(0, 4)) >= firstYear)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((holiday) => {
      const hours = holiday.hours || DEFAULT_HOLIDAY_HOURS;
      return { ...holiday, hours, pay: hours * getRateOn(rates, endDate, holiday.date) };
    });
  const years = [...new Set(priced.map((holiday) => holiday.date.slice(0, 4)))];
  return years.map((year) => {
    const inYear = priced.filter((holiday) => holiday.date.startsWith(year));
    return { year, holidays: inYear, total: inYear.reduce((sum, holiday) => sum + holiday.pay, 0) };
  });
}
