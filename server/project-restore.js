// Restoring a backup re-creates each project with every column the backup saved, so settings
// such as "available from", "show invoice period" and "also send invoices to" come back too.
// A column the backup doesn't have (an older backup) gets the table's normal default.

function getProjectColumns(db) {
  return db.prepare('PRAGMA table_info(projects)').all().map(column => column.name);
}

function restoreProject(db, project, columns = getProjectColumns(db)) {
  const saved = columns.filter(column => project[column] !== undefined);
  db.prepare(`INSERT INTO projects (${saved.join(', ')}) VALUES (${saved.map(() => '?').join(', ')})`)
    .run(...saved.map(column => project[column]));
}

function restoreProjects(db, projects) {
  const columns = getProjectColumns(db);
  projects.forEach(project => restoreProject(db, project, columns));
}

module.exports = { restoreProject, restoreProjects };
