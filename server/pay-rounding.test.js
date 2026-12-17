const test = require('node:test');
const assert = require('node:assert');
const { roundPayToCents, roundPayRows } = require('./pay-rounding');

test('roundPayToCents: a half cent goes up to the engineer', () => {
  // 28.25 hrs x $94.50 = $2,669.625
  assert.strictEqual(roundPayToCents(2669.625), 2669.63);
  assert.strictEqual(roundPayToCents(15663.375), 15663.38);
});

test('roundPayToCents: under a half cent rounds down, over rounds up', () => {
  assert.strictEqual(roundPayToCents(100.004), 100);
  assert.strictEqual(roundPayToCents(100.006), 100.01);
});

test('roundPayToCents: survives floating-point noise just under a half cent', () => {
  // 1.005 is stored as 1.00499999999999989...; it is still a half cent
  assert.strictEqual(roundPayToCents(1.005), 1.01);
  assert.strictEqual(roundPayToCents(391.58 * 82.9), 32461.98);
});

test('roundPayToCents: whole cents and blanks are unchanged', () => {
  assert.strictEqual(roundPayToCents(7560), 7560);
  assert.strictEqual(roundPayToCents(803.25), 803.25);
  assert.strictEqual(roundPayToCents(null), 0);
  assert.strictEqual(roundPayToCents(undefined), 0);
});

test('roundPayRows: rounds each line so the lines add up to what the engineer invoices', () => {
  // Matt Holland, Nov + Dec 2026: invoiced $16,466.63 and $16,939.13
  const rows = [
    { po_number: 'PO 1013875005', total_pay: 803.25 },
    { po_number: 'PO 1013875547', total_pay: 15663.375 },
    { po_number: 'PO 1013875547', total_pay: 9379.125 },
    { po_number: '1013876300', total_pay: 7560 },
  ];
  const rounded = roundPayRows(rows);
  const total = rounded.reduce((sum, row) => sum + row.total_pay, 0);
  assert.strictEqual(roundPayToCents(total), 33405.76);
  assert.strictEqual(rows[1].total_pay, 15663.375, 'input rows are not changed');
  assert.strictEqual(rounded[1].po_number, 'PO 1013875547');
});
