import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { selection } from '../apps/server/src/bindings.ts'
import { claim, commitBatch } from '../apps/server/src/jobs.ts'
import { openDatabase, projects } from '../apps/server/src/storage.ts'
import { applyApproval, hook, processSync, refresh, syncStatus } from '../apps/server/src/sync.ts'
import { readConfig } from '../apps/server/src/sync-config.ts'

const data = (body, headers = {}) => Response.json(body, { headers })
const credentials = name => `Basic ${Buffer.from(`:${name}`).toString('base64')}`
const resources = ['sourceControl', 'workItems', 'documents', 'pipelines']
const upstream = '11111111-1111-4111-8111-111111111111'
const event = { id: 'event', eventType: 'git.push', resourceContainers: {
  project: { id: upstream }, collection: { id: 'instance' }
} }

async function fixture(t, capabilities = resources) {
  const dir = mkdtempSync(join(tmpdir(), 'dw-sync-'))
  const file = join(dir, 'db')
  const state = { db: openDatabase(file), now: Date.now() + 100, read: true, writes: 0, revisions: 0,
    wiki: new Map(), calls: [], commits: 101, fail: false, reader: 'reader', writer: 'publisher' }
  t.after(() => {
    state.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const scope = {
    localProjectId: projects(state.db).create('Local').id, auth: 'pat', organization: 'org',
    projectId: upstream, instanceId: 'instance', accountId: 'viewer'
  }
  const provider = {
    async test() { return { instanceId: 'instance', account: { id: 'viewer' }, projects: [{ id: upstream }] } },
    async resources() {
      return capabilities.map((capability, i) => ({
        capability, ok: true, items: state.read ? [{ id: String(i + 1), name: capability }] : []
      }))
    }
  }
  const selected = capabilities.map((capability, i) => ({ capability, resourceId: String(i + 1) }))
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
    assert.equal(options.method, undefined)
    if (state.fail) return new Response(null, { status: state.fail, headers: { 'retry-after': '8' } })
    const path = url.pathname.split('/_apis/')[1]
    const category = ['git/repositories', 'work/boards', 'wiki/wikis', 'pipelines'].indexOf(path)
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
      case 'work/boards/2': return data({ id: '2', name: 'Stories' })
      case 'work/backlogs': return data({ value: [{ name: 'Stories', id: 'stories' }] })
      case 'work/backlogs/stories/workItems': return data({ workItems: [{ target: { id: 11 } }] })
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
