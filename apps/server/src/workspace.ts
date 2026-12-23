import type { DatabaseSync } from 'node:sqlite'
import type { Comparison, RecordPage, WikiPlan } from '../../shared'
import { DiscoveryError, object, parseTarget, type discovery } from './ado.ts'
import { selection } from './bindings.ts'
import { digest } from './imports.ts'
import { inspectPage, orderPages, outline, previews, publishPage } from './living-wiki.ts'
import { transaction } from './storage.ts'
import { projectReports } from './reports.ts'
import { applyApproval } from './sync.ts'
import { readConfig, type Publisher, type SyncConfig } from './sync-config.ts'

interface Settings {
  config: SyncConfig | undefined
  locked: boolean
  reader: boolean
  writer: boolean
  portal: string
}

export async function workspace(db: DatabaseSync, ado: ReturnType<typeof discovery>, body: unknown, settings: Settings) {
  if (!object(body)) throw new DiscoveryError('Choose a saved selection.', 400)
  const { auth, organization } = parseTarget(body)
  const { action, accountId, instanceId } = body
  const { sync, selected, groups: inventory, verificationError } = await selection(db, ado, body, false, settings.config)
  if (verificationError) throw new DiscoveryError(verificationError, inventory.some(g => !g.ok) ? 502 : 403)
  if (!sync || sync.id !== body.selectionId)
    throw new DiscoveryError('The saved selection changed or is not ready. Refresh Status in Connections.', 409)
  if (typeof accountId !== 'string' || typeof instanceId !== 'string')
    throw new DiscoveryError('Test the connection again to verify the account.', 403)
  const id = sync.id
  const row = db.prepare('SELECT projectId,connectionId FROM metadataJobs WHERE id=?').get(id)!
  const owner = `${row.projectId}:${row.connectionId}`
  if (action === 'records') {
    const { binding, kind, offset } = body
    const step = sync.steps.find(s => s.binding === binding && s.kind === kind)
    if (!step || !step.count || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
        !['completed', 'partial', 'failed'].includes(sync.state) || !sync.pages.length)
      throw new DiscoveryError('No verified records available. Refresh status.', 409)
    const scan = sync.state === 'completed' ? null : sync.started
    const records = db.prepare(`SELECT * FROM imports WHERE bindingId=? AND kind=? AND current=1
      AND (? IS NULL OR seen=?) ORDER BY occurredAt DESC,externalId LIMIT 51 OFFSET ?`)
      .all(step.binding, step.kind, scan, scan, offset)
    return { more: records.length > 50, records: records.slice(0, 50).map(r => ({
      title: String(r.title), url: String(r.url), date: r.occurredAt ? String(r.occurredAt) : null, id: String(r.externalId)
    })) } satisfies RecordPage
  }
  if (action === 'schedule') {
    if (auth === 'demo' || settings.locked || (settings.config && settings.config.selectionId !== id))
      throw new DiscoveryError('An existing schedule must be disabled by its administrator first.', 409)
    let next: SyncConfig | undefined
    if (body.enabled !== false) {
      if (!object(body.settings) || body.enabled !== true || !settings.reader || (body.settings.publisher && !settings.writer))
        throw new DiscoveryError('Provision independent reader and, for publishing, writer credentials at startup first.', 400)
      try {
        next = readConfig(JSON.stringify({ ...body.settings, selectionId: id, portal: settings.portal }))
      } catch (error) {
        if (!(error instanceof Error)) throw error
        throw new DiscoveryError(error.message, 400)
      }
      if (!next || [next.readerId, next.publisher?.accountId].some(value => value?.toLowerCase() === accountId.toLowerCase()))
        throw new DiscoveryError('Scheduled identities must differ from your connected account.', 400)
      if (next.publisher && selected.some(s => s.capability === 'documents' &&
          s.resourceId.toLowerCase() === next!.publisher!.wikiId.toLowerCase()))
        throw new DiscoveryError('Choose a Wiki outside the source selection.', 400)
    }
    return transaction(db, () => {
      if (db.prepare("SELECT 1 FROM syncJobs WHERE id=? AND state IN ('queued','running','retry')").get(id))
        throw new DiscoveryError('Wait for the current scan to finish.', 409)
      if (!next) {
        if (!db.prepare('DELETE FROM schedule WHERE job=?').run(id).changes)
          throw new DiscoveryError('No editable schedule.', 409)
        db.prepare("UPDATE syncJobs SET approval=NULL,state='disabled',publish=0 WHERE id=?").run(id)
      } else {
        const raw = { ...next, uniformReadAccess: true,
          publisher: next.publisher && { ...next.publisher, audienceApproved: true } }
        db.prepare('INSERT OR REPLACE INTO schedule VALUES(1,?,?)').run(id, JSON.stringify(raw))
        applyApproval(db, next)
      }
      return { enabled: !!next }
    })
  }
  const { layout } = body
  if (!sync.pages.length || (layout !== 'standard' && layout !== 'full'))
    throw new DiscoveryError('Complete a scan and choose a template first.', 409)
  const { destinationId: projectId, wikiId, root, paths } = body
  const sameWiki = typeof wikiId === 'string' && selected.some(s => s.capability === 'documents' &&
    s.resourceId.toLowerCase() === wikiId.toLowerCase())
  const validRoot = typeof root === 'string' && /^\/[a-z0-9][a-z0-9 _-]{0,70}$/i.test(root) && root === root.trim()
  if (sameWiki && !validRoot) throw new DiscoveryError('Choose a dedicated root page.', 400)
  const exclude = sameWiki && validRoot ? { wikiId, root } : undefined
  const evidence = exclude ? previews(db, String(row.projectId), String(row.connectionId),
    sync.state === 'completed' ? undefined : sync.started ?? undefined, exclude) : sync.pages
  const portal = new URL(settings.portal)
  portal.searchParams.set('project', String(row.projectId))
  const reports = sync.state === 'completed'
    ? projectReports(db, String(row.projectId), String(row.connectionId), inventory, selected) : undefined
  const pages = outline(evidence, layout, portal.href, sync.state !== 'completed', reports)
  const snapshot = digest(JSON.stringify([id, sync.lastSuccess, layout, exclude, pages]))
  if (action === 'generate') {
    const history = db.prepare('SELECT * FROM wikiHistory WHERE owner=? ORDER BY rowid DESC LIMIT 100').all(owner)
      .map(r => ({ time: Number(r.time), destination: String(r.destination), path: String(r.path), result: String(r.result) }))
    return { pages, snapshot, history } satisfies WikiPlan
  }
  if (auth !== 'entra' || sync.state !== 'completed' || body.snapshot !== snapshot ||
      !['compare', 'write'].includes(String(action)) || typeof projectId !== 'string' || typeof wikiId !== 'string' ||
      !/^[a-z0-9-]+$/i.test(wikiId) || !validRoot || !Array.isArray(paths) || !paths.length)
    throw new DiscoveryError('Use Entra, a current complete preview and a dedicated root page.', 409)
  const chosen = pages.filter(page => paths.includes(page.path))
  if (chosen.length !== paths.length || chosen.some(page => page.path &&
      !paths.includes(page.path.split('/').slice(0, -1).join('/'))))
    throw new DiscoveryError('Select valid pages including their parents.', 400)
  const groups = await ado.resources({ auth, organization, projectId, accountId, instanceId })
  const wikis = groups.find(g => g.capability === 'documents')
  if (wikis && !wikis.ok) throw new DiscoveryError(`Cannot list destination Wikis: ${wikis.message}`, 502)
  if (!wikis?.ok || !wikis.items.some(item => item.id === wikiId))
    throw new DiscoveryError('Destination Wiki is not visible.', 403)
  const remote = await ado.wikiClient(organization, instanceId, accountId)
  const target: Publisher = { accountId, projectId, wikiId, root, automatic: false }
  const active = () => !!db.prepare("SELECT 1 FROM syncJobs WHERE id=? AND state='completed' AND lastSuccess=?")
    .get(id, sync.lastSuccess)
  const versions: string[] = []
  const changes: Comparison['changes'] = []
  for (const page of chosen) {
    if (!active()) throw new DiscoveryError('Snapshot changed. Generate again.', 409)
    const { revision, before, identical } = await inspectPage(db, remote, owner, target, page, true)
    versions.push(revision)
    changes.push({ path: page.path, before, action: identical ? 'Unchanged' : before === null ? 'Create' : 'Replace' })
  }
  const token = digest(JSON.stringify([snapshot, target, paths, versions]))
  if (action === 'compare') return { token, changes } satisfies Comparison
  if (action !== 'write' || body.audienceApproved !== true || body.token !== token)
    throw new DiscoveryError('Review the latest changes and confirm the destination audience.', 409)
  let published = 0
  for (const [index, page] of chosen.entries()) {
    const result = await publishPage(db, remote, owner, target, page, active, versions[index]!)
    if (result === 'published') published++
  }
  const moved = await orderPages(remote, target, chosen, active)
  return { published, unchanged: chosen.length - published, moved }
}
