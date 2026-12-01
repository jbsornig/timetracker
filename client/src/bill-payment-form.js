// Form state for a vendor bill payment: everything is a string while editing, and is
// converted to the API's shape only when saving.

export const PAYMENT_METHODS = ['ACH', 'Check', 'Wire', 'Credit Card', 'Other'];

export function createEmptyItem() {
  return { invoice_number: '', invoice_date: '', description: '', amount_billed: '', amount_paid: '' };
}

export function createEmptyForm(today) {
  return { vendor_id: '', payment_date: today, payment_method: 'ACH', reference_number: '', notes: '', items: [createEmptyItem()] };
}

export function getItemsTotal(items) {
  const cents = items.reduce((sum, item) => sum + Math.round((Number(item.amount_paid) || 0) * 100), 0);
  return cents / 100;
}

function isBlankItem(item) {
  return !item.invoice_number.trim() && !item.description.trim() && !item.amount_paid && !item.amount_billed;
}

function toAmount(value) {
  return value === '' || value == null ? null : Number(value);
}

export function toPaymentBody(form) {
  return {
    vendor_id: Number(form.vendor_id) || null,
    payment_date: form.payment_date,
    payment_method: form.payment_method,
    reference_number: form.reference_number.trim(),
    notes: form.notes.trim(),
    items: form.items.filter(item => !isBlankItem(item)).map(item => ({
      invoice_number: item.invoice_number.trim(),
      invoice_date: item.invoice_date,
      description: item.description.trim(),
      amount_billed: toAmount(item.amount_billed),
      amount_paid: toAmount(item.amount_paid),
    })),
  };
}

export function toForm(payment) {
  return {
    vendor_id: String(payment.vendor_id),
    payment_date: payment.payment_date,
    payment_method: payment.payment_method || '',
    reference_number: payment.reference_number || '',
    notes: payment.notes || '',
    items: payment.items.map(item => ({
      invoice_number: item.invoice_number || '',
      invoice_date: item.invoice_date || '',
      description: item.description || '',
      amount_billed: item.amount_billed == null ? '' : String(item.amount_billed),
      amount_paid: String(item.amount_paid),
    })),
  };
}
