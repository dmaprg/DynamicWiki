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
  CREATE INDEX runnableJobs ON metadataJobs(state, availableAt);`,
  `CREATE TABLE syncJobs (
    id TEXT PRIMARY KEY REFERENCES metadataJobs(id) ON DELETE CASCADE,
    state TEXT NOT NULL, due INTEGER NOT NULL, started INTEGER, checkpoint TEXT,
    lastSuccess INTEGER, coveredThrough INTEGER, lastFull INTEGER, processed INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0, lease TEXT, expires INTEGER, error TEXT,
    requested INTEGER NOT NULL DEFAULT 0, publish INTEGER NOT NULL DEFAULT 0,
    publication TEXT, pageIndex INTEGER NOT NULL DEFAULT 0, approval TEXT
  ) STRICT;
  INSERT INTO syncJobs(id,state,due) SELECT id,'disabled',0 FROM metadataJobs WHERE total>0;
  CREATE TABLE imports (
    bindingId TEXT NOT NULL REFERENCES resourceBindings(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, externalId TEXT NOT NULL, version TEXT NOT NULL,
    title TEXT NOT NULL, url TEXT NOT NULL, occurredAt TEXT, seen INTEGER NOT NULL,
    current INTEGER NOT NULL, PRIMARY KEY(bindingId,kind,externalId,version)
  ) STRICT;
  CREATE INDEX currentImports ON imports(bindingId,current,kind);
  CREATE TABLE hookEvents (
    jobId TEXT NOT NULL REFERENCES syncJobs(id) ON DELETE CASCADE,
    eventId TEXT NOT NULL, received INTEGER NOT NULL, PRIMARY KEY(jobId,eventId)
  ) STRICT;
  CREATE TABLE syncCursors (
    jobId TEXT NOT NULL REFERENCES syncJobs(id) ON DELETE CASCADE,
    cursor TEXT NOT NULL, PRIMARY KEY(jobId,cursor)
  ) STRICT;
  CREATE TABLE publications (
    target TEXT PRIMARY KEY, owner TEXT NOT NULL, digest TEXT NOT NULL,
    etag TEXT NOT NULL, published INTEGER NOT NULL, pending TEXT
  ) STRICT;`,
  `ALTER TABLE resourceBindings ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1));`,
  `CREATE TABLE syncSteps (
    job TEXT NOT NULL REFERENCES syncJobs(id) ON DELETE CASCADE,
    binding TEXT NOT NULL REFERENCES resourceBindings(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, state TEXT NOT NULL, error TEXT,
    PRIMARY KEY(job,binding,kind)
  ) STRICT;
  CREATE TABLE syncHistory (
    job TEXT NOT NULL REFERENCES syncJobs(id) ON DELETE CASCADE,
    time INTEGER NOT NULL, state TEXT NOT NULL, processed INTEGER NOT NULL, error TEXT
  ) STRICT;
  CREATE TRIGGER recordSync AFTER UPDATE OF state ON syncJobs
    WHEN NEW.state IN ('completed','partial','failed') AND OLD.state<>NEW.state
    BEGIN
      INSERT INTO syncHistory VALUES(NEW.id,CAST(unixepoch('subsec')*1000 AS INTEGER),NEW.state,NEW.processed,NEW.error);
      DELETE FROM syncHistory WHERE job=NEW.id AND rowid NOT IN
        (SELECT rowid FROM syncHistory WHERE job=NEW.id ORDER BY rowid DESC LIMIT 50);
    END;
  CREATE TABLE wikiHistory (
    owner TEXT NOT NULL, time INTEGER NOT NULL, destination TEXT NOT NULL, path TEXT NOT NULL, result TEXT NOT NULL
  ) STRICT;
  CREATE TABLE schedule (
    slot INTEGER PRIMARY KEY CHECK(slot=1), job TEXT NOT NULL REFERENCES syncJobs(id) ON DELETE CASCADE,
    settings TEXT NOT NULL
  ) STRICT;`,
  `CREATE TABLE localAdmin (
    id INTEGER PRIMARY KEY CHECK(id=1), salt BLOB NOT NULL, verifier BLOB NOT NULL
  ) STRICT;`,
  `UPDATE metadataJobs SET state='failed', total=0, processed=0, lease=NULL, expiresAt=NULL,
    error='Team boards retired. Review project work item types and save again.'
    WHERE EXISTS (SELECT 1 FROM resourceBindings b WHERE b.projectId=metadataJobs.projectId
      AND b.connectionId=metadataJobs.connectionId AND b.active=1 AND b.capability='workItems');
  DELETE FROM syncJobs WHERE id IN (SELECT id FROM metadataJobs WHERE state='failed' AND total=0);
  UPDATE resourceBindings SET active=0,pendingName=NULL WHERE capability='workItems'
    AND connectionId IN (SELECT connectionId FROM adoScopes);`,
  `CREATE TABLE reportSettings (
    id INTEGER PRIMARY KEY CHECK(id=1), days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 36500)
  ) STRICT;
  INSERT INTO reportSettings VALUES(1,14);
  CREATE TABLE resourceInventory (
    connectionId TEXT NOT NULL REFERENCES adoScopes(connectionId), capability TEXT NOT NULL,
    resourceId TEXT NOT NULL, name TEXT NOT NULL, visible INTEGER NOT NULL, changed INTEGER,
    PRIMARY KEY(connectionId,capability,resourceId)
  ) STRICT;`
]
export const schema = migrations.length

function databaseVersion(db: DatabaseSync) {
  return Number(db.prepare('PRAGMA user_version').get()?.user_version)
}

export function checkDatabase(db: DatabaseSync, restoring = false) {
  const version = databaseVersion(db)
  if (version !== schema && !(restoring && version >= 2 && version < schema))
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
  if (version >= 5) {
    db.prepare('SELECT checkpoint, lastSuccess, coveredThrough, publish FROM syncJobs LIMIT 0').all()
    db.prepare('SELECT cursor FROM syncCursors LIMIT 0').all()
    db.prepare('SELECT bindingId, version, current FROM imports LIMIT 0').all()
    db.prepare('SELECT eventId FROM hookEvents LIMIT 0').all()
    db.prepare('SELECT target, digest, etag FROM publications LIMIT 0').all()
  }
  if (version >= 6) db.prepare('SELECT active FROM resourceBindings LIMIT 0').all()
  if (version >= 8) db.prepare('SELECT salt,verifier FROM localAdmin LIMIT 0').all()
  if (version >= 10) {
    db.prepare('SELECT days FROM reportSettings').get()
    db.prepare('SELECT connectionId,capability,resourceId,name,visible,changed FROM resourceInventory LIMIT 0').all()
  }
  if (version >= 7) {
    db.prepare('SELECT job,binding,kind,state,error FROM syncSteps LIMIT 0').all()
    db.prepare('SELECT job,settings FROM schedule LIMIT 0').all()
    db.prepare('SELECT job,time,state FROM syncHistory LIMIT 0').all()
    db.prepare('SELECT owner,time,path FROM wikiHistory LIMIT 0').all()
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
      return db.prepare('SELECT * FROM resourceBindings WHERE projectId = ? AND active=1 ORDER BY id')
        .all(projectId).map(bindingFrom)
    },
    resolve(projectId, bindingId) {
      const row = db.prepare(`SELECT b.*, c.provider, c.instanceId, c.endpoint, c.credentialRef
        FROM resourceBindings b JOIN connections c ON b.connectionId = c.id
        WHERE b.projectId = ? AND b.id = ? AND b.active=1`).get(projectId, bindingId)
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
