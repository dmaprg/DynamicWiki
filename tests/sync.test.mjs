import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { projectSources, selection } from '../apps/server/src/bindings.ts'
import { discovery, DiscoveryError } from '../apps/server/src/ado.ts'
import { claim, commitBatch } from '../apps/server/src/jobs.ts'
import { openDatabase, projects } from '../apps/server/src/storage.ts'
import { applyApproval, hook, processSync, recoverSteps, refresh, syncStatus } from '../apps/server/src/sync.ts'
import { readConfig, savedConfig } from '../apps/server/src/sync-config.ts'
import { workspace } from '../apps/server/src/workspace.ts'
import { digest, importPage } from '../apps/server/src/imports.ts'
import { observeInventory, projectReports } from '../apps/server/src/reports.ts'
import { orderPages } from '../apps/server/src/living-wiki.ts'

const data = (body, headers = {}) => Response.json(body, { headers })
const credentials = name => `Basic ${Buffer.from(`:${name}`).toString('base64')}`
const resources = ['sourceControl', 'workItems', 'documents', 'pipelines']
const upstream = '11111111-1111-4111-8111-111111111111'
const event = { id: 'event', eventType: 'git.push', resourceContainers: {
  project: { id: upstream }, collection: { id: 'instance' }
} }

async function fixture(t, capabilities = resources, auth = 'pat') {
  const dir = mkdtempSync(join(tmpdir(), 'dw-sync-'))
  const file = join(dir, 'db')
  const state = { db: openDatabase(file), now: Date.now() + 100, read: true, writes: 0, revisions: 0,
    wiki: new Map(), calls: [], commits: 101, fail: false, reader: 'reader', writer: 'publisher' }
  t.after(() => {
    state.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const scope = {
    localProjectId: projects(state.db).create('Local').id, auth, organization: 'org',
    projectId: upstream, instanceId: 'instance', accountId: 'viewer'
  }
  const resourceId = (capability, i) => capability === 'workItems' ? 'wit:Change Request' : String(i + 1)
  const provider = {
    async test() { return { instanceId: 'instance', account: { id: 'viewer' }, projects: [{ id: upstream }] } },
    async resources() {
      return capabilities.map((capability, i) => ({
        capability, ok: true, items: state.read ? [{ id: resourceId(capability, i), name: capability }] : []
      }))
    }
  }
  const selected = capabilities.map((capability, i) => ({ capability, resourceId: resourceId(capability, i) }))
  const saved = await selection(state.db, provider, { ...scope, selected, revision: null }, true)
  commitBatch(state.db, claim(state.db, state.now), () => state.now)
  const id = saved.sync.id
  const config = readConfig(JSON.stringify({ selectionId: id, readerId: 'reader', uniformReadAccess: true,
    publisher: { accountId: 'publisher', projectId: 'destination', wikiId: 'target', root: '/Demo', audienceApproved: true }
  }))
  async function send(url, options) {
    state.calls.push(url)
    const publisher = options.headers.Authorization === credentials('write')
    if (!publisher) assert.equal(options.headers.Authorization, credentials('read'))
    if (url.pathname.endsWith('/connectionData'))
      return data({ instanceId: 'instance', authenticatedUser: { id: publisher ? state.writer : state.reader } })
    if (publisher) {
      if (url.pathname.endsWith('/projects/destination')) return data({ id: 'destination', name: 'Devops' })
      if (url.pathname.endsWith('/wikis/target')) return data({ id: 'target', projectId: 'destination', name: 'Devops.wiki' })
      assert.equal(url.pathname, '/org/destination/_apis/wiki/wikis/target/pages')
      const path = url.searchParams.get('path')
      assert.ok(path.startsWith('/Demo/'))
      const current = state.wiki.get(path)
      if (options.method === 'PUT') {
        assert.equal(options.headers['If-Match'], current?.etag)
        const etag = `"${++state.writes}"`
        state.wiki.set(path, { etag, content: JSON.parse(options.body).content })
        return data({ path }, { etag })
      }
      return current ? data({ path, content: current.content }, { etag: current.etag }) : new Response(null, { status: 404 })
    }
    if (url.pathname.endsWith('/wit/wiql')) {
      assert.equal(options.method, 'POST')
      assert.equal(url.pathname, `/org/${upstream}/_apis/wit/wiql`)
      const { query } = JSON.parse(options.body)
      assert.match(query, /\[System.TeamProject\] = @project AND \[System.WorkItemType\] = 'Change Request'/)
      return data({ workItems: [{ id: 11 }] })
    }
    assert.equal(options.method, undefined)
    if (state.fail) return new Response(null, { status: state.fail, headers: { 'retry-after': '8' } })
    const path = url.pathname.split('/_apis/')[1]
    if (path === 'wit/workitemtypes') return data({ value: state.read ? [{ name: 'Change Request' }] : [] })
    const category = ['git/repositories', 'wit/workitemtypes', 'wiki/wikis', 'pipelines'].indexOf(path)
    if (category >= 0) return data({ value: state.read ? [{ id: category + 1, name: resources[category] }] : [] })
    switch (path) {
      case 'git/repositories/1/commits': {
        const offset = Number(url.searchParams.get('searchCriteria.$skip'))
        return data({ value: Array.from({ length: state.commits }, (_, i) => ({
          commitId: `sha${i}`, comment: `Title ${i}`, committer: { date: '2026-01-01' }
        })).slice(offset, offset + 100) })
      }
      case 'git/repositories/1/pullrequests':
        return data({ value: [{ repository: { id: '1' }, pullRequestId: 42, title: 'Merged feature', status: 'completed' }] })
      case 'git/repositories/1/items':
        return data({ value: [{ path: '/src/main.ts', objectId: 'blob', commitId: 'rev', gitObjectType: 'blob' }] })
      case 'wit/workitems/11/revisions':
        return data({ value: [1, 2].map(rev => ({ id: 11, rev, fields: {
          'System.Title': `Feature revision ${rev}`, 'System.State': 'Active'
        } })) })
      case 'wiki/wikis/3/pages':
        return data({ path: '/', subPages: [{ id: 7, path: '/Original', content: 'Private source page body' }] })
      case 'build/definitions/4': return data({ id: 4, name: 'Build', revision: 2 })
      case 'build/builds':
        return url.searchParams.get('continuationToken') === 'finish'
          ? data({ value: [{ id: 19, definition: { id: 4 }, result: 'failed', buildNumber: '19' }] })
          : data({ value: [] }, { 'x-ms-continuationtoken': 'finish' })
      default: throw new Error(`Unexpected request: ${path}`)
    }
  }
  const services = { config, reader: 'read', writer: 'write', send, clock: () => state.now }
  const step = () => processSync(state.db, services)
  const status = () => syncStatus(state.db, id, config)
  async function drain() {
    for (let i = 0; i < 60; i++) if (!await step()) return status()
    assert.fail('Worker did not become idle')
  }
  return { id, state, config, services, step, status, drain, scope, provider, saved }
}

test('work item pagination advances by ID and a type with no items completes normally', async () => {
  const scope = { auth: 'entra', upstreamProject: upstream, organization: 'org' }
  const binding = { resourceId: 'wit:Task' }
  const ids = []
  const get = async (path, cursor, payload) => {
    if (payload) {
      assert.match(payload.query, /\[System.WorkItemType\] = 'Task'/)
      const after = Number(payload.query.match(/\[System.Id\] > (\d+)/)[1])
      return { data: { workItems: ids.filter(id => id > after).slice(0, 100).map(id => ({ id })) } }
    }
    const id = Number(path.match(/workitems\/(\d+)/)[1])
    return { data: { value: [{ id, rev: 1, fields: { 'System.Title': 'Task', 'System.State': 'Active' } }] } }
  }
  const read = cursor => importPage(scope, { binding, cursor, partition: 'workItem' }, '2026-12-21', get)
  const empty = await read(null)
  assert.equal(empty.complete, true)
  assert.deepEqual(empty.records, [])
  ids.push(...Array.from({ length: 101 }, (_, i) => i * 3 + 1))
  let cursor = null
  const seen = []
  do {
    const result = await read(cursor)
    seen.push(...result.records.map(item => Number(item.externalId)))
    cursor = result.nextCursor
  } while (cursor && seen.length <= ids.length)
  assert.deepEqual(seen, ids)
})

test('project query failure is not treated as an empty work item type', async t => {
  const { state, services, drain } = await fixture(t, ['sourceControl', 'workItems'])
  const send = services.send
  services.send = (url, options) => url.pathname.endsWith('/wit/wiql')
    ? new Response(null, { status: 404 }) : send(url, options)
  const result = await drain()
  assert.equal(result.state, 'partial')
  assert.match(result.steps.find(step => step.kind === 'workItem').error, /404: Query project work items/)
  assert.equal(state.writes, 0)
})

test('preview.4 manual 404 recovers the failed operation and keeps previously committed records', async t => {
  const { id, state, scope, provider, services } = await fixture(t, ['sourceControl'], 'entra')
  state.reader = 'viewer'
  const ado = discovery(undefined, services.send, async () => credentials('read'))
  const body = { ...scope, selectionId: id }
  await selection(state.db, provider, body, false, undefined, 'refresh')
  const step = () => processSync(state.db, { manual: { id, ado }, clock: services.clock })
  await step()
  await step()
  state.db.exec(`DELETE FROM syncSteps;
    UPDATE syncJobs SET state='failed',error='Not found or not visible to this account.'`)
  recoverSteps(state.db)
  const status = syncStatus(state.db, id)
  assert.equal(status.steps[0].count, 101)
  assert.equal(status.steps[1].kind, 'pullRequest')
  assert.equal(status.steps[1].state, 'failed')
  assert.equal(status.steps[2].state, 'pending')
  await selection(state.db, provider, body, false, undefined, 'retry')
  for (let i = 0; i < 10 && await step(); i++) {}
  assert.equal(syncStatus(state.db, id).processed, 103)
})

test('missing resource operations continue, incomplete data is browsable and retry skips completed streams', async t => {
  const { id, state, services, scope, provider } = await fixture(t, ['sourceControl'], 'entra')
  state.reader = 'viewer'
  let missing = true
  const ado = discovery(undefined, (url, options) => missing && url.pathname.endsWith('/pullrequests')
    ? new Response(null, { status: 404 }) : services.send(url, options), async () => credentials('read'))
  const body = { ...scope, selectionId: id }
  const settings = { portal: 'http://127.0.0.1:8080/' }
  const drain = async () => {
    for (let n = 0; n < 20; n++) if (!await processSync(state.db, { manual: { id, ado }, clock: services.clock })) return
    assert.fail('Manual sync failed to stop')
  }
  await selection(state.db, provider, body, false, undefined, 'refresh')
  await drain()
  const partial = syncStatus(state.db, id)
  assert.equal(partial.state, 'partial')
  assert.equal(partial.lastSuccess, null)
  assert.match(partial.steps.find(s => s.kind === 'pullRequest').error, /404/)
  assert.equal(partial.steps.find(s => s.kind === 'file').state, 'completed')
  const query = { ...body, action: 'records', binding: partial.steps[0].binding, kind: 'commit', offset: 50 }
  assert.equal((await workspace(state.db, provider, query, settings)).records.length, 50)
  const plan = await workspace(state.db, provider, { ...body, layout: 'standard', action: 'generate' }, settings)
  assert.match(plan.pages[0].markdown, /Incomplete/)
  await assert.rejects(workspace(state.db, provider, { ...body, layout: 'standard', action: 'write',
    snapshot: plan.snapshot }, settings), { status: 409 })
  missing = false
  state.calls.length = 0
  await selection(state.db, provider, body, false, undefined, 'retry')
  await drain()
  const complete = syncStatus(state.db, id)
  assert.equal(complete.state, 'completed')
  assert.deepEqual(complete.history.map(h => h.state), ['completed', 'partial'])
  assert.ok(!state.calls.some(url => url.pathname.endsWith('/commits')))
  state.read = false
  await assert.rejects(workspace(state.db, provider, query, settings), { status: 403 })
})

test('search matches literal mixed text, exact IDs, current versions, UTC dates and bounded pages', async t => {
  const { id, state, scope, provider, drain, config } = await fixture(t)
  const search = (query, extra = {}) => workspace(state.db, provider,
    { ...scope, selectionId: id, action: 'search', query, ...extra }, { config })
  await assert.rejects(search('Title'), { status: 409 })
  const sync = await drain()
  state.db.prepare(`UPDATE imports SET title=? WHERE externalId='sha0'`).run('订单管理 MCT-123 Foo.Bar() "quoted"')
  for (const term of ['订单', '单', '订单管理', 'MCT-123', 'foo.bar()', '"quoted"']) {
    const page = await search(term)
    assert.deepEqual(page.records.map(r => r.id), ['sha0'])
  }
  assert.equal((await search('Foo OR Title')).records.length, 0)
  assert.equal((await search('sha1', { exact: true })).records.length, 1)
  assert.equal((await search('Title', { exact: true })).records.length, 0)
  assert.equal((await search('11', { exact: true, kind: 'workItem' })).records[0].version, '2')
  assert.equal((await search('Feature revision 1')).records.length, 0)
  assert.equal((await search('Private source page body')).records.length, 0)
  const binding = sync.steps.find(step => step.kind === 'commit').binding
  const filters = { binding, kind: 'commit', from: '2026-01-01', to: '2026-01-01' }
  const first = await search('Title', filters)
  const second = await search('Title', { ...filters, offset: 50 })
  assert.equal(first.more, true)
  assert.equal(second.more, false)
  assert.equal(new Set([...first.records, ...second.records].map(r => r.id)).size, 100)
  assert.equal((await search('Title', { from: '2026-01-02' })).records.length, 0)
  await assert.rejects(search('Title', { from: '2026-02-30' }), { status: 400 })
})

test('search isolates same-name records across projects and identities and fails closed after revocation', async t => {
  const { id, state, scope, provider, drain, config } = await fixture(t)
  await drain()
  const other = { ...scope, accountId: 'second', localProjectId: projects(state.db).create('Second').id,
    projectId: '22222222-2222-4222-8222-222222222222' }
  const second = { ...provider, test: async () => ({ instanceId: 'instance', account: { id: 'second' },
    projects: [{ id: other.projectId }] }) }
  const saved = await selection(state.db, second, { ...other, revision: null,
    selected: [{ capability: 'sourceControl', resourceId: '1' }] }, true)
  commitBatch(state.db, claim(state.db, Date.now() + 1000), () => Date.now())
  const otherId = saved.sync.id
  const binding = state.db.prepare('SELECT id FROM resourceBindings WHERE projectId=?').get(other.localProjectId).id
  state.db.prepare(`UPDATE syncJobs SET state='completed',approval='manual',lastSuccess=1 WHERE id=?`).run(otherId)
  state.db.prepare(`INSERT INTO imports VALUES (?,'commit','private','v2','Title 1','https://example.invalid/other',NULL,1,1)`).run(binding)
  const search = (ado, source, selectionId, extra = {}) => workspace(state.db, ado,
    { ...source, selectionId, action: 'search', query: 'Title 1', ...extra }, { config })
  const own = await search(provider, scope, id)
  assert.ok(own.records.length > 0 && own.records.every(r => r.id !== 'private'))
  const visible = await search(second, other, otherId)
  assert.deepEqual(visible.records.map(r => r.id), ['private'])
  assert.equal(visible.more, false)
  await assert.rejects(search(provider, scope, otherId), { status: 409 })
  await assert.rejects(search(provider, scope, id, { binding }), { status: 400 })
  await assert.rejects(search(second, scope, id), { status: 409 })
  state.read = false
  await assert.rejects(search(provider, scope, id), { status: 403 })
  await assert.rejects(search(second, other, otherId), { status: 403 })
})

test('MCT stays read-only for interactive and scheduled Wiki writes and page moves', async () => {
  const ado = discovery('writer', async (url, options) => {
    assert.equal(options.method, undefined)
    if (url.pathname.endsWith('/connectionData')) return data({ instanceId: 'instance', authenticatedUser: { id: 'viewer' } })
    if (url.pathname.endsWith(`/projects/${upstream}`)) return data({ id: upstream, name: 'McT' })
    return data({ id: '3', name: 'Other', projectId: upstream })
  }, async () => 'Bearer viewer')
  for (const get of [await ado.wikiClient('org', 'instance', 'viewer'), await ado.background('org', 'instance', 'viewer', true)]) {
    const api = `${upstream}/_apis/wiki/wikis/3`
    await assert.rejects(get(`${api}/pages?path=%2FLive`, undefined, { content: 'No', etag: null }), /read-only/)
    await assert.rejects(get(`${api}/pagemoves`, undefined, { path: '/Live', newPath: '/Live', newOrder: 1 }), /read-only/)
  }
})

test('MCT staging copies only reviewed Markdown, updates managed pages and blocks manual edits', async t => {
  const { id, state, scope, provider, drain, config } = await fixture(t, resources, 'entra')
  await drain()
  const destinationId = '22222222-2222-4222-8222-222222222222'
  const root = '/DynamicWiki-MCT-Live'
  const input = { ...scope, selectionId: id, layout: 'standard', destinationId, wikiId: 'target', root, copyOverview: true }
  const call = (action, extra = {}) => workspace(state.db, provider, { ...input, action, ...extra }, { portal: config.portal, config })
  const sourceResources = provider.resources
  provider.resources = async body => {
    if (body.projectId === destinationId) return [{ capability: 'documents', ok: true, items: [{ id: 'target', name: 'DevOps.wiki' }] }]
    const groups = await sourceResources()
    groups[2].items[0].name = 'MCT.wiki'
    return groups
  }
  const overview = '/MCT Overview'
  const setup = `${overview}/Dev Setup`
  const source = new Map([[overview, '# Welcome\n\n[Setup](/MCT%20Overview/Dev%20Setup#start)\n![A](/.attachments/a.png)'],
    [setup, '## Start\n\n`[demo](/foo)`\n```\n![demo](/.attachments/b.png)\n```'],
    [`${setup}/FAQ`, 'More details'], [`${overview}/Notes`, 'Notes']])
  const add = state.db.prepare(`INSERT INTO imports SELECT bindingId,kind,?,'v',?,url,occurredAt,seen,1 FROM imports WHERE kind='page' LIMIT 1`)
  for (const path of [...source.keys(), '/MCT Overview Extra', '/DynamicWiki-MCT-Live/Generated']) add.run(path, path)
  let project = 'Devops'
  let failure = 0
  const bodyReads = []
  provider.interactive = async () => async (path, cursor, write) => {
    assert.equal(write, undefined)
    if (path.startsWith('_apis/projects/')) {
      const id = path.split('/').at(-1)
      return { data: { id, name: id === upstream ? 'MCT' : project } }
    }
    if (!path.includes('?')) return { data: { id: path.split('/').at(-1), projectId: path.split('/')[0],
      name: path.startsWith(upstream) ? 'MCT.wiki' : 'DevOps.wiki', type: 'projectWiki', repositoryId: 'repo' } }
    assert.ok(path.startsWith(`${upstream}/_apis/wiki/wikis/3/pages?`))
    const query = new URLSearchParams(path.split('?')[1])
    assert.equal(query.get('includeContent'), 'true')
    const name = query.get('path')
    assert.ok(source.has(name))
    if (failure) throw new DiscoveryError('Cannot read source', failure)
    bodyReads.push(name)
    return { data: { path: name, content: source.get(name) } }
  }
  provider.wikiClient = async () => async (route, cursor, write) => {
    assert.ok(route.startsWith(`${destinationId}/_apis/wiki/wikis/target/pages?`))
    const path = new URLSearchParams(route.split('?')[1]).get('path')
    assert.ok(path === root || path.startsWith(`${root}/`))
    const current = state.wiki.get(path)
    if (write) {
      assert.equal(write.etag, current?.etag ?? null)
      state.wiki.set(path, { content: write.content, etag: String(++state.writes) })
    } else if (!current) throw new DiscoveryError('Missing', 404)
    const { content, etag } = state.wiki.get(path)
    return { data: { path, content }, etag }
  }
  await assert.rejects(call('generate', { root: '/DynamicWiki-MCT' }), { status: 403 })
  project = 'MCT'
  await assert.rejects(call('generate'), { status: 403 })
  project = 'Devops'
  await call('generate', { copyOverview: false })
  assert.equal(bodyReads.length, 0)
  for (failure of [403, 404, 429]) await assert.rejects(call('generate'), { status: failure })
  failure = 0
  const plan = await call('generate')
  assert.equal(plan.importedCount, 4)
  assert.deepEqual(new Set(bodyReads), new Set(source.keys()))
  const copied = path => plan.pages.find(p => p.importedFrom === path)
  assert.equal(copied(setup).markdown, source.get(setup))
  assert.match(copied(`${setup}/FAQ`).path, /Getting Started\/Development Setup\/Dev Setup\/FAQ$/)
  assert.match(copied(overview).markdown, /\/DynamicWiki-MCT-Live\/02\.%20Getting%20Started\/Development%20Setup\/Dev%20Setup#start/)
  assert.ok(copied(overview).markdown.includes(`org/${upstream}/_apis/git/repositories/repo/items?path=%2F.attachments%2Fa.png`))
  assert.ok(plan.pages.every(p => !p.markdown.includes('Related Wiki links')))
  const notes = `${overview}/Notes`
  const dest = `${root}/Imported${notes}`
  input.paths = ['', 'Imported', `Imported${overview}`, `Imported${notes}`]
  input.snapshot = plan.snapshot
  input.audienceApproved = true
  state.wiki.set(`${root}/Manual`, { content: 'Keep' })
  const publish = async () => call('write', { token: (await call('compare')).token })
  assert.equal((await publish()).published, 4)
  assert.equal((await publish()).unchanged, 4)
  source.set(notes, 'Revised')
  await assert.rejects(call('compare'), /Source content/)
  input.snapshot = (await call('generate')).snapshot
  assert.equal((await publish()).published, 1)
  assert.equal(state.wiki.get(dest).content, 'Revised')
  const review = await call('compare')
  state.wiki.set(dest, { content: 'Human edit', etag: 'manual' })
  await assert.rejects(call('write', { token: review.token }), { status: 409 })
  assert.equal((await call('compare')).changes.at(-1).action, 'Review')
  await assert.rejects(publish(), /protected/)
  state.db.prepare('UPDATE imports SET current=0 WHERE title=?').run(notes)
  input.snapshot = (await call('generate')).snapshot
  input.paths.pop()
  assert.equal((await publish()).published, 0)
  assert.equal(state.wiki.get(dest).content, 'Human edit')
  assert.equal(state.wiki.get(`${root}/Manual`).content, 'Keep')
})

test('Entra publication recreates deleted pages, replaces reviewed edits and preserves unrelated pages', async t => {
  const { id, state, scope, provider, drain, config } = await fixture(t, resources, 'entra')
  await drain()
  const settings = { portal: config.portal, config }
  const destinationId = '22222222-2222-4222-8222-222222222222'
  const input = { ...scope, selectionId: id, layout: 'standard', destinationId, wikiId: 'target',
    root: '/DynamicWiki-MCT-Live', paths: ['', '01. Project Overview'] }
  let allow = false
  const source = provider.resources
  provider.resources = async body => body.projectId === destinationId
    ? [{ capability: 'documents', ok: true, items: [{ id: 'target', name: 'Destination' }] }] : source()
  provider.wikiClient = discovery(undefined, async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer viewer')
    if (url.pathname.endsWith('/connectionData'))
      return data({ instanceId: 'instance', authenticatedUser: { id: 'viewer' } })
    if (url.pathname.endsWith(`/projects/${destinationId}`)) return data({ id: destinationId, name: 'Devops' })
    if (url.pathname.endsWith('/wikis/target')) return data({ id: 'target', projectId: destinationId, name: 'Devops.wiki' })
    assert.equal(url.pathname, `/org/${destinationId}/_apis/wiki/wikis/target/pages`)
    const path = url.searchParams.get('path')
    const current = state.wiki.get(path)
    if (!options.method) return current ? data({ path, content: current.content }, { etag: current.etag }) :
      new Response(null, { status: 404 })
    if (!allow) return new Response(null, { status: 403 })
    assert.equal(options.method, 'PUT')
    if (current) assert.equal(options.headers['If-Match'], current.etag)
    else assert.equal(options.headers['If-None-Match'], '*')
    const etag = `"${++state.writes}"`
    state.wiki.set(path, { etag, content: JSON.parse(options.body).content })
    return data({ path }, { etag })
  }, async auth => { assert.equal(auth, 'entra'); return 'Bearer viewer' }).wikiClient
  const call = (action, extra = {}) => workspace(state.db, provider, { ...input, action, ...extra }, settings)
  const plan = await call('generate')
  assert.equal(plan.pages.length, 34)
  const page = title => plan.pages.find(p => p.path.endsWith('/' + title)).markdown
  assert.equal(page('Build and Test'), '# Build and Test')
  assert.equal(page('Development Setup'), '# Development Setup')
  assert.match(page('Pipeline Index'), /Build 19: failed/)
  assert.doesNotMatch(page('Current Status'), /Build 19/)
  assert.deepEqual(plan.pages.filter(p => p.markdown.includes('?project=')).map(p => p.path), [''])
  assert.match(plan.pages[0].markdown, new RegExp(`project=${scope.localProjectId}`))
  assert.ok(!plan.pages.some(p => p.path.includes('Search Project Knowledge')))
  assert.ok(plan.pages.some(page => page.markdown.includes('Merged feature')))
  const full = await call('generate', { layout: 'full' })
  assert.equal(full.pages.filter(p => /^\d\d\. [^/]+$/.test(p.path)).length, 19)
  assert.equal(new Set(full.pages.map(p => p.path)).size, 295)
  input.snapshot = plan.snapshot
  const comparison = await call('compare')
  assert.equal(state.writes, 0)
  input.token = comparison.token
  await assert.rejects(call('write'), { status: 409 })
  input.audienceApproved = true
  await assert.rejects(call('write'), { status: 403 })
  allow = true
  await assert.rejects(call('write', { paths: [''] }), { status: 409 })
  assert.equal((await call('write')).published, 2)
  assert.equal((await call('generate')).history.length, 2)
  const unrelated = `${input.root}/Personal notes`
  state.wiki.set(unrelated, { etag: '"notes"', content: 'Keep this' })
  state.wiki.set(input.root, { etag: '"edited"', content: 'Human changes' })
  const edited = await call('compare')
  assert.equal(edited.changes[0].before, 'Human changes')
  assert.deepEqual(edited.changes.map(c => c.action), ['Replace', 'Unchanged'])
  state.wiki.get(input.root).content = 'Changed after review'
  await assert.rejects(call('write', { token: edited.token }), { status: 409 })
  assert.equal(state.writes, 2)
  assert.equal((await call('write', { token: (await call('compare')).token })).published, 1)
  assert.equal(state.wiki.get(input.root).content, plan.pages[0].markdown)
  assert.equal(state.wiki.get(unrelated).content, 'Keep this')
  state.wiki.clear()
  const deleted = await call('compare')
  assert.deepEqual(deleted.changes.map(c => c.action), ['Create', 'Create'])
  assert.equal((await call('write', { token: deleted.token })).published, 2)
  assert.deepEqual([...state.wiki.keys()], [input.root, `${input.root}/01. Project Overview`])
  const newRoot = '/Another'
  state.wiki.set(newRoot, { etag: '"old"', content: 'Existing page' })
  const existing = await call('compare', { root: newRoot })
  assert.deepEqual(existing.changes.map(c => c.action), ['Replace', 'Create'])
  assert.equal((await call('write', { root: newRoot, token: existing.token })).published, 2)
})

test('interactive publishing excludes the entire destination Wiki and routes other Wiki links once', async t => {
  const { id, state, scope, provider, drain, config } = await fixture(t, resources, 'entra')
  await drain()
  const input = { ...scope, selectionId: id, layout: 'standard', destinationId: upstream,
    wikiId: '3', root: '/Live_1', paths: [''] }
  const call = (action, extra = {}) => workspace(state.db, provider, { ...input, action, ...extra }, { portal: config.portal, config })
  const insert = state.db.prepare(`INSERT INTO imports SELECT bindingId,kind,?,version,?,url,occurredAt,seen,current
    FROM imports WHERE kind='page' AND title='/Original'`)
  for (const path of ['/Live_1', '/LIVE_1/Generated', '/Live_10', '/LiveX1', '/Development Setup/Tools', '/Build instructions'])
    insert.run(path, path)
  const plan = await call('generate')
  const text = plan.pages.map(p => p.markdown).join('\n')
  assert.doesNotMatch(text, /Original|LiveX1|Generated|Related Wiki links|\/_wiki\/wikis\//)
  assert.equal(state.db.prepare("SELECT count(*) n FROM imports WHERE kind='page'").get().n, 7)
  for (const layout of ['standard', 'full']) {
    const other = await call('generate', { wikiId: 'another', layout })
    const containing = value => other.pages.filter(p => p.markdown.includes(value)).map(p => p.path.split('/').at(-1))
    assert.deepEqual(containing('/Original'), [layout === 'full' ? 'Related Wiki Pages' : 'Related Resources'])
    assert.deepEqual(containing('/Development Setup/Tools'), [layout === 'full' ? 'Environment Setup' : 'Development Setup'])
    assert.deepEqual(containing('/Build instructions'), [layout === 'full' ? 'Local Build and Run' : 'Build and Test'])
    assert.deepEqual(containing('Private source page body'), [])
  }
  provider.wikiClient = async () => async (route, cursor, write) => {
    assert.equal(new URLSearchParams(route.split('?')[1]).get('path'), input.root)
    if (!write) throw new DiscoveryError('Not found', 404)
    assert.equal(write.etag, null)
    state.writes++
    return { data: { path: input.root }, etag: '"1"' }
  }
  input.snapshot = plan.snapshot
  await assert.rejects(call('compare', { root: '/Other' }), { status: 409 })
  await assert.rejects(call('compare', { root: '/' }), { status: 400 })
  const review = await call('compare')
  assert.equal(state.writes, 0)
  assert.equal((await call('write', { token: review.token, audienceApproved: true })).published, 1)
})

test('reviewed managed repository rename moves children, preserves manual pages and reports real progress', async t => {
  const { id, state, scope, provider, drain, config } = await fixture(t, resources, 'entra')
  await drain()
  const reports = []
  const settings = { portal: config.portal, config, progress: progress => reports.push(progress) }
  const input = { ...scope, selectionId: id, layout: 'standard', destinationId: upstream, wikiId: '3', root: '/Live' }
  const call = (action, extra = {}) => workspace(state.db, provider, { ...input, action, ...extra }, settings)
  const plan = await call('generate')
  assert.equal(plan.linkCount, 0)
  const folder = plan.pages.find(p => p.path === '04. Source Code/sourceControl')
  assert.match(folder.legacyFolder, /^04\. Source Code\/Repository [a-f0-9]{12}$/)
  assert.ok(!plan.pages.some(p => /Repository [a-f0-9]{12}/.test(p.path)))
  const old = `/Live/${folder.legacyFolder}`
  const named = `/Live/${folder.path}`
  const owner = state.db.prepare('SELECT projectId || ? || connectionId key FROM metadataJobs WHERE id=?').get(':', id).key
  const route = path => `${upstream}/_apis/wiki/wikis/3/pages?path=${encodeURIComponent(path)}`
  const pagePaths = ['', '04. Source Code', folder.path, `${folder.path}/Summary`]
  input.paths = pagePaths
  input.snapshot = plan.snapshot
  for (const path of pagePaths) {
    const key = (path ? `/Live/${path}` : '/Live').replace(named, old)
    const content = plan.pages.find(p => p.path === path).markdown
    state.wiki.set(key, { content, etag: '"v1"' })
    state.db.prepare('INSERT INTO publications VALUES(?,?,?,?,1,NULL)').run(route(key), owner, digest(content), '"v1"')
  }
  state.wiki.set(`${old}/Notes`, { content: 'Do not change', etag: '"manual"' })
  provider.wikiClient = async () => async (path, cursor, move) => {
    if (move) {
      assert.match(path, /\/pagemoves$/)
      assert.deepEqual(move, { path: old, newPath: named, newOrder: 2 })
      for (const [key, value] of [...state.wiki]) if (key === old || key.startsWith(old + '/')) {
        state.wiki.set(key.replace(old, named), value)
        state.wiki.delete(key)
      }
      return { data: {} }
    }
    const key = new URLSearchParams(path.split('?')[1]).get('path')
    const page = state.wiki.get(key)
    if (!page) throw new DiscoveryError('Not found', 404)
    return { data: { path: key, content: page.content, order: 2 }, etag: page.etag }
  }
  state.wiki.set(named, { content: 'Existing', etag: '"other"' })
  await assert.rejects(call('compare'), /name conflict/)
  state.wiki.delete(named)
  const review = await call('compare')
  assert.deepEqual(review.renames, [{ from: folder.legacyFolder, to: folder.path }])
  input.token = review.token
  input.audienceApproved = true
  await assert.rejects(call('write'), { status: 409 })
  assert.ok(state.wiki.has(old))
  reports.length = 0
  const result = await call('write', { renamesApproved: true })
  assert.equal(result.renamed, 1)
  assert.equal(result.unchanged, 4)
  assert.deepEqual(reports.filter(r => r.phase === 'Publishing').map(r => r.completed), [0, 1, 2, 3, 4])
  assert.equal(reports.at(-1).phase, 'Ordering pages')
  assert.equal(state.wiki.get(`${named}/Notes`).content, 'Do not change')
  assert.ok(!state.wiki.has(old))
  assert.ok(state.db.prepare('SELECT 1 FROM publications WHERE target=?').get(route(`${named}/Summary`)))
  assert.deepEqual((await call('compare')).renames, [])
})

test('order selected siblings numerically and alphabetically without moving unrelated pages', async () => {
  const tree = new Map([['/Live', ['10. Last', 'Other', '2. First']], ['/Live/2. First', ['Z', 'A']]])
  const moved = []
  const get = async (route, cursor, move) => {
    if (!move) {
      const path = new URLSearchParams(route.split('?')[1]).get('path')
      return { data: { path, subPages: tree.get(path).map((name, order) => ({ path: `${path}/${name}`, order })) } }
    }
    assert.match(route, /\/pagemoves$/)
    assert.equal(move.path, move.newPath)
    const list = tree.get(move.path.slice(0, move.path.lastIndexOf('/')))
    const name = move.path.split('/').at(-1)
    list.splice(list.indexOf(name), 1)
    list.splice(move.newOrder, 0, name)
    moved.push(name)
  }
  const publish = () => orderPages(get, { projectId: 'p', wikiId: 'w', root: '/Live' },
    ['', '2. First', '10. Last', '2. First/Z', '2. First/A'].map(path => ({ path })), () => true)
  assert.equal(await publish(), 2)
  assert.deepEqual(moved, ['2. First', 'A'])
  assert.equal(await publish(), 0)
})

test('project reports distinguish visibility, resolution transitions and unresolved age', async t => {
  const { state, scope, saved } = await fixture(t)
  const db = state.db
  const { connectionId, id } = db.prepare("SELECT connectionId,id FROM resourceBindings WHERE capability='workItems'").get()
  const now = Date.parse('2026-12-21T18:00:00Z')
  const groups = [{ capability: 'sourceControl', ok: true, items: [{ id: 'other', name: 'New repo' }] }]
  observeInventory(db, connectionId, groups, now)
  observeInventory(db, connectionId, [{ capability: 'sourceControl', ok: false }], now)
  const add = db.prepare("INSERT INTO imports VALUES(?,'workItem',?,?,?,'https://example.org',?,0,?)")
  add.run(id, '1', '1', 'Old (Active)', '2026-12-01T00:00:00Z', 1)
  add.run(id, '2', '1', 'Recent (Active)', '2026-12-12T00:00:00Z', 0)
  add.run(id, '2', '2', 'Recent (Resolved)', '2026-12-20T00:00:00Z', 0)
  add.run(id, '2', '3', 'Recent (Closed)', '2026-12-21T10:00:00Z', 0)
  add.run(id, '2', '4', 'Reopened (Active)', '2026-12-21T12:00:00Z', 1)
  add.run(id, '3', '1', 'Today (Active)', '2026-12-21T01:00:00Z', 1)
  const report = () => projectReports(db, scope.localProjectId, connectionId, groups, saved.selected, now)
  const result = report()
  assert.match(result.source, /Newly visible · New repo/)
  assert.match(result.source, /No longer visible · sourceControl/)
  assert.match(result.resources, /New repo/)
  assert.match(result.progress, /Past month .*3 created · 1 resolved/)
  assert.match(result.progress, /Past 14 days .*2 created · 1 resolved/)
  assert.match(result.progress, /This week .*1 created · 0 resolved/)
  assert.match(result.bottlenecks, /Old/)
  assert.doesNotMatch(result.bottlenecks, /Reopened|Today/)
  db.exec('UPDATE reportSettings SET days=21')
  assert.doesNotMatch(report().bottlenecks, /Old/)
})

test('web schedules require independent credentials, persist intervals and can be disabled', async t => {
  const { id, state, scope, provider } = await fixture(t)
  const settings = { reader: false, writer: false, portal: 'http://127.0.0.1:8080/' }
  const input = { ...scope, action: 'schedule', selectionId: id, enabled: true,
    settings: { readerId: 'reader', uniformReadAccess: true, minutes: 60 } }
  const save = () => workspace(state.db, provider, input, settings)
  await assert.rejects(save(), { status: 400 })
  settings.reader = true
  await save()
  assert.equal(savedConfig(state.db).minutes, 60)
  assert.equal(savedConfig(state.db).selectionId, id)
  state.db.prepare("UPDATE syncJobs SET state='completed' WHERE id=?").run(id)
  input.enabled = false
  await save()
  assert.equal(savedConfig(state.db), undefined)
  assert.equal(syncStatus(state.db, id).scheduled, false)
})

test('Entra manual sync runs once, checks identity on every page and never publishes', async t => {
  const { id, state, services, scope, provider, saved } = await fixture(t, resources, 'entra')
  const ado = discovery(undefined, services.send, async auth => {
    assert.equal(auth, 'entra')
    return credentials('read')
  })
  const start = () => selection(state.db, provider, { ...scope, selectionId: id }, false, undefined, 'refresh')
  const step = () => processSync(state.db, { manual: { id, ado }, clock: services.clock })
  assert.equal(saved.sync.state, 'ready')
  state.reader = 'viewer'
  await start()
  await assert.rejects(start(), { status: 409 })
  assert.equal(await processSync(state.db, {}), false)
  await step()
  state.reader = 'another-user'
  await step()
  assert.equal(syncStatus(state.db, id).state, 'failed')
  state.reader = 'viewer'
  await start()
  for (let i = 0; i < 25 && await step(); i++) {}
  const status = syncStatus(state.db, id)
  assert.equal(status.state, 'completed')
  assert.equal(status.scheduled, false)
  assert.equal(status.pages.length, 7)
  assert.equal(state.writes, 0)
  const [summary] = await projectSources(state.db, provider, scope)
  assert.equal(summary.resources.length, 4)
  assert.match(summary.warning, /failed builds/)
  state.now += 86400000
  assert.equal(await step(), false)
  assert.equal(await processSync(state.db, { clock: services.clock }), false)
  state.read = false
  await assert.rejects(start(), { status: 403 })
  assert.deepEqual((await projectSources(state.db, provider, scope))[0].resources, [])
  const generate = () => workspace(state.db, provider, { ...scope, action: 'generate', layout: 'standard',
    selectionId: id }, { portal: 'http://127.0.0.1:8080/' })
  await assert.rejects(generate(), /saved resource not returned/)
  assert.equal(syncStatus(state.db, id).state, 'completed')
  state.read = true
  assert.ok((await generate()).pages.length)
  state.db.prepare(`UPDATE syncJobs SET state='failed',error='Visibility changed. Verify access and refresh before continuing.'
    WHERE id=?`).run(id)
  state.read = false
  await assert.rejects(generate(), /saved resource not returned/)
  assert.equal(syncStatus(state.db, id).state, 'failed')
  state.read = true
  assert.ok((await generate()).pages.length)
  assert.equal(syncStatus(state.db, id).lastSuccess, status.lastSuccess)
})

test('unchanged selection preserves approval; removing retains history until explicitly deleted', async t => {
  const { id, state, config, scope, provider, saved, drain } = await fixture(t, ['sourceControl'])
  applyApproval(state.db, config)
  await drain()
  const save = (selected, revision, deleteHistory = false) =>
    selection(state.db, provider, { ...scope, selected, revision, deleteHistory }, true, config)
  const same = await save(saved.selected, saved.revision)
  assert.equal(same.sync.id, id)
  assert.equal(same.sync.state, 'completed')
  const paused = await save([], same.revision)
  const records = () => state.db.prepare('SELECT count(*) n FROM imports').get().n
  assert.ok(records() > 0)
  assert.equal(paused.sync, undefined)
  assert.deepEqual(await projectSources(state.db, provider, scope), [])
  const restored = await save(saved.selected, paused.revision)
  assert.equal(restored.sync.scheduled, false)
  assert.ok(records() > 0)
  await save([], restored.revision, true)
  assert.equal(records(), 0)
})

test('bound imports resume after restart, retain revisions and expose links, not source Wiki text', async t => {
  const { id, state, step, status, drain, scope, provider, config } = await fixture(t)
  assert.equal(await processSync(state.db, {}), false)
  while (!state.calls.some(u => u.pathname.endsWith('/commits'))) assert.ok(await step())
  assert.equal(state.db.prepare("SELECT count(*) n FROM imports WHERE kind='commit'").get().n, 100)
  assert.deepEqual(status().pages, [])
  const file = state.db.location()
  state.db.close()
  state.db = openDatabase(file)
  const result = await drain()
  assert.equal(result.state, 'completed', result.error)
  assert.deepEqual(state.calls.filter(u => u.pathname.endsWith('/commits')).map(u => u.searchParams.get('searchCriteria.$skip')), ['0', '100'])
  assert.equal(result.pages.length, 7)
  assert.ok(result.pages.some(p => p.label === 'Pipelines · pipelines'))
  assert.ok(result.pages.some(p => p.label === 'Wiki · documents'))
  assert.ok(result.pages.some(p => p.label === 'Work items · workItems'))
  const text = result.pages.map(p => p.markdown).join('\n')
  for (const item of ['101 commits', 'Feature revision 2', 'Merged feature', 'Build 19: failed', 'src/main.ts', '/Original'])
    assert.ok(text.includes(item), item)
  assert.doesNotMatch(text, /Private source page body|Feature revision 1/)
  assert.equal(state.db.prepare("SELECT count(*) n FROM imports WHERE kind='workItem'").get().n, 2)
  assert.equal(state.writes, 0)
  state.read = false
  assert.equal((await selection(state.db, provider, scope, false, config)).sync, undefined)
  assert.equal(status().state, 'failed')
  await assert.rejects(selection(state.db, provider, { ...scope, selectionId: id }, false, config, 'publish'), { status: 403 })
})

test('out-of-order hints cannot roll back coverage and polling recovers an unannounced commit', async t => {
  const { state, services, config, drain } = await fixture(t, ['sourceControl'])
  const send = services.send
  const commits = []
  services.send = async (url, options) => {
    if (!url.pathname.endsWith('/commits')) return send(url, options)
    const start = Date.parse(url.searchParams.get('searchCriteria.fromDate') ?? '1970-01-01')
    const end = Date.parse(url.searchParams.get('searchCriteria.toDate'))
    return data({ value: commits.filter(c => start <= Date.parse(c.committer.date) && Date.parse(c.committer.date) <= end) })
  }
  const initial = await drain()
  const delayed = new Date(initial.coveredThrough - 1000).toISOString()
  state.now += 5000
  const recent = new Date(state.now).toISOString()
  commits.push({ commitId: 'new', comment: 'New', committer: { date: recent } })
  const hint = { ...event, createdDate: recent }
  assert.ok(hook(state.db, hint, config).queued)
  const latest = await drain()
  state.now += 5000
  assert.ok(hook(state.db, { ...event, id: 'late', createdDate: delayed }, config).queued)
  assert.equal(hook(state.db, hint, config).queued, false)
  assert.ok((await drain()).coveredThrough >= latest.coveredThrough)
  commits.push({ commitId: 'missed', comment: 'Missed', committer: { date: delayed } })
  state.now += 900001
  assert.equal((await drain()).state, 'completed')
  assert.deepEqual(state.db.prepare("SELECT externalId FROM imports WHERE kind='commit' ORDER BY externalId")
    .all().map(r => r.externalId), ['missed', 'new'])
})

test('event deduplication, overlap, retries and complete-scan reconciliation preserve history', async t => {
  const { state, step, status, config, drain } = await fixture(t, ['sourceControl'])
  await drain()
  const initial = status().lastSuccess
  state.now += 15000
  state.commits = 1
  assert.throws(() => hook(state.db, { ...event, resourceContainers: { project: { id: 'other' } } }, config))
  assert.ok(hook(state.db, event, config).queued)
  assert.equal(hook(state.db, event, config).queued, false)
  state.fail = 429
  await step()
  assert.equal(status().state, 'retry')
  assert.equal(status().lastSuccess, initial)
  assert.equal(await step(), false)
  state.now += 8000
  state.fail = false
  await drain()
  assert.ok(state.calls.some(url => url.searchParams.has('searchCriteria.fromDate')))
  const current = () => state.db.prepare("SELECT count(*) n FROM imports WHERE kind='commit' AND current=1").get().n
  assert.equal(current(), 101)
  state.now += 86400001
  await drain()
  assert.equal(current(), 1)
  assert.equal(state.db.prepare("SELECT count(*) n FROM imports WHERE kind='commit'").get().n, 101)
  state.reader = 'unexpected'
  state.now += 900001
  assert.equal((await drain()).state, 'failed')
  assert.deepEqual(status().pages, [])
})

test('separate writer creates once, skips equivalent pages and refuses human edits', async t => {
  const { id, state, status, drain } = await fixture(t)
  refresh(state.db, id, true)
  assert.equal((await drain()).state, 'completed', status().error)
  assert.equal(state.writes, 7)
  state.now += 1000
  refresh(state.db, id, true)
  await drain()
  assert.equal(state.writes, 7)
  state.wiki.set('/Demo/Project Resources', { etag: '"human"', content: 'Hand written' })
  state.now += 1000
  refresh(state.db, id, true)
  await drain()
  assert.match(status().error, /conflict/)
  assert.equal(state.writes, 7)
})

test('unapproved audiences, expired grants and revoked resources cannot publish', async t => {
  const { config, state, drain, status, step } = await fixture(t)
  assert.throws(() => readConfig(JSON.stringify({ ...config, uniformReadAccess: true })), /approved audience/)
  config.publisher.automatic = true
  applyApproval(state.db, config)
  state.read = false
  assert.equal((await drain()).state, 'failed')
  assert.equal(state.writes, 0)
  state.read = true
  applyApproval(state.db, { ...config, selectionId: 'different' })
  assert.equal(await step(), false)
  assert.deepEqual(status().pages, [])
})

test('old worker responses cannot commit after a binding is replaced', async t => {
  const { state, provider, saved, scope, services, step, id } = await fixture(t, ['sourceControl'])
  const send = services.send
  services.send = async (url, options) => {
    if (url.pathname.endsWith('/commits'))
      await selection(state.db, provider, { ...scope, selected: [], revision: saved.revision }, true)
    return send(url, options)
  }
  await step()
  assert.equal(syncStatus(state.db, id, services.config), undefined)
  assert.equal(state.db.prepare('SELECT count(*) n FROM imports').get().n, 0)
})

test('page rows and cursor roll back together; a hook during the scan schedules one follow-up', async t => {
  const { state, config, status, step, drain } = await fixture(t, ['sourceControl'])
  state.db.exec(`CREATE TRIGGER interrupt BEFORE UPDATE OF checkpoint ON syncJobs
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END`)
  await step()
  assert.equal(status().state, 'retry')
  assert.equal(state.db.prepare('SELECT count(*) n FROM imports').get().n, 0)
  state.db.exec('DROP TRIGGER interrupt')
  state.now += 1000
  await step()
  hook(state.db, event, config)
  hook(state.db, { ...event, id: 'earlier' }, config)
  await drain()
  assert.equal(status().state, 'completed')
  assert.equal(state.calls.filter(url => url.searchParams.get('searchCriteria.$skip') === '100').length, 2)
})

test('a lost publish response reconciles the exact pending page without writing it twice', async t => {
  const { state, step, status, config, services, drain } = await fixture(t, ['sourceControl'])
  config.publisher.automatic = true
  const send = services.send
  services.send = async (url, options) => {
    const result = await send(url, options)
    if (options.method === 'PUT' && state.writes === 1) throw new TypeError('lost response')
    return result
  }
  while (!state.writes) assert.ok(await step())
  assert.equal(status().state, 'retry')
  state.now += 1000
  assert.equal((await drain()).state, 'completed')
  assert.equal(state.writes, 4)
})
