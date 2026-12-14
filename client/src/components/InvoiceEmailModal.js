import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import Modal from './Modal';
import { getEmailListError, previewCcList } from '../invoice-recipients';

// The Email button: shows who the invoice will go to (AP, the PO contact, anyone saved on the
// PO, and you), lets you add people for this one email, and sends only when Send is pressed.
export default function InvoiceEmailModal({ invoice, onClose, onSent }) {
  const [recipients, setRecipients] = useState(null);
  const [extraCc, setExtraCc] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    apiFetch(`/invoices/${invoice.id}/email-recipients`)
      .then(setRecipients)
      .catch(e => setError(e.message));
  }, [invoice.id]);

  const extraError = getEmailListError(extraCc);

  const handleSend = async () => {
    if (extraError) return;
    setError('');
    setSending(true);
    try {
      const result = await apiFetch(`/invoices/${invoice.id}/email`, { method: 'POST', body: { extra_cc: extraCc } });
      onSent(result.message || 'Invoice emailed.');
    } catch (e) {
      setError(e.message || 'Could not send the email');
      setSending(false);
    }
  };

  const footer = (
    <>
      <button className="btn btn-secondary" onClick={onClose} disabled={sending}>Cancel</button>
      <button className="btn btn-primary" onClick={handleSend} disabled={sending || !recipients || Boolean(extraError)}>
        {sending ? 'Sending…' : 'Send invoice'}
      </button>
    </>
  );

  const cc = recipients ? previewCcList(recipients, extraError ? '' : extraCc) : [];

  return (
    <Modal title={`Email Invoice #${invoice.invoice_number}`} onClose={onClose} footer={footer}>
      {error && <div className="alert alert-error">{error}</div>}
      {!recipients && !error && <p className="form-hint">Loading recipients…</p>}
      {recipients && (
        <>
          {recipients.missing_ap_email && (
            <div className="alert alert-info">This customer has no AP email, so the invoice goes to the PO contact.</div>
          )}
          <div className="form-group">
            <div className="form-label">To</div>
            <div style={{ fontWeight: 500 }}>{recipients.to}</div>
          </div>
          <div className="form-group">
            <div className="form-label">CC</div>
            <div style={{ fontSize: 13, lineHeight: 1.6 }}>{cc.length ? cc.join(', ') : '—'}</div>
            {recipients.project_cc.length > 0 && (
              <div className="form-hint">Includes {recipients.project_cc.join(', ')} from this PO's "Also send invoices to".</div>
            )}
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="invoice-extra-cc">Also send to (this email only)</label>
            <input id="invoice-extra-cc" className="form-input" value={extraCc} onChange={e => setExtraCc(e.target.value)}
              placeholder="name@customer.com" autoFocus />
            {extraError
              ? <div className="form-hint" style={{ color: 'var(--danger)' }}>{extraError}</div>
              : <div className="form-hint">Separate several with commas. To copy someone every time, add them to the PO under "Also send invoices to".</div>}
          </div>
        </>
      )}
    </Modal>
  );
}
