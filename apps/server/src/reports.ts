import type { DatabaseSync } from 'node:sqlite'
import type { ResourceGroup, SelectionItem } from '../../shared'

const day = 86400000
const sections = [
  ['sourceControl', 'Repositories'], ['workItems', 'Work item types'],
  ['pipelines', 'Pipelines'], ['documents', 'Wikis']
] as const

export function escape(value: string) {
  return value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}[\]()<>!|#@~]/g, '\\$&')
}

export function observeInventory(db: DatabaseSync, connection: string, groups: ResourceGroup[], now = Date.now()) {
  const list = db.prepare('SELECT resourceId,name,visible FROM resourceInventory WHERE connectionId=? AND capability=?')
  const save = db.prepare(`INSERT INTO resourceInventory VALUES(?,?,?,?,1,?)
    ON CONFLICT(connectionId,capability,resourceId) DO UPDATE SET name=excluded.name,visible=1,
    changed=CASE WHEN visible=0 THEN excluded.changed ELSE changed END`)
  const hide = db.prepare(`UPDATE resourceInventory SET visible=0,changed=?
    WHERE connectionId=? AND capability=? AND resourceId=?`)
  for (const group of groups) {
    if (!group.ok) continue
    const args = [connection, group.capability]
    const prior = new Map(list.all(...args).map(row => [String(row.resourceId), row]))
    // An empty successful list is still a baseline. Resource IDs are always nonempty.
    const baseline = !prior.has('')
    if (baseline) save.run(...args, '', '', null)
    for (const item of group.items) {
      const old = prior.get(item.id)
      if (!old?.visible || old.name !== item.name) save.run(...args, item.id, item.name, baseline ? null : now)
      prior.delete(item.id)
    }
    for (const [id, row] of prior) if (id && row.visible) hide.run(now, ...args, id)
  }
}

function inventory(db: DatabaseSync, connection: string, groups: ResourceGroup[], selected: SelectionItem[], week: number) {
  const changes = db.prepare(`SELECT name,visible,changed FROM resourceInventory
    WHERE connectionId=? AND capability=? AND changed>=? ORDER BY changed DESC,name COLLATE NOCASE`)
  const text: string[] = []
  let source = ''
  for (const [kind, title] of sections) {
    const group = groups.find(g => g.capability === kind)
    if (!group?.ok) {
      text.push(`## ${title}\n\nInventory unavailable.`)
      continue
    }
    const ids = new Set(selected.filter(s => s.capability === kind).map(s => s.resourceId))
    const items = [...group.items].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
    const rows = items.map(item => `- ${escape(item.name)}${ids.has(item.id) ? ' · selected' : ''}`)
    const delta = changes.all(connection, kind, week).map(r =>
      `- ${new Date(Number(r.changed)).toISOString().slice(0, 10)} · ${r.visible ? 'Newly visible' : 'No longer visible'} · ${escape(String(r.name))}`)
    const summary = `Visible: ${items.length} · Selected: ${ids.size}`
    const recent = `### Visibility changes this week (UTC)\n\n${delta.join('\n') || 'No changes observed.'}`
    text.push(`## ${title}\n\n${summary}\n\n${rows.join('\n')}\n\n${recent}`)
    if (kind === 'sourceControl') source = `${summary}\n\n${recent}`
  }
  const caveat = 'Tracking starts at first discovery. Changes in visibility do not prove creation or deletion.'
  return { resources: `${caveat}\n\n${text.join('\n\n')}`, source: source && `${source}\n\n${caveat}` }
}

