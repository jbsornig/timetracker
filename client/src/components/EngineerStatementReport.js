import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import EngineerStatement, { getProjectLabel, printStatement } from './EngineerStatement';

function sortActiveFirst(projects) {
  return [...projects].sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1));
}

// Admin: pick any engineer and one of their hourly projects.
export default function EngineerStatementReport() {
  const [engineers, setEngineers] = useState([]);
  const [engineerId, setEngineerId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [statement, setStatement] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch('/reports/engineer-statement/options')
      .then(setEngineers)
      .catch(e => setError(e.message));
  }, []);

  useEffect(() => {
    if (!engineerId || !projectId) {
      setStatement(null);
      return;
    }
    setLoading(true);
    setError('');
    apiFetch(`/reports/engineer-statement?user_id=${engineerId}&project_id=${projectId}`)
      .then(setStatement)
      .catch(e => { setStatement(null); setError(e.message); })
      .finally(() => setLoading(false));
  }, [engineerId, projectId]);

  const engineer = engineers.find(e => String(e.id) === engineerId);
  const projects = engineer ? sortActiveFirst(engineer.projects) : [];

  const handleEngineerChange = (value) => {
    setEngineerId(value);
    const next = engineers.find(e => String(e.id) === value);
    const active = next ? next.projects.filter(p => p.status === 'active') : [];
    setProjectId(active.length === 1 ? String(active[0].id) : '');
  };

  return (
    <div className="card">
      <div className="no-print" style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 16 }}>
        <div className="form-group" style={{ margin: 0, minWidth: 200 }}>
          <label className="form-label" htmlFor="statement-engineer">Engineer</label>
          <select id="statement-engineer" className="form-input" value={engineerId} onChange={e => handleEngineerChange(e.target.value)}>
            <option value="">Choose an engineer</option>
            {engineers.map(e => <option key={e.id} value={String(e.id)}>{e.name}</option>)}
          </select>
        </div>
        <div className="form-group" style={{ margin: 0, minWidth: 320, flex: 1 }}>
          <label className="form-label" htmlFor="statement-project">Hourly project</label>
          <select id="statement-project" className="form-input" value={projectId} disabled={!engineer}
            onChange={e => setProjectId(e.target.value)}>
            <option value="">{engineer ? 'Choose a project' : 'Choose an engineer first'}</option>
            {projects.map(p => <option key={p.id} value={String(p.id)}>{getProjectLabel(p)}</option>)}
          </select>
        </div>
        {statement && <button className="btn btn-secondary" type="button" onClick={printStatement}>Print</button>}
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {loading && <p style={{ color: 'var(--text-muted)' }}>Loading…</p>}
      {!loading && statement && <EngineerStatement statement={statement} audience="admin" />}
      {!loading && !statement && !error && (
        <div className="empty-state no-print">
          <h3>Pick an engineer and project</h3>
          <p>Shows their hours and pay by month at their own rate, and the hours and pay they have left.</p>
        </div>
      )}
    </div>
  );
}
