import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import type { Selection, SelectionItem } from '../../shared'
import { DiscoveryError, parseTarget, type discovery } from './ado.ts'
import { isReadCapability } from './connectors.ts'
import { enqueueMetadata } from './jobs.ts'
import { connections, transaction } from './storage.ts'
import { refresh, syncStatus } from './sync.ts'
import type { SyncConfig } from './sync-config.ts'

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
                                body: unknown, save: boolean, config?: SyncConfig, action?: 'refresh' | 'publish'): Promise<Selection> {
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
      if (!('revision' in body) || body.revision !== revision(current.get(localProjectId, connectionId)?.id, previous))
        throw new DiscoveryError('Selection changed elsewhere. Rediscover resources.', 409)
      const stage = db.prepare('UPDATE resourceBindings SET pendingName=? WHERE id=?')
      const remove = db.prepare('DELETE FROM resourceBindings WHERE id=?')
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
      for (const [id, item] of requested) {
        const binding = store.bind({ ...item, connectionId, projectId: localProjectId })
        stage.run(visible.get(id)!, binding.id)
      }
      enqueueMetadata(db, localProjectId, connectionId, Date.now())
    }
    const bindings = existing()
    const selected = bindings.filter(item => visible.has(key(item)))
      .map(({ capability, resourceId }) => ({ capability, resourceId }))
    const job = current.get(localProjectId, connectionId)
    const verified = job && selected.length === bindings.length && Number(job.total) === selected.length
    const id = String(job?.id)
    if (job && !verified && config?.selectionId === id && !action) {
      db.prepare(`UPDATE syncJobs SET state='failed',lease=NULL,expires=NULL,publish=0,
        error='Visibility changed. Verify access and refresh before continuing.' WHERE id=?`).run(id)
    }
    if (action) {
      if (!verified || !('selectionId' in body) || body.selectionId !== id ||
          (auth !== 'demo' && config?.selectionId !== id))
        throw new DiscoveryError('Refresh requires the current authorized selection.', 403)
      if (action === 'publish' && (auth === 'demo' || !config?.publisher))
        throw new DiscoveryError('Wiki publishing is not enabled.', 403)
      refresh(db, id, action === 'publish')
    }
    const sync = verified ? syncStatus(db, id, config) : undefined
    return {
      groups, selected, revision: revision(job?.id, bindings),
      ...(sync && { sync }),
      progress: verified ? {
        state: String(job.state), processed: Number(job.processed), total: Number(job.total),
        attempts: Number(job.attempts), updatedAt: Number(job.updatedAt),
        error: job.error === null ? null : String(job.error)
      } : null
    }
  })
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
