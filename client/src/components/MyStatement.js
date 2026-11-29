import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import EngineerStatement, { getProjectLabel, printStatement } from './EngineerStatement';

// Engineer: their own statement for each of their hourly projects (Earnings page).
export default function MyStatement() {
  const [projects, setProjects] = useState(null);
  const [projectId, setProjectId] = useState('');
  const [statement, setStatement] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch('/my/engineer-statement/projects')
      .then((list) => {
        const sorted = [...list].sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1));
        setProjects(sorted);
        if (sorted.length > 0) setProjectId(String(sorted[0].id));
      })
      .catch(e => setError(e.message));
  }, []);

  useEffect(() => {
    if (!projectId) return;
    setLoading(true);
    setError('');
    apiFetch(`/my/engineer-statement?project_id=${projectId}`)
      .then(setStatement)
      .catch(e => { setStatement(null); setError(e.message); })
      .finally(() => setLoading(false));
  }, [projectId]);

  if (projects && projects.length === 0) return null;

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="no-print" style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ flex: 1, minWidth: 260 }}>
          <div className="card-title" style={{ marginBottom: 8 }}>My Hours by Project</div>
          <select className="form-input" aria-label="Project" value={projectId} onChange={e => setProjectId(e.target.value)}>
            {(projects || []).map(p => <option key={p.id} value={String(p.id)}>{getProjectLabel(p)}</option>)}
          </select>
        </div>
        {statement && <button className="btn btn-secondary" type="button" onClick={printStatement}>Print</button>}
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {loading && <p style={{ color: 'var(--text-muted)' }}>Loading…</p>}
      {!loading && statement && <EngineerStatement statement={statement} audience="engineer" />}
    </div>
  );
}
