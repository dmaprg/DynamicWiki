import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { SyncStatus, SyncStep } from '../../shared'
import { discovery, DiscoveryError, object } from './ado.ts'
import { readBoundPage } from './connectors.ts'
import { digest, importPage, streams, type Scope } from './imports.ts'
import { folderRenames, orderPages, outline, previews, publishPage, wikiLinks } from './living-wiki.ts'
import { projectReports } from './reports.ts'
import { connections, transaction } from './storage.ts'
import type { SyncConfig } from './sync-config.ts'

const interval = 15 * 60_000
const day = 24 * 60 * 60_000
const joined = `FROM syncJobs s JOIN metadataJobs m ON s.id=m.id
  JOIN adoScopes a ON a.connectionId=m.connectionId`

export function applyApproval(db: DatabaseSync, config?: SyncConfig) {
  if (!config) return
  const approval = digest(JSON.stringify(config))
  const changed = db.prepare(`UPDATE syncJobs SET approval=?,state='queued',due=0,started=NULL,checkpoint=NULL,
    pageIndex=0,lastFull=NULL,lastSuccess=NULL,coveredThrough=NULL,lease=NULL,expires=NULL,error=NULL,attempts=0,
    publish=0,publication=NULL WHERE id=? AND approval IS NOT ?`).run(approval, config.selectionId, approval)
  if (changed.changes) db.prepare('DELETE FROM syncSteps WHERE job=?').run(config.selectionId)
}

// Preview.4 stored a cursor but no step history. Only recover a known, interrupted manual scan.
export function recoverSteps(db: DatabaseSync) {
  const rows = db.prepare(`SELECT s.id,s.checkpoint,s.error,m.projectId,m.connectionId ${joined}
    WHERE s.state='failed' AND s.approval='manual' AND s.started IS NOT NULL
    AND s.error='Not found or not visible to this account.'
    AND NOT EXISTS (SELECT 1 FROM syncSteps WHERE job=s.id)`).all()
  transaction(db, () => {
    for (const row of rows) {
      const cursor: unknown = row.checkpoint ? JSON.parse(String(row.checkpoint)) : { index: 0 }
      if (!object(cursor) || typeof cursor.index !== 'number') continue
      const tasks = connections(db).listBindings(String(row.projectId)).filter(b => b.connectionId === row.connectionId)
        .flatMap(b => streams[b.capability].map(kind => ({ binding: b.id, kind })))
      if (!tasks[cursor.index]) continue
      for (const [i, task] of tasks.entries()) {
        if (i > cursor.index) break
        db.prepare('INSERT INTO syncSteps VALUES(?,?,?,?,?)').run(String(row.id), task.binding, task.kind,
          i === cursor.index ? 'failed' : 'completed', i === cursor.index ? `404: ${row.error}` : null)
      }
    }
  })
}

