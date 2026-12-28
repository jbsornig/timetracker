// Compares what a PO import read with the total printed on the PO, so a missed item is never silent.

const CENT_TOLERANCE = 0.005;
const FCA_NET_AMOUNT_PATTERN = /[\d.,]+ [A-Z]{3}([\d,]+\.\d{2}) [A-Z]{3}\n/g;
const US_TOTAL_PATTERNS = [
  /Total Net Value\s*\n([\d,.]+)\s*USD/,
  /Total net value excl\. tax\s+([\d,.]+)/,
  /Total net value incl\. tax\s*USD\s*([\d,.]+)/,
  /Total\s+([\d,.]+)\s*USD/,
];
const EUROPEAN_TOTAL_PATTERN = /Valor neto total\s*\n([\d.,]+)\s*EUR/;

const toNumber = (text) => parseFloat(text.replace(/,/g, ''));
const roundToCents = (amount) => Math.round(amount * 100) / 100;

// Stellantis (FCA) POs print a net amount per item and no grand total. Returns null when no total is found.
function getPrintedTotal(text) {
  const itemAmounts = [...text.matchAll(FCA_NET_AMOUNT_PATTERN)].map((match) => toNumber(match[1]));
  if (itemAmounts.length > 0) return roundToCents(itemAmounts.reduce((sum, amount) => sum + amount, 0));
  const european = text.match(EUROPEAN_TOTAL_PATTERN);
  if (european) return parseFloat(european[1].replace(/\./g, '').replace(',', '.'));
  const match = US_TOTAL_PATTERNS.map((pattern) => text.match(pattern)).find(Boolean);
  return match ? toNumber(match[1]) : null;
}

function formatAmount(amount, symbol) {
  return symbol + amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// The warning to show with an import, or '' when it matches the PO
function getImportWarning(text, imported) {
  const printedTotal = getPrintedTotal(text);
  if (printedTotal === null) {
    return "Couldn't find a total on this PO to check the import against. Compare the amount and items with the PO before saving.";
  }
  const symbol = EUROPEAN_TOTAL_PATTERN.test(text) ? '€' : '$';
  const matches = (amount) => Math.abs(amount - printedTotal) <= CENT_TOLERANCE;
  const describe = (lead, amount) => {
    const difference = formatAmount(Math.abs(roundToCents(amount - printedTotal)), symbol);
    return `The PO total is ${formatAmount(printedTotal, symbol)}, but ${lead} ${formatAmount(amount, symbol)}, which is ${difference} ${amount < printedTotal ? 'less' : 'more'}. An item may be missing or wrong. Check every item against the PO before saving.`;
  };

  const importedAmount = parseFloat(imported.po_amount) || 0;
  if (!matches(importedAmount)) return describe('the app imported', importedAmount);
  const items = imported.line_items || [];
  const itemsTotal = roundToCents(items.reduce((sum, item) => sum + item.po_line_amount, 0));
  if (items.length > 0 && !matches(itemsTotal)) return describe('the imported items add up to', itemsTotal);
  return '';
}

module.exports = { getImportWarning };
