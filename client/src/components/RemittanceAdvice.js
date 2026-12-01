import React from 'react';
import { printSection } from '../print-section';

// The remittance advice sent to a vendor after paying their bill(s): who paid, how, and which
// of their invoices the money covers. Printed on its own page (see .printing-remittance in index.css).

const PRINT_OPTIONS = { bodyClass: 'printing-remittance', containerId: 'remittance-print-container' };

export function formatCurrency(amount) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount || 0);
}

export function formatDate(dateStr) {
  if (!dateStr) return '—';
  return new Date(dateStr.slice(0, 10) + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function printRemittance() {
  printSection(document.querySelector('.remittance-print-root'), PRINT_OPTIONS);
}

function CompanyBlock({ settings }) {
  return (
    <div className="remittance-company">
      {settings.company_logo && <img src={settings.company_logo} alt="" className="remittance-logo" />}
      <div>
        <div className="remittance-company-name">{settings.company_name || 'Your Company'}</div>
        {settings.company_address && <div>{settings.company_address}</div>}
        {settings.company_city_state_zip && <div>{settings.company_city_state_zip}</div>}
        {settings.company_phone && <div>Phone: {settings.company_phone}</div>}
        {settings.company_email && <div>{settings.company_email}</div>}
      </div>
    </div>
  );
}

function PaymentFacts({ payment }) {
  const facts = [
    ['Payment date', formatDate(payment.payment_date)],
    ['Method', payment.payment_method || '—'],
    ['Reference', payment.reference_number || '—'],
    ['Amount paid', formatCurrency(payment.amount)],
  ];
  return (
    <div className="remittance-box">
      <div className="remittance-box-label">Payment</div>
      <dl className="remittance-facts">
        {facts.map(([label, value]) => (
          <React.Fragment key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </React.Fragment>
        ))}
      </dl>
    </div>
  );
}

function VendorBox({ payment }) {
  return (
    <div className="remittance-box">
      <div className="remittance-box-label">Paid to</div>
      <div className="remittance-vendor-name">{payment.vendor_name}</div>
      {payment.vendor_contact && <div>Attn: {payment.vendor_contact}</div>}
      {payment.vendor_address && <div>{payment.vendor_address}</div>}
      {payment.vendor_city_state_zip && <div>{payment.vendor_city_state_zip}</div>}
    </div>
  );
}

function InvoiceTable({ payment }) {
  const totalBilled = payment.items.reduce((sum, item) => sum + item.amount_billed, 0);
  return (
    <table className="remittance-table">
      <thead>
        <tr>
          <th>Your invoice #</th>
          <th>Invoice date</th>
          <th>Description</th>
          <th className="remittance-number">Amount billed</th>
          <th className="remittance-number">Amount paid</th>
        </tr>
      </thead>
      <tbody>
        {payment.items.map(item => (
          <tr key={item.id}>
            <td>{item.invoice_number || '—'}</td>
            <td>{item.invoice_date ? formatDate(item.invoice_date) : '—'}</td>
            <td>{item.description || ''}</td>
            <td className="remittance-number">{formatCurrency(item.amount_billed)}</td>
            <td className="remittance-number">{formatCurrency(item.amount_paid)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <td colSpan={3}>Total</td>
          <td className="remittance-number">{formatCurrency(totalBilled)}</td>
          <td className="remittance-number">{formatCurrency(payment.amount)}</td>
        </tr>
      </tfoot>
    </table>
  );
}

export default function RemittanceAdvice({ payment, settings }) {
  const contact = [settings.company_email, settings.company_phone].filter(Boolean).join(' or ');
  return (
    <div className="remittance-print-root">
      <div className="remittance-header">
        <CompanyBlock settings={settings} />
        <div className="remittance-title-block">
          <div className="remittance-title">Remittance Advice</div>
          <div>{formatDate(payment.payment_date)}</div>
        </div>
      </div>

      <div className="remittance-boxes">
        <VendorBox payment={payment} />
        <PaymentFacts payment={payment} />
      </div>

      <p className="remittance-intro">
        We have sent {formatCurrency(payment.amount)} to {payment.vendor_name} for the invoice{payment.items.length === 1 ? '' : 's'} below.
        Please apply it to {payment.items.length === 1 ? 'that invoice' : 'those invoices'}.
      </p>

      <InvoiceTable payment={payment} />

      {payment.notes && (
        <div className="remittance-notes">
          <div className="remittance-box-label">Notes</div>
          <div>{payment.notes}</div>
        </div>
      )}

      <div className="remittance-footer">
        {contact
          ? `Questions about this payment? Contact ${settings.company_name || 'us'} at ${contact}.`
          : `Questions about this payment? Contact ${settings.company_name || 'us'}.`}
      </div>
    </div>
  );
}
