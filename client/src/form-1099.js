const OLD_MINIMUM = 600;
const MINIMUM_FROM_2026 = 2000;
const FILING_SEASON_LAST_MONTH = 5; // June
const YEARS_SHOWN = 4;

// The least a contractor is paid in a year before a 1099-NEC is required
export function get1099Minimum(year) {
  return Number(year) >= 2026 ? MINIMUM_FROM_2026 : OLD_MINIMUM;
}

// 1099s are filed in January for the year before. December opens on the year just ending.
export function getDefaultFilingYear(today = new Date()) {
  return today.getMonth() <= FILING_SEASON_LAST_MONTH ? today.getFullYear() - 1 : today.getFullYear();
}

export function getFilingYears(today = new Date()) {
  return Array.from({ length: YEARS_SHOWN }, (_, index) => today.getFullYear() - index);
}

export function countReady(forms) {
  return forms.filter((form) => form.missing.length === 0).length;
}
