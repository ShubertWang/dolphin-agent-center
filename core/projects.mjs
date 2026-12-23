import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
import flow from './flow.js'

// The desktop exposes the import key as the sidebar ID. Deleted projects can
// leave keys behind, so the app-server's live projects must drive this query.
export function desktopProjects(home = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  const db = new DatabaseSync(join(home, 'state_5.sqlite'), { readOnly: true })
  try {
    const rows = db.prepare(`
      SELECT p.id, COALESCE(k.key, p.id) AS project, p.name
      FROM projects p LEFT JOIN project_idempotency_keys k ON k.project_id=p.id
      ORDER BY p.position, p.id
    `).all()
    if (new Set(rows.map(row => row.id)).size !== rows.length)
      throw Error('无法唯一匹配 Codex 项目')
    return rows.map(({ project, name }) => ({ project, name }))
  } finally {
    db.close()
  }
}

// Only replace the catalog after a complete read. Tickets and drafts keep
// their original IDs, even when another project has the same display name.
export function saveProjectChoices(file, choices) {
  const db = new DatabaseSync(file)
  try {
    db.exec(`PRAGMA busy_timeout=3000; BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS removed_projects (project TEXT PRIMARY KEY, name TEXT NOT NULL);
      DELETE FROM project_choices`)
    const insert = db.prepare('INSERT INTO project_choices(project,name) VALUES(?,?)')
    for (const { project, name } of choices)
      insert.run(flow.clean(project, 256), flow.clean(name, 120))
    db.exec(`
      UPDATE projects SET name=c.name FROM project_choices c
        WHERE projects.project=c.project AND projects.name<>c.name;
      INSERT OR REPLACE INTO removed_projects
        SELECT project,name FROM projects WHERE project NOT IN (SELECT project FROM project_choices)
          AND project IN (SELECT json_extract(body,'$.project') FROM tickets);
      DELETE FROM removed_projects WHERE project IN (SELECT project FROM project_choices);
      DELETE FROM projects WHERE project NOT IN (SELECT project FROM project_choices);
      DELETE FROM recent_projects WHERE project NOT IN (SELECT project FROM project_choices);
      COMMIT`)
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK')
    db.close()
  }
}
