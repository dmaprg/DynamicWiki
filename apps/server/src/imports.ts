import { createHash } from 'node:crypto'
import { discovery, DiscoveryError, object } from './ado.ts'
import type { Page, ReadRequest, SourceRecord } from './connectors.ts'

export interface Scope {
  organization: string
  upstreamProject: string
  instanceId: string
  accountId: string
  auth: string
}

export type Remote = Awaited<ReturnType<ReturnType<typeof discovery>['background']>>
type Item = Record<string, unknown>

function invalid(): never {
  throw new DiscoveryError('Incomplete or unexpected Azure DevOps page.', 422)
}

function text(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  if (typeof value !== 'string' || !value.trim()) invalid()
  return value
}

function items(value: unknown): Item[] {
  if (!Array.isArray(value) || !value.every(object)) invalid()
  return value
}

export const streams = {
  sourceControl: ['commit', 'pullRequest', 'file'],
  workItems: ['workItem'],
  documents: ['page'],
  pipelines: ['pipeline', 'run']
} as const

export function digest(input: string) {
  return createHash('sha256').update(input).digest('hex')
}

export async function importPage(scope: Scope, request: ReadRequest, through: string,
                                 get?: Remote): Promise<Page<SourceRecord>> {
  const { binding, cursor, since, partition } = request
  const id = binding.resourceId
  const project = scope.upstreamProject
  const root = `https://dev.azure.com/${encodeURIComponent(scope.organization)}/${project}`
  const list: SourceRecord[] = []
  function add(kind: SourceRecord['kind'], key: unknown, title: unknown, url: string,
               date?: unknown, version?: unknown) {
    const externalId = text(key)
    const occurredAt = date == null ? null : new Date(text(date)).toISOString()
    list.push({
      resourceId: id, kind, namespace: JSON.stringify([project, kind === 'workItem' ? 'wit' : id]),
      externalId, title: text(title), occurredAt, url,
      version: version == null ? digest(JSON.stringify([title, occurredAt, url])) : text(version)
    })
  }
  function page(next?: string | null): Page<SourceRecord> {
    if (next != null && !next.trim()) invalid()
    return next == null ? { ok: true, records: list, complete: true, nextCursor: null, coveredThrough: through }
      : { ok: true, records: list, complete: false, nextCursor: next, coveredThrough: null }
  }
  if (scope.auth === 'demo') {
    const url = `https://example.invalid/${encodeURIComponent(id)}/${partition}`
    switch (partition) {
      case 'commit':
        if (!cursor) {
          add('commit', 'a123456', 'Add export filters', url, '2026-01-02')
          return page('second')
        }
        add('commit', 'b123456', 'Create project', url, '2026-01-01')
        break
      case 'pullRequest': add('pullRequest', 42, 'Export filters (completed)', url); break
      case 'file': add('file', '/src/export.ts', '/src/export.ts', url); break
      case 'workItem': add('workItem', id, `${id.slice(4)} · Export orders (Active)`, url, '2026-01-01', 2); break
      case 'page': add('page', 1, 'Onboarding', url); break
      case 'pipeline': add('pipeline', id, 'Customer CI', url); break
      case 'run': add('run', 17, 'Build 17: succeeded', url, '2026-01-02'); break
      default: invalid()
    }
    return page()
  }
  if (!get || (partition !== 'workItem' && !/^[a-z0-9-]+$/i.test(id))) invalid()
  const prefix = `${project}/_apis/`
  const repo = `git/repositories/${id}`
  const git = `${root}/_git/${id}`
  const limit = 100
  async function fetchPage(path: string, continuation?: string, operation?: string, query?: string) {
    let result
    try {
      result = await get!(prefix + path, continuation, query ? { query } : undefined)
    } catch (error) {
      if (operation && error instanceof DiscoveryError)
        throw new DiscoveryError(`${operation}: ${error.message}`, error.status, error.retryAfterMs)
      throw error
    }
    if (!object(result.data)) invalid()
    return { data: result.data, next: result.next }
  }
  if (partition === 'commit' || partition === 'pullRequest') {
    const offset = Number(cursor ?? 0)
    if (!Number.isSafeInteger(offset) || offset < 0) invalid()
    const range = `&searchCriteria.toDate=${encodeURIComponent(through)}` +
      (since ? `&searchCriteria.fromDate=${encodeURIComponent(since)}` : '')
    const path = partition === 'commit' ? `commits?searchCriteria.$top=${limit}&searchCriteria.$skip=${offset}${range}`
      : `pullrequests?searchCriteria.status=all&$top=${limit}&$skip=${offset}`
    const { data, next } = await fetchPage(`${repo}/${path}`)
    const rows = items(data.value)
    for (const row of rows) {
      if (partition === 'commit') {
        const sha = text(row.commitId)
        if (!object(row.committer)) invalid()
        add('commit', sha, text(row.comment).split('\n')[0], `${git}/commit/${sha}`, row.committer.date, sha)
      } else {
        if (!object(row.repository) || row.repository.id !== id) invalid()
        const pr = text(row.pullRequestId)
        add('pullRequest', pr, `${text(row.title)} (${text(row.status)})`, `${git}/pullrequest/${pr}`,
          row.closedDate ?? row.creationDate)
      }
    }
    if (next && !rows.length) invalid()
    return page(next || rows.length === limit ? String(offset + rows.length) : null)
  }
  if (partition === 'file') {
    const { data, next } = await fetchPage(`${repo}/items?recursionLevel=full`)
    if (next || data.isTruncated) invalid()
    for (const row of items(data.value)) {
      if (row.gitObjectType === 'tree') continue
      const path = text(row.path)
      add('file', path, path, `${git}?path=${encodeURIComponent(path)}&version=GC${text(row.commitId)}`, null, text(row.objectId))
    }
    return page()
  }
  if (partition === 'pipeline') {
    const { data, next } = await fetchPage(`build/definitions/${id}`)
    if (next || text(data.id) !== id) invalid()
    add('pipeline', id, data.name, `${root}/_build?definitionId=${id}`, null, text(data.revision))
    return page()
  }
  if (partition === 'run') {
    const range = since ? `&minTime=${encodeURIComponent(since)}` : ''
    const { data, next } = await fetchPage(`build/builds?definitions=${id}&$top=${limit}` +
      `&statusFilter=completed&queryOrder=finishTimeDescending&maxTime=${encodeURIComponent(through)}${range}`, cursor ?? undefined)
    for (const row of items(data.value)) {
      if (!object(row.definition) || text(row.definition.id) !== id) invalid()
      const run = text(row.id)
      add('run', run, `Build ${text(row.buildNumber)}: ${text(row.result)}`, `${root}/_build/results?buildId=${run}`, row.finishTime)
    }
    return page(next)
  }
  if (partition === 'page') {
    const { data, next } = await fetchPage(`wiki/wikis/${id}/pages?path=%2F&recursionLevel=full`)
    if (next || data.path !== '/') invalid()
    function visit(node: Item) {
      const path = text(node.path)
      if (path !== '/') add('page', node.id ?? path, path, `${root}/_wiki/wikis/${id}?pagePath=${encodeURIComponent(path)}`)
      if (node.subPages != null) for (const child of items(node.subPages)) visit(child)
    }
    visit(data)
    return page()
  }
  if (partition === 'workItem') {
    if (!id.startsWith('wit:')) throw new DiscoveryError('Select project work item types and save again.', 422)
    const type = text(id.slice(4))
    const quote = type.includes("'") ? '"' : "'"
    if (type.includes(quote) || /[\r\n]/.test(type)) invalid()
    // Query one ordered batch of IDs, then checkpoint each revision page independently.
    const resume: unknown = cursor ? JSON.parse(cursor) : { after: 0, ids: [], skip: 0, more: true }
    if (!object(resume) || !Array.isArray(resume.ids) || typeof resume.more !== 'boolean' ||
        typeof resume.after !== 'number' || !Number.isSafeInteger(resume.after) || resume.after < 0 ||
        typeof resume.skip !== 'number' || !Number.isSafeInteger(resume.skip) || resume.skip < 0) invalid()
    const { after, skip } = resume
    let more = resume.more
    let ids: unknown[] = resume.ids
    if (!ids.length) {
      const query = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project ` +
        `AND [System.WorkItemType] = ${quote}${type}${quote} AND [System.Id] > ${after} ORDER BY [System.Id] ASC`
      const result = await fetchPage(`wit/wiql?$top=${limit}`, undefined, 'Query project work items', query)
      if (result.next) invalid()
      ids = items(result.data.workItems).map(row => row.id)
      if (!ids.length) return page()
      more = ids.length === limit
    }
    let previous = after
    for (const value of ids) {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= previous) invalid()
      previous = value
    }
    const item = text(ids[0])
    const { data, next } = await fetchPage(`wit/workitems/${item}/revisions?$top=${limit}&$skip=${skip}`,
      undefined, 'Read work item revisions')
    const revisions = items(data.value)
    if (!revisions.length && skip === 0) invalid()
    for (const row of revisions) {
      if (text(row.id) !== item || !object(row.fields)) invalid()
      const fields = row.fields
      add('workItem', item, `${text(fields['System.Title'])} (${text(fields['System.State'])})`,
        `${root}/_workitems/edit/${item}`, fields['System.ChangedDate'], text(row.rev))
    }
    if (next || revisions.length === limit) {
      if (!revisions.length) invalid()
      return page(JSON.stringify({ after, ids, skip: skip + revisions.length, more }))
    }
    const following = ids.slice(1)
    return page(following.length || more ? JSON.stringify({ after: Number(item), ids: following, skip: 0, more }) : null)
  }
  return invalid()
}