export function syncStatus(db: DatabaseSync, id: string, config?: SyncConfig): SyncStatus | undefined {
  const job = db.prepare(`SELECT s.*,m.projectId,m.connectionId,a.auth ${joined} WHERE s.id=?`).get(id)
  if (!job) return
  const scheduled = job.auth === 'demo' || id === config?.selectionId
  const enabled = scheduled || job.approval === 'manual'
  const project = String(job.projectId)
  const connection = String(job.connectionId)
  const ready = enabled && job.state === 'completed'
  const partial = enabled && !!job.started && (job.state === 'partial' ||
    (job.approval === 'manual' && job.state === 'failed' && /Not found|^404:/.test(String(job.error))))
  const steps: SyncStep[] = []
  const details = db.prepare(`SELECT s.state,s.error,(SELECT count(*) FROM imports WHERE bindingId=? AND kind=?
      AND current=1 AND (? IS NULL OR seen=?)) n FROM (SELECT 1)
      LEFT JOIN syncSteps s ON s.job=? AND s.binding=? AND s.kind=?`)
  const checkpoint: unknown = job.checkpoint ? JSON.parse(String(job.checkpoint)) : null
  const index = object(checkpoint) && typeof checkpoint.index === 'number' ? checkpoint.index : 0
  const scan = ready ? null : job.started ?? -1
  for (const b of connections(db).listBindings(project).filter(b => b.connectionId === connection)) {
    const name = db.prepare(`SELECT name FROM metadataVersions v JOIN resourceBindings b
      ON b.id=v.bindingId AND b.currentVersion=v.version WHERE b.id=?`).get(b.id)?.name
    for (const kind of streams[b.capability]) {
      const row = details.get(b.id, kind, scan, scan, id, b.id, kind)!
      const legacy = ready || steps.length < index ? 'completed' :
        partial && steps.length === index ? 'interrupted' : 'pending'
      steps.push({ binding: b.id, name: String(name ?? b.resourceId), kind,
        state: enabled ? String(row.state ?? legacy) : 'pending', count: enabled ? Number(row.n) : 0,
        error: enabled && row.error ? String(row.error) : null })
    }
  }
  const target = config?.selectionId === id && job.auth !== 'demo' ? config.publisher : undefined
  return {
    id, scheduled, state: enabled && job.state !== 'disabled' ? String(job.state) : 'ready',
    processed: enabled ? Number(job.processed) : 0,
    started: enabled && job.started ? Number(job.started) : null,
    lastSuccess: enabled && job.lastSuccess ? Number(job.lastSuccess) : null,
    coveredThrough: enabled && job.coveredThrough ? Number(job.coveredThrough) : null,
    error: enabled && job.error ? String(job.error) : null,
    publication: enabled && job.publication ? String(job.publication) : null,
    target: target ? `${target.projectId}/${target.wikiId}${target.root}` : null,
    autoPublish: !!target?.automatic,
    steps, scheduleMinutes: scheduled ? config?.minutes ?? 15 : null,
    locked: !!config && !db.prepare('SELECT 1 FROM schedule WHERE job=?').get(id),
    history: db.prepare('SELECT * FROM syncHistory WHERE job=? ORDER BY rowid DESC LIMIT 20').all(id)
      .map(r => ({ time: Number(r.time), state: String(r.state), processed: Number(r.processed),
        error: r.error ? String(r.error) : null })),
    coverage: ready || partial ? db.prepare(`SELECT v.name,count(i.kind) AS n FROM resourceBindings b
      JOIN metadataVersions v ON v.bindingId=b.id AND v.version=b.currentVersion
      LEFT JOIN imports i ON i.bindingId=b.id AND i.current=1 AND (? IS NULL OR i.seen=?)
      WHERE b.projectId=? AND b.connectionId=? AND b.active=1 GROUP BY b.id ORDER BY v.name`)
      .all(scan, scan, project, connection).map(row => ({ name: String(row.name), count: Number(row.n) })) : [],
    pages: ready || partial ? previews(db, project, connection, partial ? Number(scan) : undefined) : []
  }
}

export function refresh(db: DatabaseSync, id: string, publish = false) {
  const result = db.prepare(`UPDATE syncJobs SET requested=1,publish=CASE WHEN state='failed' THEN ? ELSE max(publish,?) END,
    due=CASE WHEN state='retry' THEN due ELSE 0 END,
    checkpoint=CASE WHEN state IN ('failed','partial') THEN NULL ELSE checkpoint END,
    started=CASE WHEN state IN ('failed','partial') THEN NULL ELSE started END,
    attempts=CASE WHEN state='failed' THEN 0 ELSE attempts END,
    pageIndex=CASE WHEN state='failed' THEN 0 ELSE pageIndex END,
    state=CASE WHEN state IN ('failed','completed','partial') THEN 'queued' ELSE state END WHERE id=?`)
    .run(Number(publish), Number(publish), id)
  if (!result.changes) throw new DiscoveryError('Selection changed. Reload before refreshing.', 409)
}

