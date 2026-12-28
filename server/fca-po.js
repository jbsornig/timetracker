// Line items from a Stellantis (FCA) purchase order PDF.

// FCA PO line item: "<item no><description>\nDelivery date: ...\n<qty><UOM><price>/1/"
// The description is the single text line right before "Delivery date:" and may contain any characters.
// Items ordered from the material catalog put "<item no><material no>" on its own line above the description.
const MATERIAL_NUMBER_LENGTH = 9;
const FCA_LINE_ITEM_PATTERN = /\n(?:(\d{10,12})\n)?([^\n]+)\n\s*Delivery date:[^\n]*\n\s*([\d,.]+)(HR|LO|EA|MON|PCE|UN)([\d,.]+)\/1\//g;

// The PDF text glues the item number to the description ("26 port switch" is item 2, "6 port switch").
// FCA numbers items 1, 2, 3..., so prefer the expected next number before falling back to all leading digits.
function splitFcaItemHeader(header, expectedNumber) {
  const trimmed = header.trim();
  const expected = String(expectedNumber);
  if (trimmed.startsWith(expected) && trimmed.length > expected.length) {
    return { lineNumber: expectedNumber, description: trimmed.slice(expected.length).trim() };
  }
  const match = trimmed.match(/^(\d+)(\D.*)$/);
  return match ? { lineNumber: parseInt(match[1], 10), description: match[2].trim() } : null;
}

// "1600717927" is item 1, material 600717927
function readMaterialItemHeader(itemAndMaterial, description) {
  return { lineNumber: parseInt(itemAndMaterial.slice(0, -MATERIAL_NUMBER_LENGTH), 10), description: description.trim() };
}

function parseFcaLineItems(text) {
  const lineItems = [];
  for (const match of text.matchAll(FCA_LINE_ITEM_PATTERN)) {
    const [, itemAndMaterial, headerLine, quantityText, uom, priceText] = match;
    const previousNumber = lineItems.length > 0 ? lineItems[lineItems.length - 1].line_number : 0;
    const header = itemAndMaterial
      ? readMaterialItemHeader(itemAndMaterial, headerLine)
      : splitFcaItemHeader(headerLine, previousNumber + 1);
    if (!header) continue;
    const quantity = parseFloat(quantityText.replace(/,/g, ''));
    const unitPrice = parseFloat(priceText.replace(/,/g, ''));
    lineItems.push({
      line_number: header.lineNumber,
      description: header.description,
      quantity,
      uom,
      unit_price: unitPrice,
      po_line_amount: Math.round(quantity * unitPrice * 100) / 100,
    });
  }
  return lineItems;
}

module.exports = { parseFcaLineItems };
