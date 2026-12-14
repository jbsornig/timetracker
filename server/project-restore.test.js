const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { restoreProject, restoreProjects } = require('./project-restore');

function createDatabase() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE projects (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, name TEXT NOT NULL,
    status TEXT DEFAULT 'active', show_invoice_period INTEGER DEFAULT 1, available_from DATE,
    invoice_cc_emails TEXT DEFAULT '', created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  return db;
}

describe('restoreProject', () => {
  it('keeps available from, a hidden invoice period and the extra invoice recipients', () => {
    const db = createDatabase();
    restoreProject(db, { id: 7, customer_id: 1, name: 'Line 4', status: 'inactive', show_invoice_period: 0,
      available_from: '2027-01-05', invoice_cc_emails: 'lee@acme.com', created_at: '2026-01-02 10:00:00' });
    assert.deepEqual({ ...db.prepare('SELECT * FROM projects WHERE id = 7').get() }, {
      id: 7, customer_id: 1, name: 'Line 4', status: 'inactive', show_invoice_period: 0,
      available_from: '2027-01-05', invoice_cc_emails: 'lee@acme.com', created_at: '2026-01-02 10:00:00',
    });
  });

  it('gives an older backup the normal defaults for columns it lacks', () => {
    const db = createDatabase();
    restoreProject(db, { id: 8, customer_id: 1, name: 'Old' });
    const row = db.prepare('SELECT show_invoice_period, available_from, invoice_cc_emails, status FROM projects WHERE id = 8').get();
    assert.deepEqual({ ...row }, { show_invoice_period: 1, available_from: null, invoice_cc_emails: '', status: 'active' });
  });

  it('ignores fields in the backup that are not project columns', () => {
    const db = createDatabase();
    restoreProjects(db, [{ id: 9, customer_id: 1, name: 'X', customer_name: 'Acme', dropped_column: 5 }]);
    assert.equal(db.prepare('SELECT name FROM projects WHERE id = 9').get().name, 'X');
  });
});
