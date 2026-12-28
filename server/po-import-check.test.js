const test = require('node:test');
const assert = require('node:assert/strict');
const { getImportWarning } = require('./po-import-check');

const fcaItem = (net) => `Delivery date: 12/26/2026\n1.000EA10.00/1/\nUSD\n${net} USD${net} USD\n`;
const line = (amount) => ({ po_line_amount: amount });

test('no warning when the import matches the PO', () => {
  const text = fcaItem('1,800.00') + fcaItem('45.00');
  assert.equal(getImportWarning(text, { po_amount: '1845.00', line_items: [line(1800), line(45)] }), '');
  assert.equal(getImportWarning('Total Net Value\n14,400.00 USD\n', { po_amount: '14400.00' }), '');
});

test('warns with both amounts and the difference when an FCA item is missed', () => {
  const text = fcaItem('1,800.00') + fcaItem('45.00') + fcaItem('8,000.00');
  const warning = getImportWarning(text, { po_amount: '8000.00' });
  assert.match(warning, /PO total is \$9,845\.00/);
  assert.match(warning, /imported \$8,000\.00/);
  assert.match(warning, /\$1,845\.00 less/);
});

test('warns when the items do not add up to a total that was read correctly', () => {
  const warning = getImportWarning('Total Net Value\n38,000.00 USD\n', { po_amount: '38000.00', line_items: [line(1000), line(13000)] });
  assert.match(warning, /items add up to \$14,000\.00/);
  assert.match(warning, /\$24,000\.00 less/);
});

test('says more when the import is over the PO total', () => {
  assert.match(getImportWarning(fcaItem('45.00'), { po_amount: '50.00' }), /\$5\.00 more/);
});

test('reads the total from each PO layout', () => {
  const totals = [
    'Total net value excl. tax           2,600.00\n',
    'Valor neto total\n2.600,00 EUR\n',
    'Total net value incl. tax USD 2,600.00\n',
    'Total 2,600.00 USD\n',
  ];
  for (const text of totals) {
    assert.equal(getImportWarning(text, { po_amount: '2600.00' }), '', text);
    assert.match(getImportWarning(text, { po_amount: '100.00' }), /2,600\.00/, text);
  }
});

test('says so when the PO total cannot be found or no amount was imported', () => {
  assert.match(getImportWarning('Hello', { po_amount: '100.00' }), /Couldn't find a total/);
  assert.match(getImportWarning(fcaItem('45.00'), { po_amount: '' }), /imported \$0\.00/);
});
