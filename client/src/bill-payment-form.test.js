import { createEmptyForm, getItemsTotal, toPaymentBody, toForm } from './bill-payment-form';

describe('getItemsTotal', () => {
  it('adds the amounts paid, ignoring blanks, to the cent', () => {
    expect(getItemsTotal([{ amount_paid: '10.10' }, { amount_paid: '' }, { amount_paid: '0.2' }])).toBe(10.3);
  });
});

describe('toPaymentBody', () => {
  it('converts amounts to numbers, trims text and drops empty invoice rows', () => {
    const form = {
      ...createEmptyForm('2026-12-01'),
      vendor_id: '4',
      payment_method: 'Check',
      reference_number: ' 1042 ',
      items: [
        { invoice_number: ' A-1 ', invoice_date: '2026-11-02', description: '', amount_billed: '', amount_paid: '125.50' },
        { invoice_number: '', invoice_date: '', description: '', amount_billed: '', amount_paid: '' },
      ],
    };
    expect(toPaymentBody(form)).toEqual({
      vendor_id: 4,
      payment_date: '2026-12-01',
      payment_method: 'Check',
      reference_number: '1042',
      notes: '',
      items: [{ invoice_number: 'A-1', invoice_date: '2026-11-02', description: '', amount_billed: null, amount_paid: 125.5 }],
    });
  });
});

describe('toForm', () => {
  it('turns a saved payment back into editable strings', () => {
    const form = toForm({
      vendor_id: 4, payment_date: '2026-12-01', payment_method: 'ACH', reference_number: null, notes: null,
      items: [{ invoice_number: 'A-1', invoice_date: null, description: 'Policy', amount_billed: 200, amount_paid: 150 }],
    });
    expect(form).toEqual({
      vendor_id: '4', payment_date: '2026-12-01', payment_method: 'ACH', reference_number: '', notes: '',
      items: [{ invoice_number: 'A-1', invoice_date: '', description: 'Policy', amount_billed: '200', amount_paid: '150' }],
    });
  });
});