export function hook(db: DatabaseSync, body: unknown, config?: SyncConfig) {
  if (!config || !object(body) || typeof body.id !== 'string' || !body.id || body.id.length > 128 ||
      !object(body.resourceContainers) || !object(body.resourceContainers.project) ||
      typeof body.resourceContainers.project.id !== 'string' || typeof body.eventType !== 'string')
    throw new DiscoveryError('Invalid or disabled service hook.', 400)
  const id = config.selectionId
  const eventId = body.id
  const scope = db.prepare(`SELECT a.upstreamProject,a.instanceId ${joined}
    WHERE s.id=? AND a.auth!='demo'`).get(id)
  if (!scope || body.resourceContainers.project.id !== scope.upstreamProject ||
      !object(body.resourceContainers.collection) || body.resourceContainers.collection.id !== scope.instanceId)
    throw new DiscoveryError('Unbound hook scope.', 403)
  return transaction(db, () => {
    const result = db.prepare('INSERT OR IGNORE INTO hookEvents VALUES (?,?,?)').run(id, eventId, Date.now())
    if (result.changes) {
      db.prepare('DELETE FROM hookEvents WHERE received<?').run(Date.now() - 7 * day)
      if (db.prepare("SELECT 1 FROM syncJobs WHERE id=? AND state!='failed'").get(id)) refresh(db, id)
      else return { queued: false }
    }
    return { queued: !!result.changes }
  })
}

export interface Services {
  manual?: { id: string; ado: ReturnType<typeof discovery> }
  config?: SyncConfig | undefined
  reader?: string | undefined
  writer?: string | undefined
  send?: typeof fetch
  clock?: () => number
}