export function projectReports(db: DatabaseSync, project: string, connection: string,
                               groups: ResourceGroup[] | undefined, selected: SelectionItem[], now = Date.now()) {
  const date = new Date(now)
  const week = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - (date.getUTCDay() + 6) % 7)
  const month = new Date(now)
  month.setUTCDate(1)
  month.setUTCMonth(month.getUTCMonth() - 1)
  month.setUTCDate(Math.min(date.getUTCDate(), new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 0)).getUTCDate()))
  const windows = [['Past month', month.getTime()], ['Past 14 days', now - 14 * day], ['This week', week]] as const
  const days = Number(db.prepare('SELECT days FROM reportSettings WHERE id=1').get()!.days)
  const revisions = db.prepare(`SELECT i.bindingId,i.externalId,i.title,i.occurredAt,i.version,i.current,i.url
    FROM imports i JOIN resourceBindings b ON b.id=i.bindingId
    WHERE b.projectId=? AND b.connectionId=? AND b.active=1 AND i.kind='workItem'
      AND EXISTS (SELECT 1 FROM imports c WHERE c.bindingId=i.bindingId AND c.kind=i.kind
        AND c.externalId=i.externalId AND c.current=1)
    ORDER BY i.bindingId,i.externalId,CAST(i.version AS INTEGER)`).all(project, connection)
  const items: { link: string; created: number; solved: number[]; open: number }[] = []
  let created = 0, open = 0
  let solved: number[] = []
  let previous = ''
  for (const row of revisions) {
    const id = String(row.externalId)
    const key = `${row.bindingId}:${id}`
    if (previous !== key) {
      previous = key
      created = open = 0
      solved = []
    }
    const time = Date.parse(String(row.occurredAt))
    const title = String(row.title)
    const state = title.match(/\(([^()]*)\)$/)?.[1]?.trim().toLowerCase()
    if (row.version === '1' && Number.isFinite(time)) created = time
    if (state && ['closed', 'resolved', 'done', 'completed'].includes(state)) {
      if (open && Number.isFinite(time)) solved.push(time)
      open = 0
    } else if (!state || ['removed', 'cancelled', 'canceled', 'rejected'].includes(state)) {
      open = 0
    } else if (!open && Number.isFinite(time)) open = time
    if (row.current) items.push({ link: `[#${id} ${escape(title)}](<${row.url}>)`, created, solved, open })
  }
  const aged = items.filter(i => i.open && i.open <= now - days * day).sort((a, b) => a.open - b.open)
  const bottlenecks = `Unresolved for at least ${days} days · ${aged.length} items\n\n` +
    aged.map(i => `- ${Math.floor((now - i.open) / day)} days · ${i.link}`).join('\n')
  const stamp = (time: number) => new Date(time).toISOString().slice(0, 10)
  const periods = windows.map(([label, start]) => {
    const within = (time: number) => time >= start && time <= now
    const added = items.filter(i => within(i.created))
    const resolved = items.filter(i => i.solved.some(within))
    const summary = `${added.length} created · ${resolved.length} resolved`
    return { summary, text: `## ${label} (UTC) · ${summary}\n\n` +
      [...added.map(i => `- Created ${stamp(i.created)} · ${i.link}`),
        ...resolved.map(i => `- Resolved ${i.solved.filter(within).map(stamp).join(', ')} · ${i.link}`)].join('\n') }
  })
  const stats = db.prepare(`SELECT i.kind,count(*) n,sum(i.title LIKE '%: failed') failed FROM imports i
    JOIN resourceBindings b ON b.id=i.bindingId WHERE b.projectId=? AND b.connectionId=? AND b.active=1
    AND i.current=1 AND i.kind IN ('commit','run') AND i.occurredAt>=? AND i.occurredAt<=? GROUP BY i.kind`)
    .all(project, connection, new Date(week).toISOString(), date.toISOString())
  const runs = stats.find(r => r.kind === 'run')
  const has = (kind: SelectionItem['capability']) => selected.some(s => s.capability === kind)
  const status = [
    has('workItems') && `- Project management: ${periods[2]!.summary} · ${aged.length} unresolved for ${days}+ days`,
    has('sourceControl') && `- Source code: commits on selected default branches: ${stats.find(r => r.kind === 'commit')?.n ?? 0}`,
    has('pipelines') && `- CI/CD: completed runs: ${runs?.n ?? 0} · failed: ${runs?.failed ?? 0}`
  ].filter(Boolean)
  return {
    ...(groups && inventory(db, connection, groups, selected, week)),
    status: status.length ? `This week (UTC) · selected resources\n\n${status.join('\n')}` : '',
    progress: has('workItems') ? periods.map(p => p.text).join('\n\n') : '',
    bottlenecks: has('workItems') ? bottlenecks : ''
  }
}
