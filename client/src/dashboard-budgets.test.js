import { addOutstanding, splitByVisibility, countUnpaidInvoices } from './dashboard-budgets';

const budgets = [
  { id: 1, status: 'active' },
  { id: 2, status: 'inactive' },
  { id: 3, status: 'inactive' },
];
const balances = {
  total_outstanding: 750,
  by_project: [{ id: 1, outstanding: 500, invoice_count: 2 }, { id: 3, outstanding: 250, invoice_count: 1 }],
};

test('addOutstanding puts what is owed on each project, 0 when nothing is', () => {
  expect(addOutstanding(budgets, balances).map(b => b.outstanding)).toEqual([500, 0, 250]);
  expect(budgets[0].outstanding).toBeUndefined();
});

test('addOutstanding copes with no balances', () => {
  expect(addOutstanding(budgets, null).map(b => b.outstanding)).toEqual([0, 0, 0]);
});

test('an inactive project that is still owed money is always listed', () => {
  const { listed, hideable } = splitByVisibility(addOutstanding(budgets, balances));
  expect(listed.map(b => b.id)).toEqual([1, 3]);
  expect(hideable.map(b => b.id)).toEqual([2]);
});

test('countUnpaidInvoices adds up every project', () => {
  expect(countUnpaidInvoices(balances)).toBe(3);
  expect(countUnpaidInvoices(null)).toBe(0);
});
