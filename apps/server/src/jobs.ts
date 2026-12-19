import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from './storage.ts'

const maxAttempts = 3
const leaseMs = 30_000
const batchSize = 25

export function enqueueMetadata(db: DatabaseSync, projectId: string, connectionId: string, now: number) {
  const id = randomUUID()
  db.prepare(`DELETE FROM syncJobs WHERE id IN
    (SELECT id FROM metadataJobs WHERE projectId=? AND connectionId=?)`).run(projectId, connectionId)
  db.prepare(`INSERT INTO metadataJobs (id, projectId, connectionId, state, total, availableAt, updatedAt)
    SELECT ?, ?, ?, CASE WHEN count(*) = 0 THEN 'completed' ELSE 'queued' END, count(*), ?, ?
    FROM resourceBindings WHERE projectId=? AND connectionId=? AND active=1 AND pendingName IS NOT NULL
    ON CONFLICT(projectId, connectionId) DO UPDATE SET
      id=excluded.id, state=excluded.state, total=excluded.total, processed=0, cursor='', attempts=0,
      availableAt=excluded.availableAt, updatedAt=excluded.updatedAt, lease=NULL, expiresAt=NULL, error=NULL`)
    .run(id, projectId, connectionId, now, now, projectId, connectionId)
  db.prepare(`INSERT INTO syncJobs(id,state,due) SELECT id,'disabled',? FROM metadataJobs WHERE id=? AND total>0`)
    .run(now, id)
}

interface Claim {
  id: string
  lease: string
}

export function claim(db: DatabaseSync, now: number): Claim | null {
  const lease = randomUUID()
  const row = db.prepare(`UPDATE metadataJobs SET state='running', lease=?, expiresAt=?, updatedAt=?,
    attempts=attempts+1 WHERE id=(
      SELECT id FROM metadataJobs WHERE (state IN ('queued','retry') AND availableAt<=?)
        OR (state='running' AND expiresAt<=?)
      ORDER BY availableAt, id LIMIT 1
    ) RETURNING id, attempts`).get(lease, now + leaseMs, now, now, now)
  if (!row) return null
  const job = { id: String(row.id), lease }
  if (Number(row.attempts) > maxAttempts) {
    retry(db, job, now)
    return null
  }
  return job
}

export function retry(db: DatabaseSync, job: Claim, now: number) {
  db.prepare(`UPDATE metadataJobs SET
    state=CASE WHEN attempts>=? THEN 'failed' ELSE 'retry' END,
    availableAt=?+(1000 << (attempts-1)), updatedAt=?, lease=NULL, expiresAt=NULL,
    error='Metadata processing interrupted. Re-save the selection if retries are exhausted.'
    WHERE id=? AND lease=? AND expiresAt>?`).run(maxAttempts, now, now, job.id, job.lease, now)
}

export function commitBatch(db: DatabaseSync, job: Claim, clock = Date.now) {
  return transaction(db, () => {
    const task = db.prepare(`SELECT * FROM metadataJobs
      WHERE id=? AND state='running' AND lease=? AND expiresAt>?`).get(job.id, job.lease, clock())
    if (!task) return false
    const rows = db.prepare(`SELECT id, pendingName FROM resourceBindings
      WHERE projectId=? AND connectionId=? AND active=1 AND pendingName IS NOT NULL AND id>?
      ORDER BY id LIMIT ?`).all(String(task.projectId), String(task.connectionId), String(task.cursor), batchSize)
    const processed = Number(task.processed) + rows.length
    if (!rows.length || processed > Number(task.total)) throw new Error('Metadata selection changed during processing')
    const insert = db.prepare(`INSERT INTO metadataVersions(bindingId, version, name, observedAt)
      VALUES (?, ?, ?, ?) ON CONFLICT(bindingId, version) DO NOTHING`)
    const update = db.prepare('UPDATE resourceBindings SET currentVersion=?, pendingName=NULL WHERE id=?')
    for (const row of rows) {
      const name = String(row.pendingName)
      const version = createHash('sha256').update(name).digest('hex')
      insert.run(String(row.id), version, name, clock())
      update.run(version, String(row.id))
    }
    // The same durable row becomes the continuation; no gap between checkpoint and enqueue.
    const now = clock()
    const result = db.prepare(`UPDATE metadataJobs SET processed=?, cursor=?, state=?, attempts=0,
      lease=NULL, expiresAt=NULL, error=NULL, updatedAt=?, availableAt=?
      WHERE id=? AND lease=? AND expiresAt>?`).run(processed, String(rows.at(-1)!.id),
        processed === Number(task.total) ? 'completed' : 'queued', now, now, job.id, job.lease, now)
    if (!result.changes) throw new Error('Metadata lease expired during commit')
    return true
  })
}
