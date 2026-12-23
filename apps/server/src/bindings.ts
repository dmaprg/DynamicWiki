import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import type { ProjectSource, Selection, SelectionItem } from '../../shared'
import { DiscoveryError, object, parseTarget, type discovery } from './ado.ts'
import { isReadCapability } from './connectors.ts'
import { enqueueMetadata } from './jobs.ts'
import { observeInventory } from './reports.ts'
import { connections, transaction } from './storage.ts'
import { refresh, syncStatus } from './sync.ts'
import type { SyncConfig } from './sync-config.ts'

const visibilityFailure = 'Visibility changed. Verify access and refresh before continuing.'
const labels = { sourceControl: 'Repository', documents: 'Wiki', pipelines: 'Pipeline', workItems: 'Work item type' }

function key(item: SelectionItem) {
  return `${item.capability}:${item.resourceId}`
}

function chosen(input: unknown, visible: Map<string, string>) {
  if (!Array.isArray(input)) throw new DiscoveryError('Expected a resource selection.', 400)
  const items = new Map<string, SelectionItem>()
  for (const value of input) {
    if (!value || !isReadCapability(value.capability) || typeof value.resourceId !== 'string')
      throw new DiscoveryError('Invalid resource selection.', 400)
    const item = { capability: value.capability, resourceId: value.resourceId }
    if (!visible.has(key(item))) throw new DiscoveryError('Selection no longer visible. Rediscover resources.', 403)
    items.set(key(item), item)
  }
  return items
}

