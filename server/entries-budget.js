// Budget rule for saving daily hours on a weekly timesheet.
// Engineers can't save hours past what's left on the PO; admins only get a warning.
// Saving fewer hours than before is always allowed, so an over-budget sheet can be trimmed.

const CENT_TOLERANCE = 0.01;
const HOURS_TOLERANCE = 0.001;

function checkEntriesBudget({ budget, billRate, newHours, savedHours, isAdmin }) {
  if (!budget || !(billRate > 0)) return {};

  const thisCost = newHours * billRate;
  if (thisCost <= budget.remaining + CENT_TOLERANCE) return {};

  const maxHours = Math.max(0, Math.floor((budget.remaining / billRate) * 100) / 100);
  const isReduction = newHours <= savedHours + HOURS_TOLERANCE;

  if (isAdmin || isReduction) {
    return {
      warning: `Warning: These hours ($${thisCost.toFixed(2)}) exceed ${describeRemaining(budget.remaining)}. Max hours available: ${maxHours}.`,
    };
  }

  const overage = (thisCost - budget.remaining).toFixed(2);
  return {
    error: `Cannot save: these hours would exceed the project PO budget by $${overage}. Maximum hours you can enter on this timesheet: ${maxHours}. Please reduce your hours or contact admin.`,
    max_hours: maxHours,
    remaining_budget: Math.round(budget.remaining * 100) / 100,
  };
}

function describeRemaining(remaining) {
  if (remaining >= 0) return `the remaining PO budget of $${remaining.toFixed(2)}`;
  return `the PO budget, which other timesheets already exceed by $${Math.abs(remaining).toFixed(2)}`;
}

module.exports = { checkEntriesBudget };
