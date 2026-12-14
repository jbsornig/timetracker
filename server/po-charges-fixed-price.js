// Fixed-price PO charges: engineers' completion claims and paid vendor POs.
// A claim already invoiced shows its share of what that invoice actually billed (invoices
// can be installments or capped); a claim not invoiced yet is priced the way the next
// invoice would price it. Amounts are left unrounded; the caller rounds for display.

const vendorBilling = require('./vendor-billing');

function getClaimPay(claim) {
  return claim.amount || ((claim.percentage || 0) / 100) * (claim.total_payment || 0);
}

function getEngineerBudget(db, projectId) {
  return db.prepare('SELECT COALESCE(SUM(total_payment), 0) AS total FROM engineer_projects WHERE project_id = ?').get(projectId).total;
}

// What an invoice billed for engineer work: its total less the vendor lines on it
function getInvoiceEngineerShare(db, invoiceId, project) {
  const invoice = db.prepare('SELECT total_amount FROM invoices WHERE id = ?').get(invoiceId);
  const vendorLines = vendorBilling.buildVendorLineItems(vendorBilling.getInvoiceVendorPayments(db, invoiceId), project.total_cost);
  const vendorAmount = vendorLines.reduce((sum, line) => sum + line.amount, 0);
  const claims = db.prepare(`
    SELECT ts.amount, ts.percentage, ep.total_payment
    FROM timesheets ts LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.invoice_id = ? AND ts.status != 'rejected'
  `).all(invoiceId);
  return { engineerAmount: (invoice.total_amount || 0) - vendorAmount, claimedPay: claims.reduce((s, c) => s + getClaimPay(c), 0) };
}

function priceUninvoicedClaim(pay, project, engineerBudget) {
  if (project.billing_method === 'monthly_installment' && project.monthly_invoice_amount > 0) return project.monthly_invoice_amount;
  return engineerBudget > 0 ? (pay / engineerBudget) * (project.total_cost || 0) : null;
}

function toClaimRows(db, claims, project) {
  const engineerBudget = getEngineerBudget(db, project.id);
  const invoiceShares = new Map();
  const getShare = invoiceId => {
    if (!invoiceShares.has(invoiceId)) invoiceShares.set(invoiceId, getInvoiceEngineerShare(db, invoiceId, project));
    return invoiceShares.get(invoiceId);
  };

  return claims.map(claim => {
    const pay = getClaimPay(claim);
    let billed = priceUninvoicedClaim(pay, project, engineerBudget);
    if (claim.invoice_number) {
      const share = getShare(claim.invoice_id);
      billed = share.claimedPay > 0 ? (pay / share.claimedPay) * share.engineerAmount : share.engineerAmount;
    }
    return {
      kind: 'submission',
      date: claim.period_start || claim.week_ending,
      date_end: claim.period_end || null,
      engineer_name: claim.engineer_name,
      description: `${claim.percentage || 0}% complete`,
      bill_amount: billed,
      pay_amount: pay,
      status: claim.invoice_number ? 'invoiced' : claim.status,
      invoice_number: claim.invoice_number || null,
    };
  });
}

// Each payment to a subcontractor bills the customer the same share of the contract
function getVendorRows(db, project, filters) {
  const params = [project.id];
  const conditions = ['po.project_id = ?'];
  if (filters.from) { conditions.push('DATE(pay.payment_date) >= ?'); params.push(filters.from); }
  if (filters.to) { conditions.push('DATE(pay.payment_date) <= ?'); params.push(filters.to); }
  const payments = db.prepare(`
    SELECT pay.amount, DATE(pay.payment_date) AS payment_date, po.po_number, po.total_amount AS po_total,
      v.name AS vendor_name, inv.invoice_number
    FROM po_payments pay
    JOIN purchase_orders po ON po.id = pay.purchase_order_id
    LEFT JOIN vendors v ON v.id = po.vendor_id
    LEFT JOIN invoices inv ON inv.id = pay.invoice_id AND inv.voided_date IS NULL
    WHERE ${conditions.join(' AND ')}
    ORDER BY pay.payment_date, pay.id
  `).all(...params);

  return payments.map(p => ({
    kind: 'vendor',
    date: p.payment_date,
    date_end: null,
    engineer_name: p.vendor_name || 'Vendor',
    description: `Vendor PO ${p.po_number}${p.po_total > 0 ? ` — ${Math.round((p.amount / p.po_total) * 1000) / 10}% paid` : ''}`,
    bill_amount: p.po_total > 0 ? (p.amount / p.po_total) * (project.total_cost || 0) : null,
    pay_amount: p.amount || 0,
    status: p.invoice_number ? 'invoiced' : 'not_invoiced',
    invoice_number: p.invoice_number || null,
  }));
}

function hasVendorTables(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'po_payments'").get());
}

function getFixedPriceRows(db, claims, project, filters) {
  const claimRows = toClaimRows(db, claims, project);
  const vendorRows = filters.userId || !hasVendorTables(db) ? [] : getVendorRows(db, project, filters);
  return [...claimRows, ...vendorRows].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
}

module.exports = { getFixedPriceRows };