export async function selection(db: DatabaseSync, ado: ReturnType<typeof discovery>,
                                body: unknown, save: boolean, config?: SyncConfig, action?: 'refresh' | 'publish' | 'retry'): Promise<Selection> {
  const { auth, organization } = parseTarget(body)
  if (!body || typeof body !== 'object' || !('localProjectId' in body) || typeof body.localProjectId !== 'string'
      || !('projectId' in body) || typeof body.projectId !== 'string')
    throw new DiscoveryError('Select both local and upstream projects.', 400)
  const { localProjectId, projectId } = body
  if (!db.prepare('SELECT 1 FROM projects WHERE id=?').get(localProjectId))
    throw new DiscoveryError('Local project not found.', 404)
  const session = await ado.test(body)
  if (!('accountId' in body) || session.account.id !== body.accountId ||
      !('instanceId' in body) || session.instanceId !== body.instanceId)
    throw new DiscoveryError('Account changed. Test the connection again.', 409)
  if (!session.projects.some(project => project.id === projectId))
    throw new DiscoveryError('Project is not visible to this account.', 403)
  const groups = await ado.resources(body)
  const visible = new Map<string, string>()
  for (const group of groups) {
    if (group.ok) for (const item of group.items) visible.set(`${group.capability}:${item.id}`, item.name)
  }
  const requested = save ? chosen('selected' in body ? body.selected : null, visible) : null
  const scope = [organization, session.instanceId, session.account.id, auth, projectId]
  const store = connections(db)
  return transaction(db, () => {
    const found = db.prepare(`SELECT connectionId FROM adoScopes WHERE organization=? AND instanceId=?
      AND accountId=? AND auth=? AND upstreamProject=?`).get(...scope)
    let connectionId = found ? String(found.connectionId) : null
    if (!connectionId && !requested) return { groups, selected: [], revision: null, progress: null }
    if (!connectionId) {
      const connection = store.create({
        provider: auth === 'demo' ? 'demo' : 'ado', instanceId: session.instanceId,
        endpoint: auth === 'demo' ? 'https://example.invalid/' : `https://dev.azure.com/${organization}/`,
        credentialRef: auth === 'demo' ? null : `ref:ado-${auth}`
      })
      connectionId = connection.id
      db.prepare('INSERT INTO adoScopes VALUES (?, ?, ?, ?, ?, ?)').run(connectionId, ...scope)
    }
    const existing = () => store.listBindings(localProjectId).filter(b => b.connectionId === connectionId)
    const current = db.prepare('SELECT * FROM metadataJobs WHERE projectId=? AND connectionId=?')
    // A restored permission may reveal a previously hidden binding. Require a fresh selection before removing it.
    const revision = (id: unknown, bindings: SelectionItem[]) => id
      ? createHash('sha256').update(JSON.stringify([id, bindings.filter(b => visible.has(key(b))).map(key)])).digest('hex')
      : null
    if (requested) {
      const previous = existing()
      const last = current.get(localProjectId, connectionId)
      if (!('revision' in body) || body.revision !== revision(last?.id, previous))
        throw new DiscoveryError('Selection changed elsewhere. Rediscover resources.', 409)
      const same = previous.length === requested.size && previous.every(b => requested.has(key(b)))
      if (same && last && last.total === previous.length && last.state === 'failed' && previous.length) {
        db.prepare(`UPDATE metadataJobs SET state='queued',attempts=0,error=NULL,availableAt=0
          WHERE id=?`).run(String(last.id))
      } else if (!same || !last || last.total !== previous.length || last.state === 'failed') {
        const stage = db.prepare('UPDATE resourceBindings SET pendingName=? WHERE id=?')
        const remove = db.prepare('deleteHistory' in body && body.deleteHistory === true
          ? 'DELETE FROM resourceBindings WHERE id=?'
          : 'UPDATE resourceBindings SET active=0,pendingName=NULL WHERE id=?')
        for (const binding of previous) {
          const id = key(binding)
          if (!visible.has(id)) {
            // Incomplete discovery is not evidence of deletion. Suspend pending work instead.
            stage.run(null, binding.id)
          } else if (requested.delete(id)) {
            stage.run(visible.get(id)!, binding.id)
          } else {
            remove.run(binding.id)
          }
        }
        const restore = db.prepare(`UPDATE resourceBindings SET active=1 WHERE projectId=? AND connectionId=?
          AND capability=? AND resourceId=? AND active=0 RETURNING id`)
        for (const [id, item] of requested) {
          const restored = restore.get(localProjectId, connectionId, item.capability, item.resourceId)
          const binding = restored ?? store.bind({ ...item, connectionId, projectId: localProjectId })
          stage.run(visible.get(id)!, String(binding.id))
        }
        enqueueMetadata(db, localProjectId, connectionId, Date.now())
      }
    }
    observeInventory(db, connectionId, groups)
    const bindings = existing()
    const selected = bindings.filter(item => visible.has(key(item)))
      .map(({ capability, resourceId }) => ({ capability, resourceId }))
    const job = current.get(localProjectId, connectionId)
    const retiredBoards = job?.state === 'failed' && job.total === 0
    const verified = job && !retiredBoards && selected.length === bindings.length && Number(job.total) === selected.length
    const id = String(job?.id)
    const missing = bindings.filter(item => !visible.has(key(item)))
    const verificationError = missing.length ? [...new Set(missing.map(item => {
      const group = groups.find(g => g.capability === item.capability)
      return `${labels[item.capability]}: ${group && !group.ok ? group.message : 'saved resource not returned by ADO.'}`
    }))].join(' ') + ' Refresh Status to retry.' : undefined
    if (job && !verified && !action) {
      // A failed discovery must hide the snapshot, not turn a completed manual scan into a failed scan.
      db.prepare(`UPDATE syncJobs SET state='failed',lease=NULL,expires=NULL,publish=0,error=?
        WHERE id=? AND NOT (approval IS 'manual' AND state='completed')`).run(visibilityFailure, id)
    } else if (verified && job.state === 'completed' && !action) {
      // Recover preview.10 snapshots only after all bindings are visible and the last scan finished intact.
      db.prepare(`UPDATE syncJobs SET state='completed',error=NULL
        WHERE id=? AND approval='manual' AND state='failed' AND error=? AND lastSuccess IS NOT NULL
          AND started IS NULL AND checkpoint IS NULL AND lease IS NULL AND requested=0 AND publish=0
          AND NOT EXISTS (SELECT 1 FROM syncSteps WHERE job=? AND state<>'completed')
          AND (SELECT state FROM syncHistory WHERE job=? ORDER BY rowid DESC LIMIT 1 OFFSET 1)='completed'`)
        .run(id, visibilityFailure, id, id)
    }
    if (action) {
      if (!verified || !('selectionId' in body) || body.selectionId !== id)
        throw new DiscoveryError('Refresh requires the current authorized selection.', 403)
      if (action === 'publish' && (auth === 'demo' || !config?.publisher || config.selectionId !== id))
        throw new DiscoveryError('Wiki publishing is not enabled.', 403)
      if (action === 'retry') {
        const updated = db.prepare(`UPDATE syncJobs SET state='queued',checkpoint=NULL,due=0,attempts=0,
          error=NULL,requested=0,publish=0,lease=NULL,expires=NULL,pageIndex=0,
          processed=(SELECT count(*) FROM imports i JOIN syncSteps s ON s.binding=i.bindingId AND s.kind=i.kind
            WHERE s.job=syncJobs.id AND s.state='completed' AND i.seen=syncJobs.started)
          WHERE id=? AND state IN ('partial','failed') AND started IS NOT NULL
          AND (approval='manual' OR id=?) AND EXISTS(SELECT 1 FROM syncSteps WHERE job=? AND state='failed')`)
          .run(id, config?.selectionId ?? '', id)
        if (!updated.changes) throw new DiscoveryError('No failed operations to retry. Use Sync Now.', 409)
        db.prepare('DELETE FROM syncCursors WHERE jobId=?').run(id)
      } else if (auth !== 'demo' && config?.selectionId !== id) {
        if (job.state !== 'completed') throw new DiscoveryError('Wait for resource setup to complete.', 409)
        const updated = db.prepare(`UPDATE syncJobs SET approval='manual',state='queued',due=0,
          checkpoint=NULL,started=NULL,attempts=0,lease=NULL,expires=NULL,error=NULL,processed=0,
          publish=0,pageIndex=0,requested=0,publication=NULL,
          lastSuccess=CASE WHEN approval='manual' THEN lastSuccess ELSE NULL END,
          coveredThrough=CASE WHEN approval='manual' THEN coveredThrough ELSE NULL END,
          lastFull=CASE WHEN approval='manual' THEN lastFull ELSE NULL END
          WHERE id=? AND (approval IS NOT 'manual' OR state NOT IN ('queued','running','retry'))`).run(id)
        if (!updated.changes) throw new DiscoveryError('Sync already in progress.', 409)
        db.prepare('DELETE FROM syncSteps WHERE job=?').run(id)
      } else refresh(db, id, action === 'publish')
    }

    const sync = verified ? syncStatus(db, id, config) : undefined
    return {
      groups, selected, revision: revision(job?.id, bindings),
      ...(verificationError && { verificationError }),
      retiredBoards,
      ...(sync && { sync }),
      progress: verified ? {
        state: String(job.state), processed: Number(job.processed), total: Number(job.total),
        attempts: Number(job.attempts), updatedAt: Number(job.updatedAt),
        error: job.error === null ? null : String(job.error)
      } : null
    }
  })
}

