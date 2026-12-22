// Rows for the dashboard's Project Budget Overview. What is owed comes from /balances,
// the same figures the Invoices page shows.

const projectBalances = (balances) => balances?.by_project || [];

export function addOutstanding(budgets, balances) {
  const owedByProject = new Map(projectBalances(balances).map(b => [b.id, b.outstanding]));
  return budgets.map(b => ({ ...b, outstanding: owedByProject.get(b.id) || 0 }));
}

// Inactive projects can be hidden, unless the customer still owes money on them
export function splitByVisibility(budgets) {
  const canHide = (b) => b.status !== 'active' && !(b.outstanding > 0);
  return { listed: budgets.filter(b => !canHide(b)), hideable: budgets.filter(canHide) };
}

export function countUnpaidInvoices(balances) {
  return projectBalances(balances).reduce((sum, b) => sum + b.invoice_count, 0);
}
