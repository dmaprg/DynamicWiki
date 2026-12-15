import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import type { Project } from '../../shared'
import { isReadCapability, type Connection, type ResourceBinding } from './connectors.ts'

export interface ProjectStore {
  list(): Project[]
  create(name: string): Project
}

export interface ConnectionStore {
  create(input: Omit<Connection, 'id'>): Connection
  bind(input: Omit<ResourceBinding, 'id'>): ResourceBinding
  listBindings(projectId: string): ResourceBinding[]
  resolve(projectId: string, bindingId: string): { binding: ResourceBinding; connection: Connection } | null
}

const migrations = [
  'CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL) STRICT;',
  `CREATE TABLE projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, createdAt TEXT NOT NULL
  ) STRICT;`,
  `CREATE TABLE connections (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL CHECK(length(trim(provider)) > 0),
    instanceId TEXT NOT NULL CHECK(length(trim(instanceId)) > 0),
    endpoint TEXT NOT NULL,
    credentialRef TEXT
  ) STRICT;
  CREATE TABLE resourceBindings (
    id TEXT PRIMARY KEY,
    projectId TEXT NOT NULL REFERENCES projects(id),
    connectionId TEXT NOT NULL REFERENCES connections(id),
    capability TEXT NOT NULL CHECK(capability IN ('sourceControl', 'workItems', 'pipelines', 'documents')),
    resourceId TEXT NOT NULL CHECK(length(trim(resourceId)) > 0),
    UNIQUE(projectId, connectionId, capability, resourceId)
  ) STRICT;`,
  `CREATE TABLE adoScopes (
    connectionId TEXT PRIMARY KEY REFERENCES connections(id),
    organization TEXT NOT NULL, instanceId TEXT NOT NULL, accountId TEXT NOT NULL,
    auth TEXT NOT NULL CHECK(auth IN ('demo', 'entra', 'pat')), upstreamProject TEXT NOT NULL,
    UNIQUE(organization, instanceId, accountId, auth, upstreamProject)
  ) STRICT;
  ALTER TABLE resourceBindings ADD COLUMN pendingName TEXT;
  ALTER TABLE resourceBindings ADD COLUMN currentVersion TEXT;
  CREATE TABLE metadataVersions (
    bindingId TEXT NOT NULL REFERENCES resourceBindings(id) ON DELETE CASCADE,
    version TEXT NOT NULL, name TEXT NOT NULL, observedAt INTEGER NOT NULL,
    PRIMARY KEY(bindingId, version)
  ) STRICT;
  CREATE TABLE metadataJobs (
    id TEXT PRIMARY KEY,
    projectId TEXT NOT NULL REFERENCES projects(id),
    connectionId TEXT NOT NULL REFERENCES adoScopes(connectionId),
    state TEXT NOT NULL CHECK(state IN ('queued','running','retry','failed','completed')),
    total INTEGER NOT NULL, processed INTEGER NOT NULL DEFAULT 0,
    cursor TEXT NOT NULL DEFAULT '', attempts INTEGER NOT NULL DEFAULT 0,
    availableAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
    lease TEXT, expiresAt INTEGER, error TEXT,
    UNIQUE(projectId, connectionId)
  ) STRICT;
  CREATE INDEX runnableJobs ON metadataJobs(state, availableAt);`
]
export const schema = migrations.length

function databaseVersion(db: DatabaseSync) {
  return Number(db.prepare('PRAGMA user_version').get()?.user_version)
}

