import React, { useState } from 'react';
import { apiFetch } from '../api';
import Modal from './Modal';
import { getLocalToday } from '../local-date';
import { formatCurrency } from './RemittanceAdvice';
import {
  PAYMENT_METHODS, createEmptyForm, createEmptyItem, getItemsTotal, toForm, toPaymentBody,
} from '../bill-payment-form';

// Record (or edit) one payment to a vendor and the invoices it covers.

const NUMBER_INPUT = { textAlign: 'right', fontFamily: 'DM Mono, monospace' };

function InvoiceRow({ item, index, canRemove, onChange, onRemove }) {
  const update = (key) => (e) => onChange(index, { ...item, [key]: e.target.value });
  return (
    <tr>
      <td><input className="form-input" value={item.invoice_number} onChange={update('invoice_number')} placeholder="Their invoice #" aria-label={`Invoice ${index + 1} number`} /></td>
      <td><input className="form-input" type="date" value={item.invoice_date} onChange={update('invoice_date')} aria-label={`Invoice ${index + 1} date`} /></td>
      <td><input className="form-input" value={item.description} onChange={update('description')} placeholder="What it was for" aria-label={`Invoice ${index + 1} description`} /></td>
      <td><input className="form-input" type="number" step="0.01" min="0" value={item.amount_billed} onChange={update('amount_billed')} placeholder="Same as paid" style={NUMBER_INPUT} aria-label={`Invoice ${index + 1} amount billed`} /></td>
      <td><input className="form-input" type="number" step="0.01" min="0" value={item.amount_paid} onChange={update('amount_paid')} style={NUMBER_INPUT} aria-label={`Invoice ${index + 1} amount paid`} /></td>
      <td>
        {canRemove && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onRemove(index)} aria-label={`Remove invoice ${index + 1}`}>×</button>
        )}
      </td>
    </tr>
  );
}

function InvoiceItems({ items, onItemsChange }) {
  const changeItem = (index, next) => onItemsChange(items.map((item, i) => (i === index ? next : item)));
  const removeItem = (index) => onItemsChange(items.filter((_, i) => i !== index));
  return (
    <div className="form-group">
      <label className="form-label">Invoices this payment covers</label>
      <div className="table-wrap">
        <table className="bill-items-table">
          <thead>
            <tr>
              <th>Invoice #</th>
              <th>Invoice date</th>
              <th>Description</th>
              <th style={{ textAlign: 'right' }}>Amount billed</th>
              <th style={{ textAlign: 'right' }}>Amount paid</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {items.map((item, index) => (
              <InvoiceRow key={index} item={item} index={index} canRemove={items.length > 1}
                onChange={changeItem} onRemove={removeItem} />
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onItemsChange([...items, createEmptyItem()])}>+ Add invoice</button>
        <strong style={{ fontFamily: 'DM Mono, monospace' }}>Total paid {formatCurrency(getItemsTotal(items))}</strong>
      </div>
    </div>
  );
}

export default function BillPaymentForm({ payment, vendors, onClose, onSaved }) {
  const [form, setForm] = useState(() => (payment ? toForm(payment) : createEmptyForm(getLocalToday())));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const setField = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  const handleSave = async () => {
    setError('');
    setSaving(true);
    try {
      const body = toPaymentBody(form);
      const result = payment
        ? await apiFetch(`/vendor-bill-payments/${payment.id}`, { method: 'PUT', body })
        : await apiFetch('/vendor-bill-payments', { method: 'POST', body });
      onSaved(payment ? payment.id : result.id);
    } catch (e) {
      setError(e.message || 'Could not save the payment');
    } finally {
      setSaving(false);
    }
  };

  const footer = (
    <>
      <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
        {saving ? 'Saving…' : payment ? 'Save changes' : 'Save and view remittance'}
      </button>
    </>
  );

  return (
    <Modal title={payment ? 'Edit Bill Payment' : 'Record Bill Payment'} onClose={onClose} footer={footer} wide>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="form-row">
        <div className="form-group">
          <label className="form-label" htmlFor="bill-vendor">Vendor *</label>
          <select id="bill-vendor" className="form-input" value={form.vendor_id} onChange={setField('vendor_id')}>
            <option value="">Choose a vendor…</option>
            {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
          <div className="form-hint">Not listed? Add them on the Vendors tab first.</div>
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="bill-date">Payment date *</label>
          <input id="bill-date" className="form-input" type="date" value={form.payment_date} onChange={setField('payment_date')} />
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label" htmlFor="bill-method">Method</label>
          <select id="bill-method" className="form-input" value={form.payment_method} onChange={setField('payment_method')}>
            {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="bill-reference">Reference / check #</label>
          <input id="bill-reference" className="form-input" value={form.reference_number} onChange={setField('reference_number')} />
        </div>
      </div>
      <InvoiceItems items={form.items} onItemsChange={(items) => setForm({ ...form, items })} />
      <div className="form-group">
        <label className="form-label" htmlFor="bill-notes">Notes for the vendor</label>
        <textarea id="bill-notes" className="form-textarea" rows={2} value={form.notes} onChange={setField('notes')} />
        <div className="form-hint">Printed on the remittance.</div>
      </div>
    </Modal>
  );
}