export async function projectSources(db: DatabaseSync, ado: ReturnType<typeof discovery>, body: unknown,
                                     config?: SyncConfig): Promise<ProjectSource[]> {
  if (!object(body)) throw new DiscoveryError('Missing connection.', 400)
  const { auth, organization } = parseTarget(body)
  const session = await ado.test(body)
  if (body.accountId !== session.account.id || body.instanceId !== session.instanceId)
    throw new DiscoveryError('Account changed. Test the connection again.', 409)
  const scopes = db.prepare(`SELECT m.projectId,a.upstreamProject FROM metadataJobs m
    JOIN adoScopes a ON a.connectionId=m.connectionId WHERE a.auth=? AND a.organization=?
    AND a.accountId=? AND a.instanceId=? AND EXISTS (SELECT 1 FROM resourceBindings b
      WHERE b.projectId=m.projectId AND b.connectionId=m.connectionId AND b.active=1)`)
    .all(auth, organization, session.account.id, session.instanceId)
  const sources: ProjectSource[] = []
  for (const row of scopes) {
    const project = session.projects.find(item => item.id === row.upstreamProject)
    const localId = String(row.projectId)
    if (!project) {
      sources.push({ localId, upstream: 'Unavailable', resources: [], state: 'Access unverified',
        lastSuccess: null, warning: 'Check project membership and reconnect.' })
      continue
    }
    const result = await selection(db, ado, { ...body, projectId: project.id, localProjectId: localId }, false, config)
    const selected = new Set(result.selected.map(key))
    const resources = result.groups.flatMap(group => group.ok ? group.items.filter(item =>
      selected.has(key({ capability: group.capability, resourceId: item.id })))
      .map(item => `${labels[group.capability]}: ${item.name}`) : [])
    const sync = result.sync
    const failures = sync?.state === 'completed' ? db.prepare(`SELECT count(*) n FROM imports i
      JOIN resourceBindings b ON b.id=i.bindingId JOIN metadataJobs m ON m.projectId=b.projectId
      AND m.connectionId=b.connectionId WHERE m.id=? AND b.active=1 AND i.current=1
      AND i.kind='run' AND i.title LIKE '%: failed'`).get(sync.id)?.n : null
    sources.push({ localId, upstream: project.name, resources,
      state: result.progress?.state === 'completed' ? sync?.state ?? 'Not synced' : result.progress?.state ?? 'Access unverified',
      lastSuccess: sync?.lastSuccess ?? null,
      warning: !result.progress ? result.verificationError ?? 'Some sources could not be verified. Sync is paused.' :
        result.progress.error ?? sync?.error ?? (failures ? `${failures} failed builds in imported history.` : null) })
  }
  return sources
}

// Discovery lists candidates. A bound read additionally requires a current, matching local selection.
export async function boundResource(db: DatabaseSync, ado: ReturnType<typeof discovery>, body: unknown) {
  if (!body || typeof body !== 'object' || !('resource' in body) || !body.resource ||
      typeof body.resource !== 'object' || !('capability' in body.resource) || !('resourceId' in body.resource))
    throw new DiscoveryError('Specify a bound resource.', 400)
  const { capability, resourceId } = body.resource
  const { groups, selected } = await selection(db, ado, body, false)
  const group = groups.find(item => item.capability === capability)
  const resource = group?.ok && group.items.find(item => item.id === resourceId)
  if (!resource || !selected.some(item => item.capability === capability && item.resourceId === resourceId))
    throw new DiscoveryError('Resource is not bound or not visible.', 403)
  return resource
}