export function checkDatabase(db: DatabaseSync, restoring = false) {
  const version = databaseVersion(db)
  if (version !== schema && !(restoring && (version === 2 || version === 3)))
    throw new Error(`Unsupported database schema: ${version}`)
  if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
    throw new Error('SQLite integrity check failed')
  db.prepare('SELECT id, name, createdAt FROM projects LIMIT 0').all()
  db.prepare('SELECT owner FROM settings LIMIT 0').all()
  if (version >= 3) {
    db.prepare('SELECT id, provider, instanceId, endpoint, credentialRef FROM connections LIMIT 0').all()
    db.prepare('SELECT id, projectId, connectionId, capability, resourceId FROM resourceBindings LIMIT 0').all()
    if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Invalid database references')
  }
  if (version >= 4) {
    db.prepare('SELECT pendingName, currentVersion FROM resourceBindings LIMIT 0').all()
    db.prepare('SELECT accountId, upstreamProject FROM adoScopes LIMIT 0').all()
    db.prepare('SELECT bindingId, version FROM metadataVersions LIMIT 0').all()
    db.prepare('SELECT lease, expiresAt, cursor, processed FROM metadataJobs LIMIT 0').all()
  }
}

export function openDatabase(file: string) {
  const db = new DatabaseSync(file, { timeout: 3000 })
  const version = databaseVersion(db)
  if (version === 0 && db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
    throw new Error('Refusing to initialize an unrecognized database')
  if (version < 0 || version > schema) throw new Error(`Unsupported database schema: ${version}`)
  if (version < schema) {
    if (version > 0) db.prepare('VACUUM INTO ?').run(`${file}.v${version}-${Date.now()}.bak`)
    transaction(db, () => {
      for (const migration of migrations.slice(version)) db.exec(migration)
      db.exec(`PRAGMA user_version=${schema}`)
      checkDatabase(db)
    })
  } else {
    checkDatabase(db)
  }
  return db
}

export function transaction<T>(db: DatabaseSync, write: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = write()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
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

function bindingFrom(row: Record<string, unknown>): ResourceBinding {
  if (!isReadCapability(row.capability)) throw new Error('Unknown stored read capability')
  return {
    id: String(row.id), projectId: String(row.projectId), connectionId: String(row.connectionId),
    capability: row.capability, resourceId: String(row.resourceId)
  }
}

export function connections(db: DatabaseSync): ConnectionStore {
  return {
    create({ provider, instanceId, endpoint, credentialRef }) {
      const url = new URL(endpoint)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
        throw new Error('Expected a service URL without credentials, query or fragment')
      if (credentialRef !== null && !/^ref:[a-zA-Z0-9._-]+$/.test(credentialRef))
        throw new Error('Expected a credential reference, not a credential')
      const id = randomUUID()
      db.prepare('INSERT INTO connections (id, provider, instanceId, endpoint, credentialRef) VALUES (?, ?, ?, ?, ?)')
        .run(id, provider, instanceId, url.href, credentialRef)
      return { id, provider, instanceId, endpoint: url.href, credentialRef }
    },
    bind({ projectId, connectionId, capability, resourceId }) {
      const id = randomUUID()
      db.prepare(`INSERT INTO resourceBindings (id, projectId, connectionId, capability, resourceId)
                  VALUES (?, ?, ?, ?, ?)`).run(id, projectId, connectionId, capability, resourceId)
      return { id, projectId, connectionId, capability, resourceId }
    },
    listBindings(projectId) {
      return db.prepare('SELECT * FROM resourceBindings WHERE projectId = ? ORDER BY id')
        .all(projectId).map(bindingFrom)
    },
    resolve(projectId, bindingId) {
      const row = db.prepare(`SELECT b.*, c.provider, c.instanceId, c.endpoint, c.credentialRef
        FROM resourceBindings b JOIN connections c ON b.connectionId = c.id
        WHERE b.projectId = ? AND b.id = ?`).get(projectId, bindingId)
      if (!row) return null
      const binding = bindingFrom(row)
      return {
        binding,
        connection: {
          id: binding.connectionId, provider: String(row.provider), instanceId: String(row.instanceId),
          endpoint: String(row.endpoint), credentialRef: row.credentialRef === null ? null : String(row.credentialRef)
        }
      }
    }
  }
}
