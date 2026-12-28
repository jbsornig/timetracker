const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFcaLineItems } = require('./fca-po');

const COLUMNS = 'ItemMaterialQuantityUOMUnit Price / Per / CurrencyEffective ValueNet Amount\n';
const amounts = (quantity, uom, price, net) => `Delivery date: 12/26/2026\n${quantity}${uom}${price}/1/\nUSD\n${net} USD${net} USD\nDelivery Schedule\n`;

test('reads items that have a material number on their own line', () => {
  const text = COLUMNS
    + '1600717927\nLONLONTY M12 TO RJ45 CAT6 IND. ETHERNET\n' + amounts('12.000', 'EA', '150.00', '1,800.00')
    + COLUMNS
    + '2600718148\nJADOL JAC6RC CAT6 ROUND ETHERNET CABLE 1\n' + amounts('3.000', 'EA', '15.00', '45.00')
    + '3Quality Equip_Integration_1260\n' + amounts('1.000', 'PCE', '8,000.00', '8,000.00');
  assert.deepEqual(parseFcaLineItems(text), [
    { line_number: 1, description: 'LONLONTY M12 TO RJ45 CAT6 IND. ETHERNET', quantity: 12, uom: 'EA', unit_price: 150, po_line_amount: 1800 },
    { line_number: 2, description: 'JADOL JAC6RC CAT6 ROUND ETHERNET CABLE 1', quantity: 3, uom: 'EA', unit_price: 15, po_line_amount: 45 },
    { line_number: 3, description: 'Quality Equip_Integration_1260', quantity: 1, uom: 'PCE', unit_price: 8000, po_line_amount: 8000 },
  ]);
});

test('keeps a description that starts with digits when there is a material number', () => {
  const [item] = parseFcaLineItems(COLUMNS + '1600717927\n24 PORT SWITCH\n' + amounts('1.000', 'EA', '10.00', '10.00'));
  assert.equal(item.line_number, 1);
  assert.equal(item.description, '24 PORT SWITCH');
});

test('splits a two-digit item number from its material number', () => {
  const text = COLUMNS + '10600717927\nCABLE\n' + amounts('1.000', 'EA', '10.00', '10.00');
  assert.equal(parseFcaLineItems(text)[0].line_number, 10);
});

test('splits the item number from a description that starts with digits', () => {
  const text = COLUMNS + '1Labor\n' + amounts('2.000', 'HR', '95.00', '190.00') + '26 port switch\n' + amounts('1.000', 'EA', '80.00', '80.00');
  assert.deepEqual(parseFcaLineItems(text).map((i) => [i.line_number, i.description]), [[1, 'Labor'], [2, '6 port switch']]);
});

test('returns no items when there are none', () => {
  assert.deepEqual(parseFcaLineItems('Purchase Order: 1'), []);
});
