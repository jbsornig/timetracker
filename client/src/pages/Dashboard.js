import React, { useState, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../api';
import { addOutstanding, splitByVisibility, countUnpaidInvoices } from '../dashboard-budgets';

// Remaining hours or pay from the engineer's statement; null means no allocation set.
function StatementRemaining({ value, sub }) {
  if (value === null) {
    return <span style={{ color: '#94a3b8', fontSize: 13 }} title="No allocation set for you on this shared project">—</span>;
  }
  const isZero = /^\$?0(\.0+)?( hrs)?$/.test(value.replace(/,/g, ''));
  return (
    <div>
      <div style={{ fontSize: 15, fontWeight: 600, color: isZero ? '#ef4444' : '#10b981' }}>{value}</div>
      <div style={{ fontSize: 11, color: '#94a3b8' }}>{sub}</div>
    </div>
  );
}

export default function Dashboard({ setPage }) {
  const { user } = useAuth();
  const [projects, setProjects] = useState([]);
  const [timesheets, setTimesheets] = useState([]);
  const [budgets, setBudgets] = useState([]);
  const [showInactive, setShowInactive] = useState(false);
  const [balances, setBalances] = useState(null);
  const [earnings, setEarnings] = useState(null);
  const [messages, setMessages] = useState([]);
  const [payments, setPayments] = useState([]);
  const [holidayInfo, setHolidayInfo] = useState(null);
  const [overpayments, setOverpayments] = useState([]);
  const [writeoffTarget, setWriteoffTarget] = useState(null);
  const [writeoffReason, setWriteoffReason] = useState('');
  const [paymentDetail, setPaymentDetail] = useState(null);
  const [paymentDetailLoading, setPaymentDetailLoading] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const year = new Date().getFullYear();
    Promise.all([
      apiFetch('/projects'),
      apiFetch('/timesheets'),
      user.role === 'admin' ? apiFetch('/reports/project-budget') : Promise.resolve([]),
      user.role !== 'admin' ? apiFetch(`/reports/my-earnings?year=${year}`) : Promise.resolve(null),
      apiFetch('/dashboard-messages'),
      user.role !== 'admin' ? apiFetch('/my-payments') : Promise.resolve([]),
      user.role !== 'admin' ? apiFetch('/my-holidays') : Promise.resolve(null),
      user.role === 'admin' ? apiFetch(`/reports/overpayments?year=${year}`) : Promise.resolve([]),
      user.role === 'admin' ? apiFetch('/balances') : Promise.resolve(null),
    ]).then(([p, t, b, e, m, pay, hol, op, bal]) => { setProjects(p); setTimesheets(t); setBudgets(b); setEarnings(e); setMessages(m || []); setPayments(pay || []); setHolidayInfo(hol); setOverpayments(op || []); setBalances(bal); setLoading(false); }).catch(() => setLoading(false));
  }, [user]);

  const handleWriteoff = async () => {
    if (!writeoffTarget || !writeoffReason.trim()) return;
    try {
      await apiFetch('/reports/overpayment-writeoff', {
        method: 'POST',
        body: { user_id: writeoffTarget.engineer_id, amount: writeoffTarget.total_overpaid, reason: writeoffReason.trim(), year: new Date().getFullYear() },
      });
      setOverpayments(overpayments.filter(op => op.engineer_id !== writeoffTarget.engineer_id));
      setWriteoffTarget(null);
      setWriteoffReason('');
    } catch (e) {
      alert('Failed to write off overpayment');
    }
  };

  const openPaymentDetail = async (paymentId) => {
    setPaymentDetailLoading(true);
    try {
      const data = await apiFetch(`/my-payments/${paymentId}/details`);
      setPaymentDetail(data);
    } catch (e) {
      alert('Failed to load payment details');
    }
    setPaymentDetailLoading(false);
  };

  const formatCurrency = (val) => `$${parseFloat(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const dismissMessage = async (id) => {
    try {
      await apiFetch(`/dashboard-messages/${id}/dismiss`, { method: 'POST' });
      setMessages(messages.filter(m => m.id !== id));
    } catch (e) { /* ignore */ }
  };

  if (loading) return <div style={{ padding: 40, color: '#94a3b8' }}>Loading…</div>;

  const pending = timesheets.filter(t => t.status === 'submitted').length;
  const totalHours = timesheets.reduce((s, t) => s + (t.total_hours || 0), 0);

  if (user.role === 'admin') {
    const totalBilled = budgets.reduce((s, b) => s + (b.amount_billed || 0), 0);
    const totalPO = budgets.reduce((s, b) => s + (b.po_amount || 0), 0);
    // The totals above cover every project; only the table hides inactive ones
    const budgetRows = addOutstanding(budgets, balances);
    const { listed, hideable } = splitByVisibility(budgetRows);
    const inactiveCount = hideable.length;
    const visibleBudgets = showInactive ? budgetRows : listed;
    const totalOutstanding = balances?.total_outstanding || 0;
    const unpaidInvoices = countUnpaidInvoices(balances);

    return (
      <div>
        <div className="page-header">
          <div>
            <div className="page-title">Dashboard</div>
            <div className="page-subtitle">Welcome back, {user.name}</div>
          </div>
        </div>

        <div className="stat-grid">
          <div className="stat-card accent">
            <div className="stat-label">Active Projects</div>
            <div className="stat-value">{projects.filter(p => p.status === 'active').length}</div>
            <div className="stat-sub">{projects.length} total</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Pending Approval</div>
            <div className="stat-value" style={{ color: pending > 0 ? '#f59e0b' : undefined }}>{pending}</div>
            <div className="stat-sub">timesheets awaiting review</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Total Billed</div>
            <div className="stat-value">${totalBilled.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</div>
            <div className="stat-sub">of ${totalPO.toLocaleString()} PO value</div>
          </div>
          <button type="button" className="stat-card" onClick={() => setPage('invoices')} title="Open Invoices" style={{ textAlign: 'left', font: 'inherit', cursor: 'pointer' }}>
            <div className="stat-label">Outstanding</div>
            <div className="stat-value" style={{ color: totalOutstanding > 0 ? '#d97706' : undefined }}>${totalOutstanding.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</div>
            <div className="stat-sub">on {unpaidInvoices} unpaid invoice{unpaidInvoices === 1 ? '' : 's'}</div>
          </button>
          <div className="stat-card">
            <div className="stat-label">Total Hours Logged</div>
            <div className="stat-value">{totalHours.toFixed(1)}</div>
            <div className="stat-sub">across all approved sheets</div>
          </div>
        </div>

        {pending > 0 && (
          <div className="alert alert-info" style={{ cursor: 'pointer' }} onClick={() => { localStorage.setItem('timesheetFilter', 'submitted'); setPage('timesheets'); }}>
            ⏳ You have <strong>{pending} timesheet{pending > 1 ? 's' : ''}</strong> waiting for approval. Click to review.
          </div>
        )}

        {overpayments.length > 0 && (
          <div className="card" style={{ borderLeft: '4px solid #dc2626', marginBottom: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
              <span style={{ fontSize: 18 }}>&#9888;</span>
              <div className="card-title" style={{ margin: 0, color: '#dc2626' }}>Engineer Overpayments</div>
            </div>
            <p style={{ fontSize: 13, color: '#64748b', margin: '0 0 12px' }}>
              The following engineers have been paid more than the amount owed based on approved/submitted timesheets this year.
            </p>
            <div className="table-wrap">
              <table style={{ fontSize: 13 }}>
                <thead>
                  <tr>
                    <th>Engineer</th>
                    <th style={{ textAlign: 'right' }}>Total Owed</th>
                    <th style={{ textAlign: 'right' }}>Total Paid</th>
                    <th style={{ textAlign: 'right' }}>Overpayment</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {overpayments.map(op => (
                    <tr key={op.engineer_id}>
                      <td><strong>{op.engineer_name}</strong>{op.engineer_code ? <span style={{ color: '#94a3b8', marginLeft: 8, fontSize: 11 }}>({op.engineer_code})</span> : ''}</td>
                      <td style={{ textAlign: 'right', fontFamily: 'DM Mono, monospace' }}>${op.total_owed.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      <td style={{ textAlign: 'right', fontFamily: 'DM Mono, monospace', color: '#16a34a' }}>${op.total_paid.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      <td style={{ textAlign: 'right', fontFamily: 'DM Mono, monospace', fontWeight: 600, color: '#dc2626' }}>${op.total_overpaid.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      <td style={{ textAlign: 'right' }}><button className="btn btn-sm" style={{ fontSize: 11, padding: '2px 8px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: 4, cursor: 'pointer' }} onClick={() => { setWriteoffTarget(op); setWriteoffReason(''); }}>Write Off</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ marginTop: 8, fontSize: 12, color: '#94a3b8' }}>
              Run a Reconciliation Report under Engineer Payments for details.
            </div>
          </div>
        )}

        {writeoffTarget && (
          <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}>
            <div style={{ background: '#fff', borderRadius: 12, padding: 24, width: 440, maxWidth: '90vw', boxShadow: '0 20px 60px rgba(0,0,0,0.3)' }}>
              <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 4 }}>Write Off Overpayment</div>
              <div style={{ fontSize: 13, color: '#64748b', marginBottom: 16 }}>
                This will mark <strong>${writeoffTarget.total_overpaid.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong> for <strong>{writeoffTarget.engineer_name}</strong> as a write-off. The overpayment alert will be removed.
              </div>
              <label style={{ fontSize: 12, color: '#64748b', display: 'block', marginBottom: 4 }}>Reason *</label>
              <textarea value={writeoffReason} onChange={(e) => setWriteoffReason(e.target.value)} placeholder="e.g., Engineer deceased - not recoverable" rows={3} style={{ width: '100%', padding: 8, borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 13, resize: 'vertical', boxSizing: 'border-box' }} />
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
                <button onClick={() => setWriteoffTarget(null)} style={{ padding: '6px 16px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer', fontSize: 13 }}>Cancel</button>
                <button onClick={handleWriteoff} disabled={!writeoffReason.trim()} style={{ padding: '6px 16px', borderRadius: 6, border: 'none', background: writeoffReason.trim() ? '#dc2626' : '#e5e7eb', color: '#fff', cursor: writeoffReason.trim() ? 'pointer' : 'default', fontSize: 13, fontWeight: 500 }}>Confirm Write-Off</button>
              </div>
            </div>
          </div>
        )}

        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
            <div className="card-title" style={{ margin: 0 }}>Project Budget Overview</div>
            {inactiveCount > 0 && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#64748b', cursor: 'pointer' }}>
                <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} style={{ width: 16, height: 16 }} />
                Show inactive ({inactiveCount})
              </label>
            )}
          </div>
          {visibleBudgets.length === 0 ? <p style={{ color: '#94a3b8' }}>{budgets.length === 0 ? 'No projects yet.' : 'No active projects.'}</p> : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Project</th><th>Customer</th><th>PO Amount</th><th>Billed</th><th>Outstanding</th><th>PO Remaining</th><th>Usage</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleBudgets.map(b => {
                    const pct = b.po_amount > 0 ? (b.amount_billed / b.po_amount) * 100 : 0;
                    const cls = pct >= 90 ? 'progress-danger' : pct >= 70 ? 'progress-warn' : 'progress-good';
                    return (
                      <tr key={b.id}>
                        <td><strong>{b.project_name}</strong>{b.status !== 'active' && <span className="badge badge-inactive" style={{ marginLeft: 8, fontSize: 10 }}>Inactive</span>}<br /><span style={{ fontSize: 12, color: '#94a3b8' }}>{b.po_number}</span></td>
                        <td>{b.customer_name}</td>
                        <td>${(b.po_amount || 0).toLocaleString()}</td>
                        <td>${(b.amount_billed || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                        <td style={{ color: b.outstanding > 0 ? '#d97706' : '#94a3b8', fontWeight: b.outstanding > 0 ? 600 : undefined }}>{b.outstanding > 0 ? formatCurrency(b.outstanding) : '—'}</td>
                        <td style={{ color: b.remaining < 0 ? '#ef4444' : undefined }}>${(b.remaining || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                        <td style={{ minWidth: 120 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <div className="progress-bar" style={{ flex: 1 }}>
                              <div className={`progress-fill ${cls}`} style={{ width: `${Math.min(pct, 100)}%` }} />
                            </div>
                            <span style={{ fontSize: 12, color: '#64748b', minWidth: 36 }}>{pct.toFixed(0)}%</span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Engineer dashboard
  const myDraft = timesheets.filter(t => t.status === 'draft').length;
  const mySubmitted = timesheets.filter(t => t.status === 'submitted').length;
  const myApproved = timesheets.filter(t => t.status === 'approved').length;
  const currentYear = new Date().getFullYear();

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="page-title">My Dashboard</div>
          <div className="page-subtitle">Welcome back, {user.name}</div>
        </div>
        <button className="btn btn-primary" onClick={() => { localStorage.setItem('openNewTimesheet', 'true'); setPage('timesheets'); }}>+ New Timesheet</button>
      </div>

      {messages.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <style>{`
            @keyframes urgentPulse {
              0%, 100% { background-color: #fef2f2; border-color: #fecaca; }
              50% { background-color: #fee2e2; border-color: #f87171; }
            }
          `}</style>
          {messages.map(m => (
            <div key={m.id} style={{
              padding: '12px 16px', marginBottom: 8, borderRadius: 8,
              display: 'flex', alignItems: 'flex-start', gap: 12,
              background: m.priority === 'urgent' ? '#fef2f2' : '#eff6ff',
              border: `1px solid ${m.priority === 'urgent' ? '#fecaca' : '#bfdbfe'}`,
              animation: m.priority === 'urgent' ? 'urgentPulse 2s ease-in-out infinite' : 'none',
            }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 13, color: m.priority === 'urgent' ? '#991b1b' : '#1e40af', marginBottom: 2 }}>
                  {m.priority === 'urgent' ? '⚠ ACTION REQUIRED' : 'Notice'}
                </div>
                <div style={{ fontSize: 14, color: '#1e293b' }}>{m.message}</div>
                <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4 }}>
                  {new Date(m.created_at + 'Z').toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' })}
                </div>
              </div>
              <button
                onClick={() => dismissMessage(m.id)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', fontSize: 18, padding: '0 4px', lineHeight: 1 }}
                title="Dismiss"
              >&times;</button>
            </div>
          ))}
        </div>
      )}

      <div className="stat-grid">
        <div className="stat-card accent">
          <div className="stat-label">{currentYear} Earnings</div>
          <div className="stat-value">${(earnings?.summary?.total_earnings || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
          <div className="stat-sub">{(earnings?.summary?.total_hours || 0).toFixed(1)} hours approved</div>
        </div>
        <div className="stat-card" onClick={() => setPage('earnings')} style={{ cursor: 'pointer' }}>
          <div className="stat-label">Pending</div>
          <div className="stat-value" style={{ color: '#f59e0b' }}>${(earnings?.summary?.pending_amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
          <div className="stat-sub">{(earnings?.summary?.pending_hours || 0).toFixed(1)} hours awaiting approval</div>
        </div>
        <div className="stat-card" onClick={() => setPage('timesheets')} style={{ cursor: 'pointer' }}>
          <div className="stat-label">Draft</div>
          <div className="stat-value">{myDraft}</div>
          <div className="stat-sub">timesheets in progress</div>
        </div>
        <div className="stat-card" onClick={() => setPage('timesheets')} style={{ cursor: 'pointer' }}>
          <div className="stat-label">Approved</div>
          <div className="stat-value" style={{ color: '#10b981' }}>{myApproved}</div>
          <div className="stat-sub">timesheets this year</div>
        </div>
      </div>

      {holidayInfo && holidayInfo.eligible && holidayInfo.holidays.length > 0 && (
        <div className="card" style={{ marginBottom: 20 }}>
          <div className="card-title">{new Date().getFullYear()} Paid Holidays</div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Holiday</th><th>Date</th><th>Hours</th><th>Pay</th></tr></thead>
              <tbody>
                {holidayInfo.holidays.map(h => {
                  const isPast = new Date(h.date + 'T00:00:00') < new Date(new Date().toDateString());
                  return (
                    <tr key={h.id} style={{ opacity: isPast ? 0.6 : 1 }}>
                      <td style={{ fontWeight: 500 }}>{h.name}</td>
                      <td>{new Date(h.date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</td>
                      <td style={{ fontFamily: 'DM Mono, monospace' }}>{h.hours || 8}</td>
                      <td style={{ fontFamily: 'DM Mono, monospace', color: '#10b981' }}>${((h.hours || 8) * holidayInfo.rate).toFixed(2)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr style={{ fontWeight: 600, borderTop: '2px solid var(--border)' }}>
                  <td>Total</td>
                  <td></td>
                  <td style={{ fontFamily: 'DM Mono, monospace' }}>{holidayInfo.holidays.reduce((s, h) => s + (h.hours || 8), 0)}</td>
                  <td style={{ fontFamily: 'DM Mono, monospace', color: '#10b981' }}>${(holidayInfo.holidays.reduce((s, h) => s + (h.hours || 8), 0) * holidayInfo.rate).toFixed(2)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {payments.length > 0 && (
        <div className="card" style={{ marginBottom: 20 }}>
          <div className="card-title">Recent Payments</div>
          <div style={{ fontSize: 12, color: '#64748b', marginTop: -8, marginBottom: 12 }}>Click a payment to see the project-by-project breakdown</div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Amount</th><th>Type</th><th>Method</th><th>Period</th><th></th></tr></thead>
              <tbody>
                {payments.map(p => (
                  <tr key={p.id} onClick={() => openPaymentDetail(p.id)} style={{ cursor: 'pointer', transition: 'background 0.15s' }} className="clickable-row"
                    onMouseEnter={e => e.currentTarget.style.background = 'var(--hover-bg, #f1f5f9)'}
                    onMouseLeave={e => e.currentTarget.style.background = ''}>
                    <td>{new Date(p.payment_date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</td>
                    <td style={{ fontFamily: 'DM Mono, monospace', fontWeight: 600, color: '#10b981' }}>${parseFloat(p.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                    <td><span className="badge" style={{ background: p.payment_type === 'advance' ? '#fef3c7' : '#e0f2fe', color: p.payment_type === 'advance' ? '#92400e' : '#0369a1' }}>{p.payment_type}</span></td>
                    <td style={{ color: '#64748b', fontSize: 13 }}>{p.payment_method || '—'}</td>
                    <td style={{ fontSize: 12, color: '#64748b' }}>
                      {p.period_start && p.period_end
                        ? `${new Date(p.period_start + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${new Date(p.period_end + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
                        : '—'}
                    </td>
                    <td style={{ fontSize: 12, color: '#3b82f6', whiteSpace: 'nowrap' }}>View Details →</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {paymentDetail && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => setPaymentDetail(null)}>
          <div style={{ background: 'var(--bg)', borderRadius: 12, padding: 24, maxWidth: 800, width: '90%', maxHeight: '80vh', overflow: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.3)' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 18 }}>Payment Breakdown</h3>
                <div style={{ fontSize: 13, color: '#16a34a', marginTop: 4 }}>
                  Paid {formatCurrency(paymentDetail.payment.amount)} on {new Date(paymentDetail.payment.payment_date + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}
                </div>
                {paymentDetail.payment.period_start && paymentDetail.payment.period_end && (
                  <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
                    Period: {new Date(paymentDetail.payment.period_start + 'T00:00:00').toLocaleDateString()} – {new Date(paymentDetail.payment.period_end + 'T00:00:00').toLocaleDateString()}
                  </div>
                )}
              </div>
              <button onClick={() => setPaymentDetail(null)} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: 'var(--text-secondary)', padding: '4px 8px' }}>&times;</button>
            </div>
            {paymentDetail.details.length === 0 ? (
              <div style={{ padding: 20, textAlign: 'center', color: '#94a3b8' }}>No timesheet details found for this payment period.</div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '2px solid var(--border)' }}>
                    <th style={{ textAlign: 'left', padding: '8px 6px', fontSize: 13 }}>Project</th>
                    <th style={{ textAlign: 'left', padding: '8px 6px', fontSize: 13 }}>Type</th>
                    <th style={{ textAlign: 'right', padding: '8px 6px', fontSize: 13 }}>Reg Hrs</th>
                    <th style={{ textAlign: 'right', padding: '8px 6px', fontSize: 13 }}>Rate</th>
                    <th style={{ textAlign: 'right', padding: '8px 6px', fontSize: 13 }}>Reg Pay</th>
                    <th style={{ textAlign: 'right', padding: '8px 6px', fontSize: 13 }}>OT Hrs</th>
                    <th style={{ textAlign: 'right', padding: '8px 6px', fontSize: 13 }}>OT Rate</th>
                    <th style={{ textAlign: 'right', padding: '8px 6px', fontSize: 13 }}>OT Pay</th>
                    <th style={{ textAlign: 'right', padding: '8px 6px', fontSize: 13, fontWeight: 700 }}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {paymentDetail.details.map((d, i) => {
                    const regHrs = d.regular_hours || d.total_hours || 0;
                    const otHrs = d.ot_hours || 0;
                    const payRate = d.pay_rate || 0;
                    const otPayRate = d.ot_pay_rate || 0;
                    const regPay = d.pay_type === 'hourly' ? regHrs * payRate : 0;
                    const otPay = d.pay_type === 'hourly' ? otHrs * otPayRate : 0;
                    const isFixed = d.pay_type !== 'hourly';
                    return (
                      <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '8px 6px', fontSize: 13 }}>{d.project_name}</td>
                        <td style={{ padding: '8px 6px', fontSize: 11, color: 'var(--text-secondary)' }}>
                          {d.pay_type === 'piece_rate' ? 'Piece Rate' : d.pay_type === 'fixed_monthly' ? 'Fixed Mo.' : d.pay_type === 'fixed_price' ? 'Fixed' : 'Hourly'}
                        </td>
                        <td style={{ textAlign: 'right', padding: '8px 6px', fontFamily: 'DM Mono, monospace', fontSize: 13 }}>
                          {isFixed ? (d.total_hours || 0).toFixed(2) : regHrs.toFixed(2)}
                        </td>
                        <td style={{ textAlign: 'right', padding: '8px 6px', fontFamily: 'DM Mono, monospace', fontSize: 13 }}>
                          {isFixed ? '—' : formatCurrency(payRate)}
                        </td>
                        <td style={{ textAlign: 'right', padding: '8px 6px', fontFamily: 'DM Mono, monospace', fontSize: 13 }}>
                          {isFixed ? '—' : formatCurrency(regPay)}
                        </td>
                        <td style={{ textAlign: 'right', padding: '8px 6px', fontFamily: 'DM Mono, monospace', fontSize: 13, color: otHrs > 0 ? '#ea580c' : 'var(--text-secondary)' }}>
                          {otHrs > 0 ? otHrs.toFixed(2) : '—'}
                        </td>
                        <td style={{ textAlign: 'right', padding: '8px 6px', fontFamily: 'DM Mono, monospace', fontSize: 13, color: otHrs > 0 ? '#ea580c' : 'var(--text-secondary)' }}>
                          {otHrs > 0 ? formatCurrency(otPayRate) : '—'}
                        </td>
                        <td style={{ textAlign: 'right', padding: '8px 6px', fontFamily: 'DM Mono, monospace', fontSize: 13, color: otHrs > 0 ? '#ea580c' : 'var(--text-secondary)' }}>
                          {otHrs > 0 ? formatCurrency(otPay) : '—'}
                        </td>
                        <td style={{ textAlign: 'right', padding: '8px 6px', fontFamily: 'DM Mono, monospace', fontSize: 13, fontWeight: 600 }}>
                          {formatCurrency(d.total_pay || 0)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr style={{ borderTop: '2px solid var(--border)', fontWeight: 700 }}>
                    <td colSpan={2} style={{ padding: '10px 6px', fontSize: 14 }}>Total</td>
                    <td style={{ textAlign: 'right', padding: '10px 6px', fontFamily: 'DM Mono, monospace', fontSize: 13 }}>
                      {paymentDetail.details.reduce((s, d) => s + (d.regular_hours || d.total_hours || 0), 0).toFixed(2)}
                    </td>
                    <td></td>
                    <td style={{ textAlign: 'right', padding: '10px 6px', fontFamily: 'DM Mono, monospace', fontSize: 13 }}>
                      {formatCurrency(paymentDetail.details.filter(d => d.pay_type === 'hourly').reduce((s, d) => s + ((d.regular_hours || d.total_hours || 0) * (d.pay_rate || 0)), 0))}
                    </td>
                    <td style={{ textAlign: 'right', padding: '10px 6px', fontFamily: 'DM Mono, monospace', fontSize: 13, color: '#ea580c' }}>
                      {paymentDetail.details.reduce((s, d) => s + (d.ot_hours || 0), 0).toFixed(2)}
                    </td>
                    <td></td>
                    <td style={{ textAlign: 'right', padding: '10px 6px', fontFamily: 'DM Mono, monospace', fontSize: 13, color: '#ea580c' }}>
                      {formatCurrency(paymentDetail.details.filter(d => d.pay_type === 'hourly').reduce((s, d) => s + ((d.ot_hours || 0) * (d.ot_pay_rate || 0)), 0))}
                    </td>
                    <td style={{ textAlign: 'right', padding: '10px 6px', fontFamily: 'DM Mono, monospace', fontSize: 14, color: '#16a34a' }}>
                      {formatCurrency(paymentDetail.details.reduce((s, d) => s + (d.total_pay || 0), 0))}
                    </td>
                  </tr>
                </tfoot>
              </table>
            )}
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-title">My Assigned Projects</div>
        {projects.length === 0 ? (
          <p style={{ color: '#94a3b8' }}>No projects assigned yet. Contact your administrator.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Project</th><th>Customer</th><th>Contact</th><th>Pay Rate</th><th>Hours Remaining</th><th>Earnings Remaining</th></tr></thead>
              <tbody>
                {projects.map(p => {
                  const approved = p.my_hours_approved || 0;
                  const pending = p.my_hours_pending || 0;

                  // Hours Remaining = budgeted - approved (actual remaining)
                  const hoursRemaining = p.budgeted_hours ? p.budgeted_hours - approved : null;

                  // Earnings calculations
                  const payRate = p.pay_rate || 0;
                  const totalEarnings = p.budgeted_hours ? payRate * p.budgeted_hours : null;
                  const earnedSoFar = payRate * approved;
                  const earningsRemaining = totalEarnings ? totalEarnings - earnedSoFar : null;
                  // Hourly projects: same figures as the statement on My Earnings
                  const statement = p.statement_remaining;

                  return (
                    <tr key={p.id}>
                      <td>
                        <strong>{p.name}</strong>
                        <div style={{ fontSize: 12, color: '#94a3b8' }}>{p.po_number || ''}</div>
                      </td>
                      <td>{p.customer_name}</td>
                      <td style={{ color: p.contact_name ? undefined : '#94a3b8', fontSize: 13 }}>{p.contact_name || '—'}</td>
                      <td>
                        {p.project_type === 'fixed_price' ? (
                          <span style={{ fontSize: 13 }}>${(p.total_payment || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                        ) : p.project_type === 'piece_rate' ? (
                          <span style={{ fontFamily: 'DM Mono, monospace', fontSize: 13 }}>${(payRate || 0).toFixed(2)}/unit</span>
                        ) : payRate > 0 ? (
                          <span style={{ fontFamily: 'DM Mono, monospace', fontSize: 13 }}>${payRate.toFixed(2)}/hr</span>
                        ) : (
                          <span style={{ color: '#94a3b8', fontSize: 13 }}>—</span>
                        )}
                      </td>
                      <td style={{ minWidth: 140 }}>
                        {p.project_type === 'fixed_price' ? (
                          (() => {
                            const remaining = (p.total_payment || 0) - (p.amount_claimed || 0);
                            return p.total_payment ? (
                              <div>
                                <div style={{ fontSize: 15, fontWeight: 600, color: remaining <= 0 ? '#ef4444' : '#10b981' }}>
                                  ${remaining.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                                </div>
                                <div style={{ fontSize: 11, color: '#94a3b8' }}>
                                  ${(p.amount_claimed || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })} of ${p.total_payment.toLocaleString('en-US', { minimumFractionDigits: 2 })} claimed
                                </div>
                              </div>
                            ) : (
                              <span style={{ color: '#64748b', fontSize: 13 }}>Fixed Price</span>
                            );
                          })()
                        ) : statement ? (
                          <StatementRemaining value={statement.hours === null ? null : `${statement.hours.toFixed(1)} hrs`}
                            sub={`${statement.used_hours.toFixed(1)} hrs used`} />
                        ) : p.budgeted_hours ? (
                          <div>
                            <div style={{ fontSize: 15, fontWeight: 600, color: hoursRemaining < 0 ? '#ef4444' : '#10b981' }}>
                              {hoursRemaining >= 0 ? `${hoursRemaining.toFixed(1)} hrs` : `(${Math.abs(hoursRemaining).toFixed(1)}) hrs`}
                            </div>
                            <div style={{ fontSize: 11, color: '#94a3b8' }}>
                              {approved.toFixed(1)} of {p.budgeted_hours.toFixed(1)} hrs used
                            </div>
                          </div>
                        ) : (
                          <span style={{ color: '#94a3b8', fontSize: 13 }}>—</span>
                        )}
                      </td>
                      <td style={{ minWidth: 140 }}>
                        {p.project_type === 'fixed_price' ? (
                          <span style={{ color: '#64748b', fontSize: 13 }}>—</span>
                        ) : statement ? (
                          <StatementRemaining value={statement.pay === null ? null : formatCurrency(statement.pay)}
                            sub="at your straight-time rate" />
                        ) : earningsRemaining !== null ? (
                          <div>
                            <div style={{ fontSize: 15, fontWeight: 600, color: earningsRemaining <= 0 ? '#ef4444' : '#10b981' }}>
                              ${earningsRemaining.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                            </div>
                            <div style={{ fontSize: 11, color: '#94a3b8' }}>
                              ${earnedSoFar.toLocaleString('en-US', { minimumFractionDigits: 2 })} of ${totalEarnings.toLocaleString('en-US', { minimumFractionDigits: 2 })} earned
                            </div>
                          </div>
                        ) : (
                          <span style={{ color: '#94a3b8', fontSize: 13 }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card" style={{ marginTop: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div className="card-title" style={{ marginBottom: 0 }}>Recent Timesheets</div>
          <button className="btn btn-secondary btn-sm" onClick={() => setPage('earnings')}>View Earnings Report</button>
        </div>
        {timesheets.length === 0 ? (
          <div className="empty-state">
            <div>No timesheets yet. <span style={{ color: '#2563eb', cursor: 'pointer' }} onClick={() => setPage('timesheets')}>Create your first one →</span></div>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Week Ending</th><th>Project</th><th>Hours</th><th>Amount</th><th>Status</th></tr></thead>
              <tbody>
                {timesheets.slice(0, 5).map(t => {
                  const amount = (t.project_type === 'fixed_price' || t.project_type === 'piece_rate') ? (t.amount || 0) : (t.total_hours || 0) * (t.pay_rate || 0);
                  return (
                    <tr key={t.id}>
                      <td>{new Date(t.week_ending + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</td>
                      <td>{t.project_name}<br /><span style={{ fontSize: 12, color: '#94a3b8' }}>{t.customer_name}</span></td>
                      <td style={{ fontFamily: 'DM Mono, monospace' }}>{(t.total_hours || 0).toFixed(2)}</td>
                      <td style={{ fontFamily: 'DM Mono, monospace', color: t.status === 'approved' ? '#10b981' : '#64748b' }}>${amount.toFixed(2)}</td>
                      <td><span className={`badge badge-${t.status}`}>{t.status}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
