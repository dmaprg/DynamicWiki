import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import type { Project } from '../../shared'

export interface ProjectStore {
  list(): Project[]
  create(name: string): Project
}

const migrations = [
  'CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL) STRICT;',
  `CREATE TABLE projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, createdAt TEXT NOT NULL
  ) STRICT;`
]
export const schema = migrations.length

function databaseVersion(db: DatabaseSync) {
  return Number(db.prepare('PRAGMA user_version').get()?.user_version)
}

export function checkDatabase(db: DatabaseSync) {
  const version = databaseVersion(db)
  if (version !== schema) throw new Error(`Unsupported database schema: ${version}`)
  if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
    throw new Error('SQLite integrity check failed')
  db.prepare('SELECT id, name, createdAt FROM projects LIMIT 0').all()
  db.prepare('SELECT owner FROM settings LIMIT 0').all()
}

export function openDatabase(file: string) {
  const db = new DatabaseSync(file)
  const version = databaseVersion(db)
  if (version === 0 && db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
    throw new Error('Refusing to initialize an unrecognized database')
  if (version < 0 || version > schema) throw new Error(`Unsupported database schema: ${version}`)
  if (version < schema) {
    if (version > 0) db.prepare('VACUUM INTO ?').run(`${file}.v${version}-${Date.now()}.bak`)
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const migration of migrations.slice(version)) db.exec(migration)
      db.exec(`PRAGMA user_version=${schema}`)
      checkDatabase(db)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } else {
    checkDatabase(db)
  }
  return db
}

export function projects(db: DatabaseSync): ProjectStore {
  return {
    list: () => db.prepare('SELECT * FROM projects ORDER BY createdAt DESC, id').all()
      .map(row => ({ id: String(row.id), name: String(row.name), createdAt: String(row.createdAt) })),
    create(name) {
      const project = { id: randomUUID(), name, createdAt: new Date().toISOString() }
      const result = db.prepare('INSERT INTO projects VALUES (?, ?, ?) ON CONFLICT(name) DO NOTHING')
        .run(project.id, name, project.createdAt)
      if (!result.changes) throw new DuplicateProject()
      return project
    }
  }
}

export class DuplicateProject extends Error {}
