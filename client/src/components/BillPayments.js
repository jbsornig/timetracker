import React, { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../api';
import Modal from './Modal';
import BillPaymentForm from './BillPaymentForm';
import RemittanceEmailForm from './RemittanceEmailForm';
import RemittanceAdvice, { formatCurrency, formatDate, printRemittance } from './RemittanceAdvice';

// Purchase Orders → Bill Payments: business bills paid without a PO, each with a
// remittance advice to print or save as PDF and send to the vendor.

function formatSentAt(timestamp) {
  return new Date(timestamp.replace(' ', 'T') + 'Z').toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function RemittanceModal({ paymentId, onClose, onEdit, onEmailed }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [emailing, setEmailing] = useState(false);
  const [sentMessage, setSentMessage] = useState('');

  const load = useCallback(() => {
    apiFetch(`/vendor-bill-payments/${paymentId}`).then(setData).catch(e => setError(e.message));
  }, [paymentId]);
  useEffect(() => { load(); }, [load]);

  const handleSent = (message) => {
    setEmailing(false);
    setSentMessage(message);
    load();
    onEmailed();
  };

  const footer = emailing ? null : (
    <>
      <button className="btn btn-secondary" onClick={onClose}>Close</button>
      {data && <button className="btn btn-secondary" onClick={() => onEdit(data.payment)}>Edit</button>}
      {data && <button className="btn btn-secondary" onClick={printRemittance}>Print / Save PDF</button>}
      {data && <button className="btn btn-primary" onClick={() => { setSentMessage(''); setEmailing(true); }}>Email to vendor</button>}
    </>
  );

  return (
    <Modal title={emailing ? 'Email Remittance' : 'Remittance Advice'} onClose={onClose} footer={footer} wide>
      {error && <div className="alert alert-error">{error}</div>}
      {sentMessage && <div className="alert alert-success">{sentMessage}</div>}
      {data && !emailing && data.payment.emailed_at && !sentMessage && (
        <div className="alert alert-info">Emailed to {data.payment.emailed_to} on {formatSentAt(data.payment.emailed_at)}.</div>
      )}
      {data && emailing && (
        <RemittanceEmailForm payment={data.payment} defaultCc={data.settings.default_cc}
          onSent={handleSent} onCancel={() => setEmailing(false)} />
      )}
      {data && !emailing && <RemittanceAdvice payment={data.payment} settings={data.settings} />}
    </Modal>
  );
}

function PaymentRow({ payment, onView, onEdit, onDelete }) {
  const method = [payment.payment_method, payment.reference_number].filter(Boolean).join(' · ');
  return (
    <tr>
      <td style={{ whiteSpace: 'nowrap' }}>{formatDate(payment.payment_date)}</td>
      <td><strong>{payment.vendor_name}</strong></td>
      <td>{payment.invoice_numbers}</td>
      <td>
        {method || '—'}
        {payment.emailed_at && <div className="form-hint" title={`Emailed to ${payment.emailed_to}`}>Emailed {formatDate(payment.emailed_at)}</div>}
      </td>
      <td style={{ textAlign: 'right', fontFamily: 'DM Mono, monospace' }}>{formatCurrency(payment.amount)}</td>
      <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
        <button className="btn btn-primary btn-sm" onClick={() => onView(payment.id)}>Remittance</button>{' '}
        <button className="btn btn-secondary btn-sm" onClick={() => onEdit(payment.id)}>Edit</button>{' '}
        <button className="btn btn-danger btn-sm" onClick={() => onDelete(payment)}>Delete</button>
      </td>
    </tr>
  );
}

export default function BillPayments() {
  const [payments, setPayments] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [vendorFilter, setVendorFilter] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null); // null = closed, {} = new, payment = edit
  const [viewingId, setViewingId] = useState(null);

  const loadPayments = useCallback(async () => {
    try {
      const query = vendorFilter ? `?vendor_id=${encodeURIComponent(vendorFilter)}` : '';
      setPayments(await apiFetch(`/vendor-bill-payments${query}`));
    } catch (e) {
      setError(e.message);
    }
  }, [vendorFilter]);

  useEffect(() => { loadPayments(); }, [loadPayments]);
  useEffect(() => { apiFetch('/vendors').then(setVendors).catch(e => setError(e.message)); }, []);

  const openEdit = async (id) => {
    try {
      const data = await apiFetch(`/vendor-bill-payments/${id}`);
      setViewingId(null);
      setEditing(data.payment);
    } catch (e) {
      setError(e.message);
    }
  };

  const handleDelete = async (payment) => {
    if (!window.confirm(`Delete the ${formatCurrency(payment.amount)} payment to ${payment.vendor_name} on ${formatDate(payment.payment_date)}?`)) return;
    try {
      await apiFetch(`/vendor-bill-payments/${payment.id}`, { method: 'DELETE' });
      loadPayments();
    } catch (e) {
      setError(e.message);
    }
  };

  const handleSaved = (id) => {
    setEditing(null);
    loadPayments();
    setViewingId(id);
  };

  const total = payments.reduce((sum, p) => sum + p.amount, 0);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>Bill Payments</h3>
          <select className="form-input" style={{ width: 'auto' }} value={vendorFilter} onChange={e => setVendorFilter(e.target.value)} aria-label="Filter by vendor">
            <option value="">All vendors</option>
            {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </div>
        <button className="btn btn-primary" onClick={() => setEditing({})}>+ Record Bill Payment</button>
      </div>
      {error && <div className="alert alert-error">{error}</div>}

      {payments.length === 0 ? (
        <div className="empty-state">
          <h3>No bill payments yet</h3>
          <p>Record a bill you paid to keep it on file and print a remittance for the vendor.</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Paid</th>
                <th>Vendor</th>
                <th>Invoices</th>
                <th>Method</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {payments.map(p => (
                <PaymentRow key={p.id} payment={p} onView={setViewingId} onEdit={openEdit} onDelete={handleDelete} />
              ))}
            </tbody>
            <tfoot>
              <tr style={{ fontWeight: 700 }}>
                <td colSpan={4}>Total</td>
                <td style={{ textAlign: 'right', fontFamily: 'DM Mono, monospace' }}>{formatCurrency(total)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {editing && (
        <BillPaymentForm payment={editing.id ? editing : null} vendors={vendors}
          onClose={() => setEditing(null)} onSaved={handleSaved} />
      )}
      {viewingId && (
        <RemittanceModal paymentId={viewingId} onClose={() => setViewingId(null)} onEmailed={loadPayments}
          onEdit={(payment) => { setViewingId(null); setEditing(payment); }} />
      )}
    </div>
  );
}
