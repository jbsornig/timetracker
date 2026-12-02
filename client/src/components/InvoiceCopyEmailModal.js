import React, { useState, useEffect } from 'react';
import { apiFetch } from '../api';
import Modal from './Modal';

// "Email to…" on the invoice list: sends a copy of the invoice PDF to anyone you name.
// The customer's AP and project contact are not copied, and the invoice's "Emailed"
// status does not change. Nothing is sent until Send is pressed.

export default function InvoiceCopyEmailModal({ invoice, onClose, onSent }) {
  const [form, setForm] = useState({ to: '', cc: '', note: '' });
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const setField = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  useEffect(() => {
    apiFetch('/settings')
      .then((settings) => {
        const defaultCc = settings.admin_notification_email || settings.smtp_email || '';
        setForm((current) => ({ ...current, cc: current.cc || defaultCc }));
      })
      .catch((e) => setError(`Could not load your email for the CC: ${e.message}`));
  }, []);

  const handleSend = async () => {
    setError('');
    setSending(true);
    try {
      const result = await apiFetch(`/invoices/${invoice.id}/email-copy`, { method: 'POST', body: form });
      onSent(result.message);
    } catch (e) {
      setError(e.message || 'Could not send the email');
    } finally {
      setSending(false);
    }
  };

  const footer = (
    <>
      <button className="btn btn-secondary" onClick={onClose} disabled={sending}>Cancel</button>
      <button className="btn btn-primary" onClick={handleSend} disabled={sending}>
        {sending ? 'Sending…' : 'Send copy'}
      </button>
    </>
  );

  return (
    <Modal title={`Email a copy of Invoice #${invoice.invoice_number}`} onClose={onClose} footer={footer}>
      {error && <div className="alert alert-error">{error}</div>}
      <p className="form-hint" style={{ marginTop: 0 }}>
        Sends the invoice PDF only to the people below. The customer is not copied, and the invoice is not marked as emailed.
      </p>
      <div className="form-group">
        <label className="form-label" htmlFor="invoice-copy-to">To *</label>
        <input id="invoice-copy-to" className="form-input" value={form.to} onChange={setField('to')}
          placeholder="name@company.com" autoFocus />
        <div className="form-hint">Separate several addresses with commas.</div>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="invoice-copy-cc">CC</label>
        <input id="invoice-copy-cc" className="form-input" value={form.cc} onChange={setField('cc')} />
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="invoice-copy-note">Message (optional)</label>
        <textarea id="invoice-copy-note" className="form-textarea" rows={3} value={form.note} onChange={setField('note')}
          placeholder="Added to the email above the invoice summary." />
      </div>
    </Modal>
  );
}