export async function processSync(db: DatabaseSync, services: Services) {
  const { config, reader, writer, send, manual } = services
  const clock = services.clock ?? Date.now
  const now = clock()
  const lease = randomUUID()
  const job = transaction(db, () => {
    const row = db.prepare(`SELECT s.*,m.projectId,m.connectionId,a.organization,a.instanceId,a.auth,
      a.upstreamProject,a.accountId ${joined}
      WHERE m.state='completed' AND ${manual
        ? "s.id=? AND a.auth!='demo' AND s.approval='manual' AND s.state IN ('queued','running','retry')"
        : "(a.auth='demo' OR (s.id=? AND s.approval IS NOT 'manual')) AND s.state!='failed'"}
      AND s.due<=? AND (s.expires IS NULL OR s.expires<=?)
      ORDER BY s.due,s.id LIMIT 1`).get(manual?.id ?? config?.selectionId ?? '', now, now)
    if (!row) return
    if (row.state === 'partial') {
      row.started = null
      db.prepare('UPDATE syncJobs SET started=NULL WHERE id=?').run(row.id!)
    }
    if (!row.started) {
      db.prepare('DELETE FROM syncCursors WHERE jobId=?').run(row.id!)
      db.prepare('DELETE FROM syncSteps WHERE job=?').run(row.id!)
    }
    db.prepare(`UPDATE syncJobs SET lease=?,expires=?,state='running',started=coalesce(started,?),
      processed=CASE WHEN started IS NULL THEN 0 ELSE processed END,
      requested=CASE WHEN started IS NULL THEN 0 ELSE requested END WHERE id=?`)
      .run(lease, now + 120_000, now, row.id!)
    return row
  })
  if (!job) return false
  const id = String(job.id)
  const project = String(job.projectId)
  const connection = String(job.connectionId)
  const scope: Scope = {
    organization: String(job.organization), instanceId: String(job.instanceId), auth: String(job.auth),
    upstreamProject: String(job.upstreamProject), accountId: String(job.accountId)
  }
  const demo = scope.auth === 'demo'
  const started = Number(job.started ?? now)
  const full = !job.lastFull || started - Number(job.lastFull) >= day
  const active = () => !!db.prepare('SELECT 1 FROM syncJobs WHERE id=? AND lease=? AND expires>?')
    .get(id, lease, clock())
  let operation: { binding: string; kind: string; index: number } | undefined
  function mark(state: string, error: string | null = null) {
    if (operation) db.prepare(`INSERT OR REPLACE INTO syncSteps VALUES(?,?,?,?,?)`)
      .run(id, operation.binding, operation.kind, state, error)
  }
  try {
    if (!demo && !manual && (!config || !reader || config.readerId.toLowerCase() === scope.accountId.toLowerCase()))
      throw new DiscoveryError('Configure an independent background reader.', 403)
    const store = connections(db)
    const bindings = store.listBindings(project).filter(b => b.connectionId === connection)
    const tasks = bindings.flatMap(b => streams[b.capability].map(partition => ({ b, partition })))
    const checkpoint: unknown = job.checkpoint ? JSON.parse(String(job.checkpoint)) : { index: 0, cursor: null }
    if (!object(checkpoint) || typeof checkpoint.index !== 'number' ||
        !(checkpoint.cursor === null || typeof checkpoint.cursor === 'string')) throw new Error('Invalid checkpoint')
    const { index, cursor } = checkpoint
    if (!Number.isInteger(index) || index < 0 || index > tasks.length || !tasks.length)
      throw new DiscoveryError('Invalid resource checkpoint. Recheck the saved selection.', 422)
    const task = tasks[index]
    if (task) {
      const { b, partition } = task
      if (db.prepare("SELECT 1 FROM syncSteps WHERE job=? AND binding=? AND kind=? AND state='completed'")
        .get(id, b.id, partition)) {
        db.prepare(`UPDATE syncJobs SET state='queued',checkpoint=?,lease=NULL,expires=NULL,due=? WHERE id=? AND lease=?`)
          .run(JSON.stringify({ index: index + 1, cursor: null }), clock(), id, lease)
        return true
      }
      operation = { binding: b.id, kind: partition, index }
      mark('running')
      const source = store.resolve(project, b.id)
      if (!source) throw new DiscoveryError('Binding removed.', 403)
      const since = !full && (partition === 'commit' || partition === 'run')
        ? new Date(Number(job.coveredThrough) - interval).toISOString() : null
      const remote = demo ? undefined : manual
        ? await manual.ado.interactive(scope.auth === 'entra' ? 'entra' : 'pat', scope.organization, scope.instanceId, scope.accountId)
        : await discovery(reader, send)
        .background(scope.organization, scope.instanceId, config!.readerId)
      const result = await readBoundPage({
        connection: source.connection, capabilities: [b.capability],
        readPage: request => importPage(scope, request, new Date(started).toISOString(), remote)
      }, { binding: b, cursor, partition, since })
      if (!result.ok) throw new DiscoveryError(result.message, 422)
      transaction(db, () => {
        if (!active()) return
        const retire = db.prepare('UPDATE imports SET current=0 WHERE bindingId=? AND kind=? AND externalId=? AND current=1')
        const upsert = db.prepare(`INSERT INTO imports VALUES (?,?,?,?,?,?,?,?,1)
          ON CONFLICT(bindingId,kind,externalId,version) DO UPDATE SET current=1,seen=excluded.seen,url=excluded.url`)
        for (const record of result.records) {
          retire.run(b.id, record.kind, record.externalId)
          upsert.run(b.id, record.kind, record.externalId, record.version, record.title, record.url, record.occurredAt, started)
        }
        // Absence only removes a record from current coverage, never from history.
        if (result.complete && !since)
          db.prepare('UPDATE imports SET current=0 WHERE bindingId=? AND kind=? AND seen<>?')
            .run(b.id, partition, started)
        const next = JSON.stringify({ index: result.complete ? index + 1 : index, cursor: result.nextCursor })
        if (!result.complete && !db.prepare('INSERT OR IGNORE INTO syncCursors VALUES (?,?)').run(id, digest(next)).changes)
          throw new DiscoveryError('Repeated continuation token. Coverage not advanced.', 422)
        db.prepare(`UPDATE syncJobs SET state='queued',checkpoint=?,processed=processed+?,lease=NULL,
          expires=NULL,attempts=0,error=NULL,due=? WHERE id=?`).run(next, result.records.length, clock(), id)
        mark(result.complete ? 'completed' : 'running')
      })
      return true
    }
    const failures = db.prepare("SELECT count(*) n FROM syncSteps WHERE job=? AND state='failed'").get(id)?.n
    if (failures) {
      if (active()) db.prepare(`UPDATE syncJobs SET state='partial',error=?,lease=NULL,expires=NULL,
        checkpoint=NULL,publish=0,requested=0,due=? WHERE id=?`)
        .run(`${failures} operations failed. See Synchronization for details. Publishing blocked.`,
          clock() + (config?.minutes ?? 15) * 60000, id)
      return true
    }
    const target = !manual && !demo && config?.publisher
    let publication = job.publication
    if (target && (target.automatic || job.publish)) {
      if (!writer || writer === reader || target.accountId.toLowerCase() === scope.accountId.toLowerCase() ||
          bindings.some(b => b.capability === 'documents' && b.resourceId.toLowerCase() === target.wikiId.toLowerCase()))
        throw new DiscoveryError('Require an independent writer and a Wiki outside the read selection.', 403)
      const visible = await discovery(reader, send).resources({
        auth: 'pat', organization: scope.organization, accountId: config.readerId,
        instanceId: scope.instanceId, projectId: scope.upstreamProject
      })
      if (!bindings.every(b => visible.some(group => group.ok && group.capability === b.capability &&
          group.items.some(item => item.id === b.resourceId))))
        throw new DiscoveryError('Source visibility changed. Publishing stopped.', 403)
      const generated = previews(db, project, connection)
      const portal = new URL(config.portal)
      portal.searchParams.set('project', project)
      const pages = target.layout ? outline(generated, target.layout, portal.href, false,
        projectReports(db, project, connection, undefined, bindings, started),
        wikiLinks(db, project, connection, target.wikiId)) : generated
      const position = Number(job.pageIndex)
      const page = pages[position]
      if (!page) throw new DiscoveryError('Publication plan changed.', 409)
      const remote = await discovery(writer, send).background(scope.organization, scope.instanceId, target.accountId, true)
      if (target.layout && position === 0 && (await folderRenames(db, remote, `${project}:${connection}`, target, pages)).length)
        throw new DiscoveryError('Review repository folder renames in the Wiki tab before scheduled publishing.', 409)
      await publishPage(db, remote, `${project}:${connection}`, target, page, active)
      if (position + 1 < pages.length) {
        if (active()) db.prepare(`UPDATE syncJobs SET pageIndex=pageIndex+1,lease=NULL,expires=NULL,
          state='queued',attempts=0,due=? WHERE id=?`).run(clock(), id)
        return true
      }
      if (target.layout) await orderPages(remote, target, pages, active)
      publication = `${pages.length} pages verified · ${new Date(clock()).toISOString()}`
    }
    if (active()) db.prepare(`UPDATE syncJobs SET lease=NULL,expires=NULL,started=NULL,checkpoint=NULL,
      state=CASE WHEN requested THEN 'queued' ELSE 'completed' END,lastSuccess=?,coveredThrough=?,
      lastFull=CASE WHEN ? THEN ? ELSE lastFull END,attempts=0,error=NULL,
      due=CASE WHEN requested THEN 0 ELSE ? END,pageIndex=0,publish=0,publication=? WHERE id=?`)
      .run(clock(), started, Number(full), started, clock() + (config?.minutes ?? 15) * 60000, publication ?? null, id)
  } catch (error) {
    const failure = error instanceof DiscoveryError ? error : new DiscoveryError('Sync failed. Check source and local storage before retrying.', 500)
    const attempts = Number(job.attempts) + 1
    const retry = attempts < 3 && (failure.status === 429 || failure.status >= 500)
    console.error('Sync job', id, failure.status, retry ? 'retry' : 'stopped')
    transaction(db, () => {
      if (!active()) return
      const message = `${failure.status}: ${failure.message}`
      mark(retry ? 'retry' : 'failed', message)
      if (operation && [404, 422].includes(failure.status)) {
        db.prepare(`UPDATE syncJobs SET state='queued',checkpoint=?,lease=NULL,expires=NULL,
          attempts=0,error=?,due=? WHERE id=?`).run(JSON.stringify({ index: operation.index + 1, cursor: null }),
          message, clock(), id)
        return
      }
      db.prepare(`UPDATE syncJobs SET state=?,due=?,attempts=?,lease=NULL,expires=NULL,error=?
        WHERE id=?`).run(retry ? 'retry' : 'failed', clock() + Math.max(1000 * 2 ** (attempts - 1), failure.retryAfterMs),
        attempts, message, id)
    })
  }
  return true
}
