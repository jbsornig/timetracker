const test = require('node:test');
const assert = require('node:assert');
const { checkEntriesBudget } = require('./entries-budget');

const budget = { po_amount: 1000, total_billed: 800, remaining: 200 };

test('allows hours that fit in the remaining budget', () => {
  const result = checkEntriesBudget({ budget, billRate: 100, newHours: 2, savedHours: 0, isAdmin: false });
  assert.deepStrictEqual(result, {});
});

test('blocks an engineer adding hours past the remaining budget', () => {
  const result = checkEntriesBudget({ budget, billRate: 100, newHours: 3, savedHours: 1, isAdmin: false });
  assert.match(result.error, /exceed the project PO budget by \$100\.00/);
  assert.match(result.error, /Maximum hours you can enter on this timesheet: 2\b/);
  assert.strictEqual(result.max_hours, 2);
  assert.strictEqual(result.warning, undefined);
});

test('only warns an admin', () => {
  const result = checkEntriesBudget({ budget, billRate: 100, newHours: 3, savedHours: 0, isAdmin: true });
  assert.strictEqual(result.error, undefined);
  assert.match(result.warning, /exceed the remaining PO budget/);
});

test('lets an engineer trim a sheet that is still over budget', () => {
  const result = checkEntriesBudget({ budget, billRate: 100, newHours: 4, savedHours: 5, isAdmin: false });
  assert.strictEqual(result.error, undefined);
  assert.match(result.warning, /Max hours available: 2/);
});

test('blocks an unchanged-or-larger sheet when budget is already used up', () => {
  const spent = { po_amount: 1000, total_billed: 1050, remaining: -50 };
  const result = checkEntriesBudget({ budget: spent, billRate: 100, newHours: 1, savedHours: 0, isAdmin: false });
  assert.match(result.error, /Maximum hours you can enter on this timesheet: 0\b/);
  assert.strictEqual(result.max_hours, 0);
});

test('describes an already-exceeded budget without a negative amount', () => {
  const spent = { po_amount: 1000, total_billed: 1050, remaining: -50 };
  const result = checkEntriesBudget({ budget: spent, billRate: 100, newHours: 1, savedHours: 0, isAdmin: true });
  assert.match(result.warning, /other timesheets already exceed by \$50\.00/);
  assert.doesNotMatch(result.warning, /\$-/);
});

test('allows a one-cent rounding tolerance', () => {
  const result = checkEntriesBudget({ budget: { ...budget, remaining: 199.995 }, billRate: 100, newHours: 2, savedHours: 0, isAdmin: false });
  assert.deepStrictEqual(result, {});
});

test('skips the check without a budget or bill rate', () => {
  assert.deepStrictEqual(checkEntriesBudget({ budget: null, billRate: 100, newHours: 99, savedHours: 0, isAdmin: false }), {});
  assert.deepStrictEqual(checkEntriesBudget({ budget, billRate: 0, newHours: 99, savedHours: 0, isAdmin: false }), {});
});
