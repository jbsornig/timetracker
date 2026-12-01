import React, { useState } from 'react';
import { apiFetch } from '../api';

// Who gets the remittance email. Starts with the vendor's email and a copy to the admin;
// nothing is sent until Send is pressed.

export default function RemittanceEmailForm({ payment, defaultCc, onSent, onCancel }) {
  const [form, setForm] = useState({ to: payment.vendor_email || '', cc: defaultCc || '', note: '' });
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const setField = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  const handleSend = async () => {
    setError('');
    setSending(true);
    try {
      const result = await apiFetch(`/vendor-bill-payments/${payment.id}/email`, { method: 'POST', body: form });
      onSent(result.message);
    } catch (e) {
      setError(e.message || 'Could not send the email');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="remittance-email-form">
      {error && <div className="alert alert-error">{error}</div>}
      {!payment.vendor_email && (
        <div className="alert alert-info">{payment.vendor_name} has no email on the Vendors tab. Enter one below.</div>
      )}
      <div className="form-group">
        <label className="form-label" htmlFor="remit-to">To *</label>
        <input id="remit-to" className="form-input" value={form.to} onChange={setField('to')} placeholder="billing@vendor.com" />
        <div className="form-hint">Separate several addresses with commas.</div>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="remit-cc">CC</label>
        <input id="remit-cc" className="form-input" value={form.cc} onChange={setField('cc')} />
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="remit-note">Message (optional)</label>
        <textarea id="remit-note" className="form-textarea" rows={3} value={form.note} onChange={setField('note')}
          placeholder="Added to the email above the line that says the remittance is attached." />
      </div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button className="btn btn-secondary" onClick={onCancel} disabled={sending}>Cancel</button>
        <button className="btn btn-primary" onClick={handleSend} disabled={sending}>
          {sending ? 'Sending…' : 'Send remittance'}
        </button>
      </div>
    </div>
  );
}
