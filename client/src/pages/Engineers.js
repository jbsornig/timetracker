import React, { useState, useEffect } from 'react';
import { apiFetch } from '../api';
import Modal from '../components/Modal';
import WelcomeEmailButton, { sendWelcomeEmail } from '../components/WelcomeEmailButton';
import DataExportControls from '../components/DataExportControls';
import { getLocalToday } from '../local-date';
import { getNextEngineerId, findEngineerIdOwner } from '../engineer-id';
import { sortUsers, nextSort, DEFAULT_USER_SORT } from '../user-sort';
import SortableHeader from '../components/SortableHeader';
import CurrentBankNumbers from '../components/CurrentBankNumbers';

import { getTaxNameError, describeTaxName, getHistoryFieldLabel, getHistoryValueLabel } from '../tax-name';
function formatPhone(value) {
  const digits = value.replace(/\D/g, '').slice(0, 10);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

const emptyUser = {
  name: '', email: '', password: '', engineer_id: '', role: 'engineer',
  holiday_pay_eligible: false, holiday_pay_rate: '', exclude_from_costs: false,
  address: '', city: '', state: '', zip: '', start_date: '', phone: '', carrier: '',
  tax_id: '',
  company_name: '', tax_name_type: 'person',
  bank_routing: '', bank_account: '', bank_account_type: 'checking',
  bank_routing_2: '', bank_account_2: '', bank_account_type_2: 'checking',
  bank_pct_1: 100, bank_pct_2: 0,
  pay_delay_months: 0,
  hold_december_pay: false,
  active: 1,
  send_welcome: true,
};

export default function Engineers() {
  const [engineers, setEngineers] = useState([]);
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(null);
  const [dataExportEngineer, setDataExportEngineer] = useState(null);
  const [form, setForm] = useState(emptyUser);
  const [admins, setAdmins] = useState([]);
  const [engineerSort, setEngineerSort] = useState(DEFAULT_USER_SORT);
  const [adminSort, setAdminSort] = useState(DEFAULT_USER_SORT);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [selectedEngineer, setSelectedEngineer] = useState(null);
  const [engineerProjects, setEngineerProjects] = useState([]);
  const [projectsError, setProjectsError] = useState('');
  const [profileHistory, setProfileHistory] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [holidays, setHolidays] = useState([]);
  const [emailSelections, setEmailSelections] = useState({});
  const [emailModal, setEmailModal] = useState(false);
  const [emailForm, setEmailForm] = useState({ subject: '', body: '' });
  const [sendingEmail, setSendingEmail] = useState(false);
  const [emailResult, setEmailResult] = useState(null);
  const [showTaxId, setShowTaxId] = useState(false);
  const [revealedTaxId, setRevealedTaxId] = useState('');
  const [bankDetails, setBankDetails] = useState(null);
  const [textModal, setTextModal] = useState(false);
  const [textForm, setTextForm] = useState({ message: '' });
  const [sendingText, setSendingText] = useState(false);
  const [textResult, setTextResult] = useState(null);
  const [showInactive, setShowInactive] = useState(false);

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    try {
      const currentYear = new Date().getFullYear();
      const [users, projs, hols] = await Promise.all([
        apiFetch('/users'),
        apiFetch('/projects'),
        apiFetch(`/holidays?year=${currentYear}`),
      ]);
      setEngineers(users.filter((u) => u.role === 'engineer'));
      setAdmins(users.filter((u) => u.role === 'admin'));
      setProjects(projs);
      setHolidays(hols);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const getProjectCount = (engineerId) => {
    return projects.filter((p) => {
      return false;
    }).length;
  };

  const displayedEngineers = sortUsers(showInactive ? engineers : engineers.filter(e => e.active !== 0), engineerSort);
  const sortedAdmins = sortUsers(admins, adminSort);
  const sortEngineersBy = (key) => setEngineerSort(nextSort(engineerSort, key));
  const sortAdminsBy = (key) => setAdminSort(nextSort(adminSort, key));
  const selectedEngineers = displayedEngineers.filter(e => emailSelections[e.id]);

  const handleSendEmail = async () => {
    if (!emailForm.subject.trim() || !emailForm.body.trim()) {
      setEmailResult({ success: false, error: 'Subject and message are required' });
      return;
    }
    setSendingEmail(true);
    setEmailResult(null);
    try {
      const recipients = selectedEngineers.map(e => ({ email: e.email, name: e.name }));
      const result = await apiFetch('/send-bulk-email', {
        method: 'POST',
        body: { recipients, subject: emailForm.subject, body: emailForm.body },
      });
      setEmailResult({ success: true, count: result.sent });
      setEmailSelections({});
      setEmailForm({ subject: '', body: '' });
      setTimeout(() => setEmailModal(false), 2000);
    } catch (e) {
      setEmailResult({ success: false, error: e.message });
    } finally {
      setSendingEmail(false);
    }
  };

  const handleSendText = async () => {
    if (!textForm.message.trim()) {
      setTextResult({ success: false, error: 'Message is required' });
      return;
    }
    setSendingText(true);
    setTextResult(null);
    try {
      const recipients = selectedEngineers.map(e => ({ name: e.name, phone: e.phone, carrier: e.carrier }));
      const noPhone = recipients.filter(r => !r.phone || !r.carrier);
      if (noPhone.length === recipients.length) {
        setTextResult({ success: false, error: 'None of the selected engineers have a phone and carrier set' });
        setSendingText(false);
        return;
      }
      const result = await apiFetch('/send-bulk-text', {
        method: 'POST',
        body: { recipients, message: textForm.message },
      });
      const msg = `Sent to ${result.sent} engineer(s).` +
        (result.errors?.length ? ` Skipped: ${result.errors.join(', ')}` : '');
      setTextResult({ success: true, message: msg });
      setTextForm({ message: '' });
      setTimeout(() => setTextModal(false), 3000);
    } catch (e) {
      setTextResult({ success: false, error: e.message });
    } finally {
      setSendingText(false);
    }
  };

  // New engineers get the next free ENG-nnn filled in; it can still be changed before saving.
  const withSuggestedEngineerId = (nextForm) => (
    modal !== 'edit' && nextForm.role === 'engineer' && !nextForm.engineer_id
      ? { ...nextForm, engineer_id: getNextEngineerId([...engineers, ...admins]) }
      : nextForm
  );

  const openAdd = (role = 'engineer') => {
    setForm(withSuggestedEngineerId({ ...emptyUser, role }));
    setError('');
    setModal('add');
  };

  const openEdit = (user) => {
    setForm({
      ...user,
      password: '',
      holiday_pay_eligible: user.holiday_pay_eligible === 1,
      holiday_pay_rate: user.holiday_pay_rate || '',
      exclude_from_costs: user.exclude_from_costs === 1,
      bank_routing: '', // Don't populate - will be masked display
      bank_account: '', // Don't populate - will be masked display
      bank_account_type: user.bank_account_type || 'checking',
      bank_routing_2: '', // Don't populate - will be masked display
      bank_account_2: '', // Don't populate - will be masked display
      bank_account_type_2: user.bank_account_type_2 || 'checking',
      bank_pct_1: user.bank_pct_1 ?? 100,
      bank_pct_2: user.bank_pct_2 ?? 0,
      pay_delay_months: user.pay_delay_months || 0,
      hold_december_pay: user.hold_december_pay === 1,
      address: user.address || '',
      city: user.city || '',
      state: user.state || '',
      zip: user.zip || '',
      start_date: user.start_date || '',
      phone: user.phone ? formatPhone(user.phone) : '',
      carrier: user.carrier || '',
      company_name: user.company_name || '',
      tax_name_type: user.tax_name_type || 'person',
      active: user.active ?? 1,
    });
    setError('');
    setProfileHistory([]);
    setShowHistory(false);
    setShowTaxId(false);
    setRevealedTaxId('');
    setBankDetails(null);
    setModal('edit');
  };

  // Full bank numbers, only while they belong to the user being edited
  const shownBank = bankDetails && bankDetails.user_id === form.id ? bankDetails : null;

  const toggleBankDetails = async () => {
    if (shownBank) { setBankDetails(null); return; }
    setError('');
    try {
      setBankDetails(await apiFetch(`/users/${form.id}/bank-details/view`, { method: 'POST' }));
      setShowHistory(false); // reopening it loads the new "viewed" record
    } catch (e) {
      setError(`Could not show the bank numbers: ${e.message}`);
    }
  };

  const openProjects = async (engineer) => {
    setSelectedEngineer(engineer);
    setProjectsError('');
    try {
      const [allProjects, assignments] = await Promise.all([apiFetch('/projects'), apiFetch('/engineer-projects')]);
      const mine = assignments.filter((a) => a.user_id === engineer.id);
      const assignedProjects = mine
        .map((a) => {
          const proj = allProjects.find((p) => p.id === a.project_id);
          return proj ? { ...proj, pay_rate: a.pay_rate, bill_rate: a.bill_rate } : null;
        })
        .filter(Boolean);
      setEngineerProjects(assignedProjects);
    } catch (e) {
      setEngineerProjects([]);
      setProjectsError(`Couldn't load this engineer's projects: ${e.message}. Close this window and try again.`);
    }
    setModal('projects');
  };

  // Warns when the Engineer ID is already someone else's. Only asks when the ID is new
  // or changed, so saving an existing person with an old duplicate doesn't nag every time.
  const confirmEngineerIdNotDuplicate = () => {
    if (form.role !== 'engineer' || !form.engineer_id) return true;
    const editingId = modal === 'edit' ? form.id : null;
    const savedId = editingId ? [...engineers, ...admins].find((u) => u.id === editingId)?.engineer_id : null;
    if (savedId && savedId.trim().toUpperCase() === form.engineer_id.trim().toUpperCase()) return true;
    const owner = findEngineerIdOwner([...engineers, ...admins], form.engineer_id, editingId);
    if (!owner) return true;
    return window.confirm(
      `${form.engineer_id.trim()} is already used by ${owner.name}.\n\n` +
      `Next free number is ${getNextEngineerId([...engineers, ...admins])}.\n\nSave with the duplicate anyway?`
    );
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.name.trim() || !form.email.trim()) {
      setError('Name and email are required');
      return;
    }
    if (modal === 'add' && !form.password && !form.send_welcome) {
      setError('Enter a password, or tick "Email a welcome message" so they can set their own');
      return;
    }
    const taxNameError = form.role === 'engineer' ? getTaxNameError(form) : '';
    if (taxNameError) {
      setError(taxNameError);
      return;
    }
    if (!confirmEngineerIdNotDuplicate()) return;
    setSaving(true);
    setError('');
    try {
      const body = {
        name: form.name,
        email: form.email,
        role: form.role,
        engineer_id: form.role === 'engineer' ? (form.engineer_id || null) : null,
        holiday_pay_eligible: form.role === 'engineer' ? (form.holiday_pay_eligible ? 1 : 0) : 0,
        holiday_pay_rate: form.role === 'engineer' ? (parseFloat(form.holiday_pay_rate) || 0) : 0,
        exclude_from_costs: form.exclude_from_costs ? 1 : 0,
        bank_account_type: form.role === 'engineer' ? form.bank_account_type : null,
        bank_account_type_2: form.role === 'engineer' ? form.bank_account_type_2 : null,
        bank_pct_1: form.role === 'engineer' ? (parseInt(form.bank_pct_1) || 100) : 100,
        bank_pct_2: form.role === 'engineer' ? (parseInt(form.bank_pct_2) || 0) : 0,
        pay_delay_months: form.role === 'engineer' ? (parseInt(form.pay_delay_months) || 0) : 0,
        hold_december_pay: form.role === 'engineer' && form.hold_december_pay ? 1 : 0,
        address: form.address || '',
        city: form.city || '',
        state: form.state || '',
        zip: form.zip || '',
        start_date: form.start_date || '',
        phone: form.phone || '',
        carrier: form.carrier || '',
        active: form.active ? 1 : 0,
      };
      if (form.tax_id) body.tax_id = form.tax_id;
      if (form.role === 'engineer') {
        body.company_name = form.company_name || '';
        body.tax_name_type = form.tax_name_type || 'person';
      }
      // Only include banking info if provided (don't overwrite with empty)
      if (form.bank_routing) body.bank_routing = form.bank_routing;
      if (form.bank_account) body.bank_account = form.bank_account;
      if (form.bank_routing_2) body.bank_routing_2 = form.bank_routing_2;
      if (form.bank_account_2) body.bank_account_2 = form.bank_account_2;
      if (form.password) {
        body.password = form.password;
      }
      if (modal === 'add') {
        const created = await apiFetch('/users', { method: 'POST', body });
        if (form.send_welcome) {
          try {
            await sendWelcomeEmail(created.id);
            window.alert(`Saved. A welcome email is on its way to ${form.email}.`);
          } catch (welcomeError) {
            window.alert(`Saved, but the welcome email was not sent: ${welcomeError.message}
Use the Welcome Email button to try again.`);
          }
        }
      } else {
        await apiFetch(`/users/${form.id}`, { method: 'PUT', body });
      }
      await loadData();
      setModal(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Are you sure you want to delete this engineer?')) return;
    try {
      await apiFetch(`/users/${id}`, { method: 'DELETE' });
      await loadData();
    } catch (e) {
      alert('Cannot delete: ' + e.message);
    }
  };

  if (loading) return <div style={{ padding: 40, color: '#94a3b8' }}>Loading...</div>;

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="page-title">Users</div>
          <div className="page-subtitle">Manage admin and engineer accounts</div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-secondary" onClick={() => {
            const token = localStorage.getItem('tt_token');
            fetch('/api/users/export-csv', { headers: { 'Authorization': 'Bearer ' + token } })
              .then(r => r.blob())
              .then(blob => {
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `UTech_Users_Export_${getLocalToday()}.csv`;
                a.click();
                URL.revokeObjectURL(url);
              });
          }}>Export CSV</button>
          <button className="btn btn-secondary" onClick={() => openAdd('admin')}>+ Add Admin</button>
          <button className="btn btn-primary" onClick={() => openAdd('engineer')}>+ Add Engineer</button>
        </div>
      </div>

      {/* Admin Users Section */}
      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-title">Administrators</div>
        {admins.length === 0 ? (
          <div className="empty-state">
            <p>No admin users.</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <SortableHeader label="Name" sortKey="name" sort={adminSort} onSort={sortAdminsBy} />
                  <SortableHeader label="Email" sortKey="email" sort={adminSort} onSort={sortAdminsBy} />
                  <SortableHeader label="Last Login" sortKey="last_login" sort={adminSort} onSort={sortAdminsBy} />
                  <th style={{ width: 180 }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {sortedAdmins.map((admin) => (
                  <tr key={admin.id}>
                    <td><strong>{admin.name}</strong></td>
                    <td>{admin.email}</td>
                    <td style={{ fontSize: 13, color: admin.last_login ? 'inherit' : '#94a3b8' }}>
                      {admin.last_login ? new Date(admin.last_login + 'Z').toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit'
                      }) : 'Never'}
                    </td>
                    <td>
                      <button className="btn btn-secondary btn-sm" onClick={() => openEdit(admin)} style={{ marginRight: 8 }}>Edit</button>
                      <WelcomeEmailButton user={admin} style={{ marginRight: 8 }} />
                      {admins.length > 1 && (
                        <button className="btn btn-danger btn-sm" onClick={() => handleDelete(admin.id)}>Delete</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Engineers Section */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div className="card-title" style={{ margin: 0 }}>Engineers</div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, color: '#64748b', cursor: 'pointer' }}>
              <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} style={{ width: 14, height: 14 }} />
              Show Inactive
            </label>
          </div>
          {selectedEngineers.length > 0 && (
            <div style={{ display: 'flex', gap: 4 }}>
              <button className="btn btn-primary btn-sm" onClick={() => { setEmailResult(null); setEmailModal(true); }}>
                Email {selectedEngineers.length} Engineer{selectedEngineers.length !== 1 ? 's' : ''}
              </button>
              <button className="btn btn-sm" style={{ background: '#065f46', color: 'white' }} onClick={() => { setTextResult(null); setTextModal(true); }}>
                Text {selectedEngineers.length} Engineer{selectedEngineers.length !== 1 ? 's' : ''}
              </button>
            </div>
          )}
        </div>
        {displayedEngineers.length === 0 ? (
          <div className="empty-state">
            <h3>{showInactive ? 'No engineers yet' : 'No active engineers'}</h3>
            <p>{showInactive ? 'Add your first engineer to get started.' : 'Toggle "Show Inactive" to see inactive engineers.'}</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 30 }}>
                    <input type="checkbox"
                      checked={displayedEngineers.length > 0 && displayedEngineers.every(e => emailSelections[e.id])}
                      onChange={(e) => {
                        const next = {};
                        if (e.target.checked) displayedEngineers.forEach(eng => { next[eng.id] = true; });
                        setEmailSelections(next);
                      }}
                      style={{ width: 14, height: 14 }}
                    />
                  </th>
                  <SortableHeader label="Name" sortKey="name" sort={engineerSort} onSort={sortEngineersBy} />
                  <SortableHeader label="Email" sortKey="email" sort={engineerSort} onSort={sortEngineersBy} />
                  <SortableHeader label="Engineer ID" sortKey="engineer_id" sort={engineerSort} onSort={sortEngineersBy} />
                  <SortableHeader label="Bank" sortKey="bank" sort={engineerSort} onSort={sortEngineersBy} />
                  <SortableHeader label="Holiday Pay" sortKey="holiday_pay" sort={engineerSort} onSort={sortEngineersBy} />
                  <SortableHeader label="Last Login" sortKey="last_login" sort={engineerSort} onSort={sortEngineersBy} />
                  <th>Projects</th>
                  <th style={{ width: 180 }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {displayedEngineers.map((eng) => (
                  <tr key={eng.id} style={eng.active === 0 ? { opacity: 0.6 } : undefined}>
                    <td>
                      <input type="checkbox"
                        checked={!!emailSelections[eng.id]}
                        onChange={(e) => setEmailSelections({ ...emailSelections, [eng.id]: e.target.checked })}
                        style={{ width: 14, height: 14 }}
                      />
                    </td>
                    <td>
                      <strong>{eng.name}</strong>
                      {eng.company_name && (
                        <div style={{ fontSize: 11, color: '#64748b' }}>
                          {eng.company_name}{eng.tax_name_type === 'company' ? ' · 1099 to company' : ''}
                        </div>
                      )}
                      {eng.active === 0 && (
                        <span style={{ marginLeft: 6, fontSize: 10, background: '#fee2e2', color: '#991b1b', padding: '1px 5px', borderRadius: 4 }}>
                          Inactive
                        </span>
                      )}
                      {eng.pay_delay_months > 0 && (
                        <span style={{ marginLeft: 6, fontSize: 10, background: '#dbeafe', color: '#1e40af', padding: '1px 5px', borderRadius: 4 }}>
                          {eng.pay_delay_months}mo delay
                        </span>
                      )}
                      {eng.hold_december_pay === 1 && (
                        <span style={{ marginLeft: 6, fontSize: 10, background: '#ede9fe', color: '#5b21b6', padding: '1px 5px', borderRadius: 4 }}>
                          Dec paid in Jan
                        </span>
                      )}
                    </td>
                    <td>{eng.email}</td>
                    <td style={{ fontFamily: 'DM Mono, monospace', fontSize: 13 }}>{eng.engineer_id || '—'}</td>
                    <td>
                      {eng.has_banking ? (
                        <div>
                          <span style={{ color: 'var(--success)', fontSize: 13 }} title={`Routing: ${eng.bank_routing_masked}\nAccount: ${eng.bank_account_masked}`}>
                            ✓ {eng.bank_account_masked}
                          </span>
                          {eng.has_split && (
                            <div style={{ fontSize: 11, color: '#64748b' }}>
                              Split: {eng.bank_pct_1}% / {eng.bank_pct_2}%
                            </div>
                          )}
                        </div>
                      ) : (
                        <span style={{ color: '#f59e0b', fontSize: 13 }}>Not set</span>
                      )}
                    </td>
                    <td>
                      {eng.holiday_pay_eligible ? (
                        <span style={{ color: 'var(--success)', fontWeight: 500 }}>
                          ${(eng.holiday_pay_rate || 0).toFixed(2)}/hr
                        </span>
                      ) : (
                        <span style={{ color: '#94a3b8' }}>—</span>
                      )}
                    </td>
                    <td style={{ fontSize: 13, color: eng.last_login ? 'inherit' : '#94a3b8' }}>
                      {eng.last_login ? new Date(eng.last_login + 'Z').toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit'
                      }) : 'Never'}
                    </td>
                    <td>
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => openProjects(eng)}
                        style={{ textDecoration: 'underline', color: 'var(--blue)' }}
                      >
                        View Projects
                      </button>
                    </td>
                    <td>
                      <button className="btn btn-secondary btn-sm" onClick={() => openEdit(eng)} style={{ marginRight: 8 }}>Edit</button>
                      <button className="btn btn-secondary btn-sm" onClick={() => setDataExportEngineer(eng)} style={{ marginRight: 8 }}>Data</button>
                      <WelcomeEmailButton user={eng} style={{ marginRight: 8 }} />
                      <button className="btn btn-danger btn-sm" onClick={() => handleDelete(eng.id)}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {(modal === 'add' || modal === 'edit') && (
        <Modal
          title={modal === 'add' ? `Add ${form.role === 'admin' ? 'Admin' : 'Engineer'}` : `Edit ${form.role === 'admin' ? 'Admin' : 'Engineer'}`}
          onClose={() => setModal(null)}
          footer={
            <>
              {modal === 'edit' && <WelcomeEmailButton user={[...engineers, ...admins].find(u => u.id === form.id) || form} className="btn btn-secondary" style={{ marginRight: 'auto' }} />}
              <button className="btn btn-secondary" onClick={() => setModal(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleSubmit} disabled={saving}>
                {saving ? 'Saving...' : 'Save'}
              </button>
            </>
          }
        >
          <form onSubmit={handleSubmit}>
            {error && <div className="alert alert-error">{error}</div>}
            <div className="form-group">
              <label className="form-label">Role</label>
              <select
                className="form-select"
                value={form.role}
                onChange={(e) => setForm(withSuggestedEngineerId({ ...form, role: e.target.value }))}
              >
                <option value="engineer">Engineer</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Full Name *</label>
              <input
                className="form-input"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="John Smith"
              />
            </div>
            <div className="form-group">
              <label className="form-label">Email *</label>
              <input
                className="form-input"
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="john@company.com"
              />
            </div>
            <div className="form-group">
              {modal === 'add' && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 8, fontSize: 14 }}>
                  <input type="checkbox" checked={form.send_welcome} onChange={(e) => setForm({ ...form, send_welcome: e.target.checked })} style={{ width: 18, height: 18 }} />
                  <span>Email a welcome message with a link to set their own password</span>
                </label>
              )}
              <label className="form-label">{modal === 'add' ? (form.send_welcome ? 'Password (optional)' : 'Password *') : 'Password (leave blank to keep current)'}</label>
              <input
                className="form-input"
                type="password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder={modal === 'add' ? (form.send_welcome ? 'Leave blank - they set it from the email' : 'Enter password') : 'Leave blank to keep current'}
              />
            </div>
            {form.role === 'engineer' && (
              <>
                <div className="form-group">
                  <label className="form-label">Engineer ID</label>
                  <input
                    className="form-input"
                    value={form.engineer_id}
                    onChange={(e) => setForm({ ...form, engineer_id: e.target.value })}
                    placeholder="ENG-001"
                  />
                  <div className="form-hint">
                    {modal === 'add' ? 'Next free number filled in. Change it if you need to.' : 'Optional identifier for timesheets'}
                  </div>
                </div>
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, marginTop: 16 }}>
                  <div style={{ fontWeight: 600, marginBottom: 12 }}>Tax Information</div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="company-name">Company Name</label>
                    <input
                      id="company-name"
                      className="form-input"
                      value={form.company_name}
                      onChange={(e) => setForm({ ...form, company_name: e.target.value, tax_name_type: e.target.value.trim() ? form.tax_name_type : 'person' })}
                      placeholder="Leave blank if they work under their own name"
                    />
                  </div>
                  <div className="form-group">
                    <span className="form-label">1099 Name</span>
                    <div style={{ display: 'flex', gap: 16 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                        <input type="radio" name="tax-name-type" value="person" checked={form.tax_name_type !== 'company'} onChange={() => setForm({ ...form, tax_name_type: 'person' })} />
                        Person
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: form.company_name.trim() ? 'pointer' : 'not-allowed', color: form.company_name.trim() ? undefined : '#94a3b8' }}>
                        <input type="radio" name="tax-name-type" value="company" disabled={!form.company_name.trim()} checked={form.tax_name_type === 'company'} onChange={() => setForm({ ...form, tax_name_type: 'company' })} />
                        Company
                      </label>
                    </div>
                    {(() => {
                      const names = describeTaxName(form);
                      return names.first ? (
                        <div className="form-hint">
                          1099 filed as <strong>{names.first}</strong>{names.second ? <> (second line: {names.second})</> : null}.
                          {' '}Use the name on line 1 of their W-9; it must match the SSN or EIN below.
                        </div>
                      ) : null;
                    })()}
                  </div>
                  <div className="form-group">
                    <label className="form-label">SSN or EIN</label>
                    {modal === 'edit' && engineers.find(e => e.id === form.id)?.has_tax_id && !form.tax_id && (
                      <div style={{ fontSize: 12, color: '#64748b', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                        Current: {showTaxId ? revealedTaxId : engineers.find(e => e.id === form.id)?.tax_id_masked}
                        <button type="button" className="btn btn-ghost btn-sm" style={{ fontSize: 11, padding: '2px 8px' }} onClick={async () => {
                          if (showTaxId) { setShowTaxId(false); return; }
                          try {
                            const data = await apiFetch(`/users/${form.id}/tax-id`);
                            setRevealedTaxId(data.tax_id);
                            setShowTaxId(true);
                          } catch (e) { setError('Could not reveal Tax ID'); }
                        }}>{showTaxId ? 'Hide' : 'Reveal'}</button>
                      </div>
                    )}
                    <input
                      className="form-input"
                      value={form.tax_id}
                      onChange={(e) => setForm({ ...form, tax_id: e.target.value })}
                      placeholder={modal === 'edit' && engineers.find(e => e.id === form.id)?.has_tax_id ? 'Leave blank to keep current' : '123-45-6789 or 12-3456789'}
                    />
                    <div className="form-hint">Encrypted at rest. Only visible to admins. Used for 1099 reporting.</div>
                  </div>
                </div>
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, marginTop: 16 }}>
                  <div style={{ fontWeight: 600, marginBottom: 12 }}>Contact, Address & Start Date</div>
                  <div style={{ display: 'flex', gap: 12 }}>
                    <div className="form-group" style={{ flex: 1 }}>
                      <label className="form-label">Cell Phone</label>
                      <input className="form-input" value={form.phone} onChange={(e) => setForm({ ...form, phone: formatPhone(e.target.value) })} placeholder="(555) 123-4567" />
                    </div>
                    <div className="form-group" style={{ flex: 1 }}>
                      <label className="form-label">Carrier</label>
                      <select className="form-select" value={form.carrier} onChange={(e) => setForm({ ...form, carrier: e.target.value })}>
                        <option value="">Select Carrier</option>
                        <option value="verizon">Verizon</option>
                        <option value="att">AT&T</option>
                        <option value="tmobile">T-Mobile</option>
                        <option value="sprint">Sprint</option>
                        <option value="uscellular">US Cellular</option>
                        <option value="boost">Boost Mobile</option>
                        <option value="cricket">Cricket</option>
                        <option value="metro">Metro by T-Mobile</option>
                        <option value="googlefi">Google Fi</option>
                        <option value="mint">Mint Mobile</option>
                        <option value="visible">Visible</option>
                        <option value="xfinity">Xfinity Mobile</option>
                        <option value="spectrum">Spectrum Mobile</option>
                      </select>
                    </div>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Street Address</label>
                    <input className="form-input" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="123 Main St" />
                  </div>
                  <div style={{ display: 'flex', gap: 12 }}>
                    <div className="form-group" style={{ flex: 2 }}>
                      <label className="form-label">City</label>
                      <input className="form-input" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} placeholder="Detroit" />
                    </div>
                    <div className="form-group" style={{ flex: 1 }}>
                      <label className="form-label">State</label>
                      <input className="form-input" value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })} placeholder="MI" maxLength={2} />
                    </div>
                    <div className="form-group" style={{ flex: 1 }}>
                      <label className="form-label">Zip</label>
                      <input className="form-input" value={form.zip} onChange={(e) => setForm({ ...form, zip: e.target.value })} placeholder="48201" maxLength={10} />
                    </div>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Start Date</label>
                    <input className="form-input" type="date" value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })} />
                    <div className="form-hint">Date the engineer started working for you</div>
                  </div>
                </div>
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, marginTop: 16 }}>
                  <div className="form-group">
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={!!form.exclude_from_costs}
                        onChange={(e) => setForm({ ...form, exclude_from_costs: e.target.checked })}
                        style={{ width: 18, height: 18 }}
                      />
                      <span>Owner &mdash; exclude from business costs</span>
                    </label>
                    <div className="form-hint">This person's pay is left out of engineer costs and payments on the Customer Revenue report</div>
                  </div>
                </div>
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, marginTop: 16 }}>
                  <div style={{ fontWeight: 600, marginBottom: 12 }}>Holiday Pay Settings</div>
                  <div className="form-group">
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={form.holiday_pay_eligible}
                        onChange={(e) => setForm({ ...form, holiday_pay_eligible: e.target.checked })}
                        style={{ width: 18, height: 18 }}
                      />
                      <span>Eligible for Holiday Pay</span>
                    </label>
                  </div>
                  {form.holiday_pay_eligible && (
                    <>
                      <div className="form-group">
                        <label className="form-label">Holiday Pay Rate ($/hr)</label>
                        <input
                          className="form-input"
                          type="number"
                          step="0.01"
                          min="0"
                          value={form.holiday_pay_rate}
                          onChange={(e) => setForm({ ...form, holiday_pay_rate: e.target.value })}
                          placeholder="0.00"
                        />
                        <div className="form-hint">Rate paid per holiday hour</div>
                      </div>
                      {holidays.length > 0 && (
                        <div style={{ background: '#f8fafc', borderRadius: 8, padding: '12px 16px', marginTop: 8 }}>
                          <div style={{ fontSize: 12, fontWeight: 600, color: '#64748b', marginBottom: 8 }}>
                            {new Date().getFullYear()} Holidays ({holidays.length})
                          </div>
                          {holidays.sort((a, b) => a.date.localeCompare(b.date)).map(h => (
                            <div key={h.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0', fontSize: 13 }}>
                              <span style={{ color: '#1e293b' }}>{h.name}</span>
                              <span style={{ color: '#64748b' }}>
                                {new Date(h.date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · {h.hours || 8}h
                              </span>
                            </div>
                          ))}
                          {form.holiday_pay_rate && (
                            <div style={{ borderTop: '1px solid #e2e8f0', marginTop: 8, paddingTop: 8, fontSize: 12, color: '#64748b' }}>
                              Est. annual holiday pay: <strong style={{ color: '#1e293b' }}>
                                ${(holidays.reduce((sum, h) => sum + (h.hours || 8), 0) * parseFloat(form.holiday_pay_rate || 0)).toFixed(2)}
                              </strong>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, marginTop: 16 }}>
                  <div style={{ fontWeight: 600, marginBottom: 12 }}>Pay Schedule</div>
                  <div className="form-group">
                    <label className="form-label">Pay Delay</label>
                    <select
                      className="form-input"
                      value={form.pay_delay_months}
                      onChange={(e) => setForm({ ...form, pay_delay_months: parseInt(e.target.value) })}
                    >
                      <option value={0}>Paid current month (no delay)</option>
                      <option value={1}>Paid 1 month behind</option>
                      <option value={2}>Paid 2 months behind</option>
                    </select>
                    <div className="form-hint">Engineers paid behind will show previous month's work in payroll</div>
                  </div>
                  <div className="form-group">
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={!!form.hold_december_pay}
                        onChange={(e) => setForm({ ...form, hold_december_pay: e.target.checked })}
                        style={{ width: 18, height: 18 }}
                      />
                      <span>Hold December pay until January</span>
                    </label>
                    <div className="form-hint">Keeps this engineer at 12 payments per calendar year. The December payroll and ACH file leave them out; the January payroll pays their December hours.</div>
                  </div>
                </div>
                {modal === 'edit' && (
                  <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, marginTop: 16 }}>
                    <div style={{ fontWeight: 600, marginBottom: 12 }}>Account Status</div>
                    <div className="form-group">
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={!!form.active}
                          onChange={(e) => setForm({ ...form, active: e.target.checked ? 1 : 0 })}
                          style={{ width: 16, height: 16 }}
                        />
                        <span style={{ fontWeight: 500 }}>Active</span>
                      </label>
                      <div className="form-hint">
                        {form.active ? 'Engineer can log in and appears in assignment dropdowns' : 'Engineer cannot log in and is hidden from dropdowns. Historical data is preserved.'}
                      </div>
                    </div>
                  </div>
                )}
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, marginTop: 16 }}>
                  <div style={{ fontWeight: 600, marginBottom: 12 }}>Direct Deposit / ACH</div>

                  {/* Primary Account */}
                  <div style={{ background: 'var(--surface2)', padding: 12, borderRadius: 8, marginBottom: 12 }}>
                    <div style={{ fontWeight: 500, marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>Primary Account</span>
                      <span style={{ fontSize: 13, color: '#64748b' }}>{form.bank_pct_1}%</span>
                    </div>
                    {modal === 'edit' && engineers.find(e => e.id === form.id)?.has_banking && (
                      <CurrentBankNumbers
                        routing={shownBank?.bank_routing || engineers.find(e => e.id === form.id)?.bank_routing_masked}
                        account={shownBank?.bank_account || engineers.find(e => e.id === form.id)?.bank_account_masked}
                        isShown={!!shownBank}
                        onToggle={toggleBankDetails}
                      />
                    )}
                    <div className="form-row">
                      <div className="form-group" style={{ flex: 1, marginBottom: 8 }}>
                        <label className="form-label">Routing Number</label>
                        <input
                          className="form-input"
                          value={form.bank_routing}
                          onChange={(e) => setForm({ ...form, bank_routing: e.target.value.replace(/\D/g, '').slice(0, 9) })}
                          placeholder="9 digits"
                          maxLength={9}
                        />
                      </div>
                      <div className="form-group" style={{ flex: 1, marginBottom: 8 }}>
                        <label className="form-label">Account Number</label>
                        <input
                          className="form-input"
                          value={form.bank_account}
                          onChange={(e) => setForm({ ...form, bank_account: e.target.value.replace(/\D/g, '').slice(0, 17) })}
                          placeholder="Up to 17 digits"
                          maxLength={17}
                        />
                      </div>
                      <div className="form-group" style={{ flex: 0.6, marginBottom: 8 }}>
                        <label className="form-label">Type</label>
                        <select
                          className="form-select"
                          value={form.bank_account_type}
                          onChange={(e) => setForm({ ...form, bank_account_type: e.target.value })}
                        >
                          <option value="checking">Checking</option>
                          <option value="savings">Savings</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Split Deposit Toggle */}
                  <div className="form-group">
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={form.bank_pct_2 > 0}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setForm({ ...form, bank_pct_1: 80, bank_pct_2: 20 });
                          } else {
                            setForm({ ...form, bank_pct_1: 100, bank_pct_2: 0, bank_routing_2: '', bank_account_2: '' });
                          }
                        }}
                        style={{ width: 18, height: 18 }}
                      />
                      <span>Split deposit to a second account</span>
                    </label>
                  </div>

                  {/* Secondary Account (if split enabled) */}
                  {form.bank_pct_2 > 0 && (
                    <>
                      <div style={{ background: 'var(--surface2)', padding: 12, borderRadius: 8, marginBottom: 12 }}>
                        <div style={{ fontWeight: 500, marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span>Secondary Account</span>
                          <span style={{ fontSize: 13, color: '#64748b' }}>{form.bank_pct_2}%</span>
                        </div>
                        {modal === 'edit' && engineers.find(e => e.id === form.id)?.has_split && (
                          <CurrentBankNumbers
                            routing={shownBank?.bank_routing_2 || engineers.find(e => e.id === form.id)?.bank_routing_2_masked}
                            account={shownBank?.bank_account_2 || engineers.find(e => e.id === form.id)?.bank_account_2_masked}
                            isShown={!!shownBank}
                            onToggle={toggleBankDetails}
                          />
                        )}
                        <div className="form-row">
                          <div className="form-group" style={{ flex: 1, marginBottom: 8 }}>
                            <label className="form-label">Routing Number</label>
                            <input
                              className="form-input"
                              value={form.bank_routing_2}
                              onChange={(e) => setForm({ ...form, bank_routing_2: e.target.value.replace(/\D/g, '').slice(0, 9) })}
                              placeholder="9 digits"
                              maxLength={9}
                            />
                          </div>
                          <div className="form-group" style={{ flex: 1, marginBottom: 8 }}>
                            <label className="form-label">Account Number</label>
                            <input
                              className="form-input"
                              value={form.bank_account_2}
                              onChange={(e) => setForm({ ...form, bank_account_2: e.target.value.replace(/\D/g, '').slice(0, 17) })}
                              placeholder="Up to 17 digits"
                              maxLength={17}
                            />
                          </div>
                          <div className="form-group" style={{ flex: 0.6, marginBottom: 8 }}>
                            <label className="form-label">Type</label>
                            <select
                              className="form-select"
                              value={form.bank_account_type_2}
                              onChange={(e) => setForm({ ...form, bank_account_type_2: e.target.value })}
                            >
                              <option value="checking">Checking</option>
                              <option value="savings">Savings</option>
                            </select>
                          </div>
                        </div>
                      </div>

                      {/* Split Percentage Slider */}
                      <div className="form-group">
                        <label className="form-label">Split Percentage</label>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <span style={{ fontSize: 13, minWidth: 70 }}>Primary: {form.bank_pct_1}%</span>
                          <input
                            type="range"
                            min="10"
                            max="90"
                            step="5"
                            value={form.bank_pct_1}
                            onChange={(e) => {
                              const pct1 = parseInt(e.target.value);
                              setForm({ ...form, bank_pct_1: pct1, bank_pct_2: 100 - pct1 });
                            }}
                            style={{ flex: 1 }}
                          />
                          <span style={{ fontSize: 13, minWidth: 80 }}>Secondary: {form.bank_pct_2}%</span>
                        </div>
                      </div>
                    </>
                  )}

                  <div className="form-hint" style={{ marginTop: 8 }}>
                    Leave fields blank to keep existing values when editing.
                  </div>
                </div>
              </>
            )}
            {modal === 'edit' && (
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, marginTop: 16 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={async () => {
                    if (!showHistory) {
                      try {
                        const data = await apiFetch(`/users/${form.id}/profile-history`);
                        setProfileHistory(data);
                      } catch (e) { setProfileHistory([]); }
                    }
                    setShowHistory(!showHistory);
                  }}
                >
                  {showHistory ? 'Hide' : 'Show'} Profile Change History
                </button>
                {showHistory && (
                  <div style={{ marginTop: 12 }}>
                    {profileHistory.length === 0 ? (
                      <div style={{ color: '#94a3b8', fontSize: 13, fontStyle: 'italic' }}>No profile changes recorded.</div>
                    ) : (
                      <div className="table-wrap">
                        <table style={{ fontSize: 12 }}>
                          <thead>
                            <tr>
                              <th>Date</th>
                              <th>Field</th>
                              <th>Old Value</th>
                              <th>New Value</th>
                              <th>Changed By</th>
                            </tr>
                          </thead>
                          <tbody>
                            {profileHistory.map(h => (
                              <tr key={h.id}>
                                <td style={{ whiteSpace: 'nowrap' }}>{new Date(h.changed_at + 'Z').toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                                <td style={{ fontWeight: 600, textTransform: 'capitalize' }}>{getHistoryFieldLabel(h.field_name)}</td>
                                <td style={{ color: h.old_value ? '#64748b' : '#94a3b8' }}>{getHistoryValueLabel(h.field_name, h.old_value) || '(empty)'}</td>
                                <td style={{ color: h.new_value ? '#1e40af' : '#dc2626', fontWeight: 500 }}>{getHistoryValueLabel(h.field_name, h.new_value) || '(cleared)'}</td>
                                <td><span style={{ padding: '1px 6px', borderRadius: 3, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', background: h.changed_by === 'admin' ? '#dbeafe' : '#fef3c7', color: h.changed_by === 'admin' ? '#1e40af' : '#92400e' }}>{h.changed_by}</span></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </form>
        </Modal>
      )}

      {modal === 'projects' && selectedEngineer && (
        <Modal
          title={`Projects - ${selectedEngineer.name}`}
          onClose={() => setModal(null)}
          footer={<button className="btn btn-secondary" onClick={() => setModal(null)}>Close</button>}
        >
          {projectsError ? (
            <div className="alert alert-error">{projectsError}</div>
          ) : engineerProjects.length === 0 ? (
            <div className="empty-state">
              <h3>No project assignments</h3>
              <p>Assign this engineer to projects from the Projects page.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Project</th>
                    <th>Customer</th>
                    <th>Pay Rate</th>
                    <th>Bill Rate</th>
                  </tr>
                </thead>
                <tbody>
                  {engineerProjects.map((proj) => (
                    <tr key={proj.id}>
                      <td><strong>{proj.name}</strong><br /><span style={{ fontSize: 12, color: '#94a3b8' }}>{proj.po_number || ''}</span></td>
                      <td>{proj.customer_name}</td>
                      <td>${proj.pay_rate?.toFixed(2) || '0.00'}/hr</td>
                      <td>${proj.bill_rate?.toFixed(2) || '0.00'}/hr</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Modal>
      )}
      {emailModal && (
        <Modal
          title={`Send Email to ${selectedEngineers.length} Engineer${selectedEngineers.length !== 1 ? 's' : ''}`}
          onClose={() => setEmailModal(false)}
          footer={
            <>
              <button className="btn btn-secondary" onClick={() => setEmailModal(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleSendEmail} disabled={sendingEmail}>
                {sendingEmail ? 'Sending...' : 'Send Email'}
              </button>
            </>
          }
        >
          {emailResult && (
            <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 6, fontSize: 13, background: emailResult.success ? '#dcfce7' : '#fef2f2', color: emailResult.success ? '#16a34a' : '#dc2626' }}>
              {emailResult.success ? `Sent to ${emailResult.count} engineer(s) successfully.` : `Error: ${emailResult.error}`}
            </div>
          )}
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 12, color: '#64748b', marginBottom: 4 }}>To:</div>
            <div style={{ fontSize: 13, padding: '8px 12px', background: '#f8fafc', borderRadius: 6, border: '1px solid #e2e8f0' }}>
              {selectedEngineers.map(e => e.name).join(', ')}
            </div>
          </div>
          <div className="form-group">
            <label className="form-label">Subject *</label>
            <input
              className="form-input"
              value={emailForm.subject}
              onChange={(e) => setEmailForm({ ...emailForm, subject: e.target.value })}
              placeholder="Email subject line"
            />
          </div>
          <div className="form-group">
            <label className="form-label">Message *</label>
            <textarea
              className="form-textarea"
              value={emailForm.body}
              onChange={(e) => setEmailForm({ ...emailForm, body: e.target.value })}
              placeholder="Type your message here..."
              rows={8}
              style={{ resize: 'vertical' }}
            />
            <div className="form-hint">The engineer's name will be automatically added as a greeting.</div>
          </div>
        </Modal>
      )}
      {textModal && (
        <Modal
          title={`Text ${selectedEngineers.length} Engineer${selectedEngineers.length !== 1 ? 's' : ''}`}
          onClose={() => setTextModal(false)}
          footer={
            <>
              <button className="btn btn-secondary" onClick={() => setTextModal(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleSendText} disabled={sendingText}>
                {sendingText ? 'Sending...' : 'Send Text'}
              </button>
            </>
          }
        >
          {textResult && (
            <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 6, fontSize: 13, background: textResult.success ? '#dcfce7' : '#fef2f2', color: textResult.success ? '#16a34a' : '#dc2626' }}>
              {textResult.success ? textResult.message : `Error: ${textResult.error}`}
            </div>
          )}
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 12, color: '#64748b', marginBottom: 4 }}>To:</div>
            <div style={{ fontSize: 13, padding: '8px 12px', background: '#f8fafc', borderRadius: 6, border: '1px solid #e2e8f0' }}>
              {selectedEngineers.map(e => {
                const hasPhone = e.phone && e.carrier;
                return <span key={e.id} style={{ marginRight: 8, color: hasPhone ? 'inherit' : '#dc2626' }}>
                  {e.name}{!hasPhone && ' (no phone/carrier)'}
                </span>;
              })}
            </div>
          </div>
          <div className="form-group">
            <label className="form-label">Message *</label>
            <textarea
              className="form-textarea"
              value={textForm.message}
              onChange={(e) => setTextForm({ ...textForm, message: e.target.value })}
              placeholder="Type your text message here..."
              rows={4}
              style={{ resize: 'vertical' }}
              maxLength={160}
            />
            <div className="form-hint">{textForm.message.length}/160 characters (SMS limit)</div>
          </div>
        </Modal>
      )}

      {dataExportEngineer && (
        <Modal title={`Download data: ${dataExportEngineer.name}`} onClose={() => setDataExportEngineer(null)}>
          <p style={{ fontSize: 14, color: '#64748b', marginBottom: 12 }}>
            The same Excel file {dataExportEngineer.name} can download from My Earnings: daily entries, timesheets and payments.
          </p>
          <DataExportControls buildPath={(exportYear) => `/users/${dataExportEngineer.id}/data-workbook?year=${exportYear}`} />
        </Modal>
      )}
    </div>
  );
}
