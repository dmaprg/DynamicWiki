import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { chromium } from 'playwright-core'
import { connections, openDatabase } from '../apps/server/src/storage.ts'

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dynamicwiki test-'))
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = String(probe.address().port)
  probe.close()
  const env = { ...process.env, DYNAMICWIKI_HOME: join(dir, 'data'), DYNAMICWIKI_PORT: port }
  delete env.DYNAMICWIKI_ADO_PAT
  for (const name of ['SYNC', 'SYNC_PAT', 'PUBLISH_PAT', 'HOOK_KEY']) delete env[`DYNAMICWIKI_${name}`]
  const cli = resolve('dist/cli.cjs')
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', timeout: 10000 })
  let child
  t.after(async () => {
    if (child && child.exitCode === null && !child.signalCode) {
      const done = once(child, 'exit')
      if (run('stop').status !== 0) child.kill()
      await done
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  async function start() {
    child = spawn(process.execPath, [cli, 'start'], { env, timeout: 45000 })
    let errors = ''
    child.stderr.on('data', chunk => errors += chunk)
    return new Promise((resolve, reject) => {
      child.once('exit', () => reject(new Error(errors || 'Unexpected exit')))
      child.stdout.on('data', chunk => {
        const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+\/#\w+/)
        if (url) resolve(new URL(url[0]))
      })
    })
  }
  async function stop() {
    const done = once(child, 'exit')
    const result = run('stop')
    assert.equal(result.status, 0, result.stderr)
    await done
  }
  return { env, run, start, stop, dir }
}

function api(url, route, name) {
  return fetch(new URL(`/api/${route}`, url), {
    method: name ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${url.hash.slice(1)}`, 'content-type': 'application/json' },
    body: name ? JSON.stringify({ name }) : null
  })
}

test('setup, exclusive instance, restart, offline backup and restore', async t => {
  const { start, stop, run, env, dir } = await fixture(t)
  const url = await start()
  assert.equal((await fetch(new URL('/api/overview', url))).status, 401)
  assert.equal((await api(url, 'setup', 'Admin')).status, 201)
  assert.equal((await api(url, 'setup', 'Other')).status, 409)
  assert.equal((await api(url, 'projects', '   ')).status, 400)
  const project = await (await api(url, 'projects', '项目 A')).json()
  assert.equal((await api(url, 'projects', '项目 A')).status, 409)
  assert.equal(JSON.parse(run('doctor').stdout).worker, true)
  assert.match(run('start').stderr, /Instance is running/)
  await stop()
  const again = await start()
  assert.equal((await api(url, 'overview')).status, 401)
  assert.deepEqual((await (await api(again, 'overview')).json()).projects, [project])
  await stop()
  const backup = join(dir, 'snapshot.db')
  const saved = run('backup', backup)
  assert.equal(saved.status, 0, saved.stderr)
  assert.notEqual(run('restore', backup).status, 0)
  env.DYNAMICWIKI_HOME = join(dir, 'restored')
  assert.equal(run('restore', backup).status, 0)
  const restored = await (await api(await start(), 'overview')).json()
  assert.deepEqual(restored.projects, [project])
  assert.equal(restored.owner, 'Admin')
})

test('reports port conflict and refuses a future schema', async t => {
  const { env, run } = await fixture(t)
  const busy = createServer().listen(Number(env.DYNAMICWIKI_PORT), '127.0.0.1')
  await once(busy, 'listening')
  t.after(() => busy.close())
  const conflict = run('start')
  assert.equal(conflict.status, 1)
  assert.match(conflict.stderr, /EADDRINUSE/)
  const db = new DatabaseSync(join(env.DYNAMICWIKI_HOME, 'dynamicwiki.db'))
  db.exec('PRAGMA user_version=99')
  db.close()
  assert.match(run('start').stderr, /Unsupported database schema: 99/)
})

test('upgrade preserves owner and captures the previous schema before migration', async t => {
  const { env, start, stop } = await fixture(t)
  const dir = env.DYNAMICWIKI_HOME
  mkdirSync(dir)
  const db = new DatabaseSync(join(dir, 'dynamicwiki.db'))
  db.exec(`CREATE TABLE settings (id INTEGER PRIMARY KEY, owner TEXT NOT NULL);
           INSERT INTO settings VALUES (1, 'Original'); PRAGMA user_version=1;`)
  db.close()
  const state = await (await api(await start(), 'overview')).json()
  assert.equal(state.owner, 'Original')
  assert.deepEqual(state.projects, [])
  await stop()
  const backup = new DatabaseSync(join(dir, readdirSync(dir).find(name => name.endsWith('.bak'))), { readOnly: true })
  assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 1)
  backup.close()
})

test('restore an M1 snapshot, migrate and resolve shared connections by project after restart', async t => {
  const { env, dir, run, start, stop } = await fixture(t)
  const snapshot = join(dir, 'm1.db')
  const old = new DatabaseSync(snapshot)
  old.exec(`CREATE TABLE settings (id INTEGER PRIMARY KEY, owner TEXT NOT NULL) STRICT;
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, createdAt TEXT NOT NULL) STRICT;
    INSERT INTO settings VALUES (1, 'Admin');
    INSERT INTO projects VALUES ('a','Alpha','2026-12-01'), ('b','Beta','2026-12-02');
    PRAGMA user_version=2;`)
  old.close()
  const result = run('restore', snapshot)
  assert.equal(result.status, 0, result.stderr)
  const state = await (await api(await start(), 'overview')).json()
  assert.deepEqual(state.projects.map(project => project.name), ['Beta', 'Alpha'])
  await stop()
  const file = join(env.DYNAMICWIKI_HOME, 'dynamicwiki.db')
  const db = openDatabase(file)
  const store = connections(db)
  const connection = store.create({
    provider: 'ado', instanceId: 'sample', endpoint: 'https://example.invalid', credentialRef: 'ref:sample'
  })
  const scope = { projectId: 'a', connectionId: connection.id, capability: 'sourceControl', resourceId: 'repo' }
  const first = store.bind(scope)
  const second = store.bind({ ...scope, projectId: 'b' })
  assert.throws(() => store.bind(scope), /UNIQUE/)
  assert.throws(() => store.bind({ ...scope, connectionId: 'missing' }), /FOREIGN KEY/)
  assert.throws(() => store.bind({ ...scope, projectId: 'missing' }), /FOREIGN KEY/)
  db.close()

  const reopened = openDatabase(file)
  try {
    const saved = connections(reopened)
    assert.deepEqual(saved.listBindings('a'), [first])
    assert.deepEqual(saved.listBindings('b'), [second])
    assert.deepEqual(saved.resolve('a', first.id), { binding: first, connection })
    assert.equal(saved.resolve('b', first.id), null)
    assert.equal(saved.resolve('a', second.id), null)
  } finally {
    reopened.close()
  }
})

test('connection storage rejects inline authentication and persists only reference fields', () => {
  const db = openDatabase(':memory:')
  try {
    const store = connections(db)
    const config = { provider: 'mock', instanceId: 'sample', endpoint: 'https://example.invalid/', credentialRef: null }
    for (const endpoint of ['https://username@example.invalid/', 'https://example.invalid/?key=sample'])
      assert.throws(() => store.create({ ...config, endpoint }), /service URL/)
    assert.throws(() => store.create({ ...config, credentialRef: 'inline' }), /credential reference/)
    const record = store.create({ ...config, extra: 'discard' })
    assert.deepEqual(record, { ...config, id: record.id })
    assert.deepEqual(db.prepare('SELECT * FROM connections').all().map(row => ({ ...row })), [record])
  } finally {
    db.close()
  }
})

test('local password survives restart but browser sessions do not; reset requires console authorization', async t => {
  const { start, stop } = await fixture(t)
  let url = await start()
  const password = randomUUID()
  const post = (route, headers = {}, value = password) => fetch(new URL(`/api/auth/${route}`, url), {
    method: 'POST', headers: { 'content-type': 'application/json', origin: url.origin, 'x-dynamicwiki': 'local', ...headers },
    body: JSON.stringify({ password: value })
  })
  assert.equal((await post('password')).status, 401)
  assert.equal((await post('login')).status, 409)
  const headers = { authorization: `Bearer ${url.hash.slice(1)}` }
  assert.equal((await post('password', headers, '123')).status, 400)
  assert.equal((await post('password', headers, '0123')).status, 201)
  assert.equal((await post('login', {}, '0123')).status, 201)
  assert.equal((await post('password', headers, 'a2b4')).status, 201)
  assert.equal((await post('login', {}, 'a2b4')).status, 201)
  const setup = await post('password', { authorization: `Bearer ${url.hash.slice(1)}` })
  assert.equal(setup.status, 201)
  const cookie = setup.headers.get('set-cookie')
  assert.match(cookie, /HttpOnly; SameSite=Strict/)
  const session = { cookie: cookie.split(';')[0] }
  assert.equal((await post('password', session)).status, 401)
  assert.equal((await post('logout', { ...session, origin: 'https://example.invalid' })).status, 401)
  await stop()
  url = await start()
  assert.equal((await post('logout', session)).status, 401)
  assert.equal((await post('login', {}, randomUUID())).status, 401)
  assert.equal((await post('login')).status, 201)
})

test('first-run UI creates a project, saves two bindings and verifies worker completion', { skip: !process.env.DW_BROWSER }, async t => {
  const { start } = await fixture(t)
  const browser = await chromium.launch({ executablePath: process.env.DW_BROWSER })
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    const url = await start()
    const password = randomUUID()
    await page.goto(url.href)
    await page.getByLabel('Local password').fill(password)
    await page.getByLabel('Confirm password').fill(password)
    await page.getByText('Save password').click()
    await page.getByLabel('Display name').fill('Local admin')
    await page.getByText('Continue').click()
    await page.getByLabel('Project name').fill('Orchid')
    await page.getByText('Create project', { exact: true }).click()
    await page.getByText('Orchid').waitFor()
    const tab = await page.context().newPage()
    await tab.goto(url.origin)
    await tab.getByText('Orchid').waitFor({ timeout: 6000 })
    const other = await browser.newPage()
    other.setDefaultTimeout(6000)
    await other.goto(url.origin)
    await other.getByLabel('Local password').fill(password)
    await other.getByRole('button', { name: 'Sign in' }).click()
    await other.getByText('Orchid').waitFor()
    await tab.getByText('Sign out').click()
    await page.getByLabel('Local password').waitFor()
    await page.reload()
    await page.getByLabel('Local password').fill(password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await other.reload()
    await other.getByText('Orchid').waitFor()
    await other.close()
    await tab.close()
    await page.getByText('System status').click()
    await page.getByText('Running').waitFor()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByText(/Saved threshold: 14 days/).waitFor()
    await page.getByLabel('Unresolved days before a bottleneck').fill('21')
    await page.getByRole('button', { name: 'Save settings' }).click()
    await page.getByText(/Saved threshold: 21 days/).waitFor()
    await page.getByRole('button', { name: 'Connections' }).click()
    await page.getByText('Load sample').click()
    await page.getByText('Discover resources').click()
    await page.getByText('Customer API', { exact: true }).waitFor()
    await page.getByText('Customer Platform Wiki').waitFor()
    const types = page.getByRole('article', { name: 'Work item types' })
    assert.equal(await types.getByRole('checkbox', { checked: true }).count(), 4)
    assert.equal(await types.getByRole('checkbox', { name: 'Bug' }).count(), 0)
    await types.getByRole('button', { name: 'Unselect All' }).click()
    const repos = page.getByRole('article', { name: 'Repositories' })
    await repos.getByRole('checkbox', { name: 'Web portal' }).check()
    assert.equal(await repos.locator('li').first().innerText(), 'Web portal')
    await repos.getByRole('button', { name: 'Select All', exact: true }).click()
    assert.equal(await repos.locator('li').first().innerText(), 'Customer API')
    await page.locator('.selection').getByText(/Customer API, Web portal/).waitFor()
    await repos.getByRole('button', { name: 'Unselect All' }).click()
    assert.equal(await repos.getByRole('checkbox', { checked: true }).count(), 0)
    await page.getByRole('checkbox', { name: 'Customer API' }).check()
    await page.getByRole('checkbox', { name: 'Task', exact: true }).check()
    await page.getByText('Save Selection', { exact: true }).click()
    await page.getByText('Selection saved.', { exact: true }).waitFor()
    await page.getByText(/^Metadata: completed · 2\/2/).waitFor()
    assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 2)
    await page.getByText('Markdown preview').waitFor()
    await page.getByText('Repository · Customer API · Summary', { exact: true }).waitFor()
    await page.getByText('Work items · Task', { exact: true }).waitFor()
    await page.getByText('2 of 2 resources complete').waitFor()
    assert.equal(await types.getByRole('checkbox', { name: 'Bug' }).isChecked(), false)
    await page.locator('summary').filter({ hasText: 'Recent Changes' }).click()
    await page.locator('pre').filter({ hasText: 'Add export filters' }).waitFor()
    assert.equal(await page.getByText('Sync & Publish').count(), 0)
    await page.getByRole('button', { name: 'Synchronization', exact: true }).click()
    await page.getByLabel('Search term').fill('a123456')
    await page.getByLabel('Exact ID only').check()
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.getByRole('link', { name: 'Add export filters' }).waitFor()
    await page.getByText('Imported version', { exact: true }).click()
    await page.getByLabel('Search term').fill('missing-id')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.getByText(/No matching records/).waitFor()
    assert.equal(await page.getByRole('link', { name: 'Add export filters' }).count(), 0)
    await page.getByRole('row').filter({ hasText: 'Commits' }).getByRole('button').click()
    await page.getByRole('link', { name: 'Add export filters' }).waitFor()
    await page.getByRole('button', { name: 'Wiki', exact: true }).click()
    await page.getByText(/Generated pages · 34 of 34/).waitFor()
    const root = page.locator('.page-row').first()
    await root.locator('summary').click()
    const link = (await root.locator('pre').innerText()).match(/<([^>]+\?project=[^>]+)>/)
    assert.ok(link)
    const projectPage = await context.newPage()
    await projectPage.goto(link[1])
    await projectPage.getByRole('heading', { name: 'Orchid' }).waitFor({ timeout: 6000 })
    await projectPage.getByText('2 selected resources').waitFor({ timeout: 6000 })
    await projectPage.close()
    await page.evaluate(() => localStorage.removeItem('dw:lastConnection'))
    await page.reload()
    await page.getByText('2 selected resources').waitFor()
    await page.getByRole('button', { name: 'Connections', exact: true }).click()
    await page.getByText('Markdown preview').waitFor()
    assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 2)
    await page.getByRole('checkbox', { name: 'Web portal' }).check()
    await page.getByRole('button', { name: 'Projects', exact: true }).click()
    await page.getByText('2 selected resources').waitFor()
    await page.getByText(/Last successful sync:/).waitFor()
    await page.getByRole('button', { name: 'System status' }).click()
    await page.getByText(/Last heartbeat/).waitFor()
    await page.getByRole('button', { name: 'Connections' }).click()
    assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 3)
    await page.getByText('Discard Changes').click()
    assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 2)
    await page.getByRole('checkbox', { name: 'Task', exact: true }).uncheck()
    assert.ok(await page.getByRole('radio', { name: 'Keep local history' }).isChecked())
    await page.getByText('Discard Changes').click()
    await page.getByRole('button', { name: 'Projects', exact: true }).click()
    await page.getByText('New project', { exact: true }).click()
    await page.getByLabel('Project name').fill('Second')
    await page.getByText('Create project', { exact: true }).click()
    await page.locator('article.project strong').filter({ hasText: /^Second$/ }).waitFor()
    await page.getByRole('button', { name: 'Connections' }).click()
    await page.getByText('Microsoft Entra ID', { exact: true }).click()
    await page.route('**/api/ado/test', route => route.fulfill({ json: {
      organization: 'org', instanceId: 'example', account: { id: 'viewer', name: 'Reader' },
      projects: [{ id: 'first', name: 'First' }, { id: 'last', name: 'MCT' },
        { id: 'other', name: 'Other' }, { id: 'stage', name: 'Devops' }]
    } }))
    await page.getByText('Test connection').click()
    await page.getByLabel(/Azure DevOps project/).selectOption('last')
    const local = page.getByLabel('DynamicWiki project')
    await local.selectOption({ index: 1 })
    const chosen = await local.inputValue()
    await page.getByText('Test connection').click()
    await page.getByRole('heading', { name: 'Reader' }).waitFor()
    assert.equal(await page.getByLabel(/Azure DevOps project/).inputValue(), 'last')
    assert.equal(await local.inputValue(), chosen)
    assert.match(await page.locator('aside').innerText(), /Local admin[\s\S]+Reader/)
    const mockSelection = {
      groups: [{ capability: 'sourceControl', ok: true, items: [{ id: 'repo', name: 'App' },
        ...Array.from({ length: 60 }, (_, i) => ({ id: String(i), name: `Service ${i}` }))] }],
      selected: [{ capability: 'sourceControl', resourceId: 'repo' }], revision: 'saved',
      sync: { id: 'manual', state: 'ready', scheduled: false, pages: [], steps: [], history: [] }
    }
    let checks = 0
    await page.route('**/api/ado/selection', route => route.fulfill({ json: {
      ...mockSelection, progress: { state: checks++ ? 'completed' : 'queued', total: 1, processed: 0, updatedAt: Date.now() }
    } }))
    await page.getByText('Discover resources').click()
    const syncNow = page.getByRole('button', { name: 'Sync Now' })
    await syncNow.waitFor()
    assert.ok(await syncNow.isDisabled())
    await page.getByText(/Ready to sync/).waitFor()
    assert.ok(await syncNow.isEnabled())
    const service = repos.getByRole('checkbox', { name: 'Service 42' })
    await service.scrollIntoViewIfNeeded()
    const position = () => repos.locator('ul').evaluate(list => [list.scrollTop, window.scrollY])
    const before = await position()
    assert.ok(before[0] > 0)
    await service.click()
    await repos.locator('li').nth(1).getByText('Service 42').waitFor({ state: 'attached' })
    assert.deepEqual(await position(), before)
    assert.ok(await repos.getByRole('checkbox', { name: 'Service 43' }).evaluate(input => {
      const rect = input.getBoundingClientRect()
      const list = input.closest('ul').getBoundingClientRect()
      return rect.top >= list.top && rect.bottom <= list.bottom
    }))
    await page.getByText('Discard Changes').click()
    await page.getByRole('checkbox', { name: 'App' }).uncheck()
    assert.ok(await syncNow.isDisabled())
    await page.getByText('Discard Changes').click()
    assert.ok(await syncNow.isEnabled())
    const release = Promise.withResolvers()
    await page.route('**/api/ado/refresh', async route => {
      await release.promise
      await route.fulfill({ json: { ...mockSelection, progress: { state: 'completed', total: 1, processed: 1 },
        sync: { ...mockSelection.sync, state: 'running', processed: 50, steps: [
          { binding: 'repo', name: 'App', kind: 'commit', state: 'completed' },
          { binding: 'repo', name: 'App', kind: 'pullRequest', state: 'running' },
          { binding: 'repo', name: 'App', kind: 'file', state: 'pending' }
        ] } } })
    })
    await syncNow.click()
    await page.getByText(/Starting sync for 1 resource · Repositories: 1/).waitFor()
    release.resolve()
    await page.getByText('0 of 1 resource complete').waitFor()
    await page.getByText(/Reading: App · Pull requests/).waitFor()
    assert.equal(await page.getByRole('progressbar').getAttribute('value'), '1')
    assert.equal(await page.getByRole('progressbar').getAttribute('max'), '3')
    await page.route('**/api/ado/sources', route => route.fulfill({ json: [] }))
    await page.route('**/api/ado/selection', route => route.fulfill({ json: {
      ...mockSelection,
      groups: [...mockSelection.groups, { capability: 'documents', ok: true, items: [{ id: 'one', name: 'MCT.wiki' }] }],
      selected: [...mockSelection.selected, { capability: 'documents', resourceId: 'one' }],
      sync: { ...mockSelection.sync, state: 'completed', coverage: [], pages: [{ path: 'Overview', markdown: 'Preview' }] }
    } }))
    await page.reload()
    await page.getByRole('button', { name: 'Connections', exact: true }).click()
    await page.getByRole('heading', { name: 'Reader' }).waitFor()
    assert.equal(await local.inputValue(), chosen)
    assert.equal(await page.getByLabel(/Azure DevOps project/).inputValue(), 'last')
    assert.ok(await page.getByRole('checkbox', { name: 'App' }).isChecked())
    await page.route('**/api/ado/resources', route => route.fulfill({ json: [{
      capability: 'documents', ok: true, items: route.request().postDataJSON().projectId === 'first'
        ? [{ id: 'one', name: 'Project.wiki' }] : [{ id: 'two', name: 'Team' }, { id: 'three', name: 'Docs' }]
    }] }))
    const actions = []
    const finishPublish = Promise.withResolvers()
    await page.route('**/api/ado/workspace', route => {
      const body = route.request().postDataJSON()
      actions.push(body)
      if (body.copyOverview) return route.fulfill({ json: body.action === 'generate'
        ? { snapshot: 'copy', pages: [{ path: '', markdown: 'Preview' },
          { path: 'Imported', importedFrom: '/MCT Overview', markdown: 'Source body' }], importedCount: 1, history: [] }
        : { changes: [{ path: 'Imported', action: 'Review', before: 'Manual' }], token: 'conflict', renames: [] } })
      if (body.action === 'write') return finishPublish.promise.then(() =>
        route.fulfill({ json: { published: 1, unchanged: 0, renamed: 1 } }))
      if (body.action === 'progress') return route.fulfill({ json: {
        progress: { phase: 'Publishing', completed: 1, total: 1 }
      } })
      return route.fulfill({ json: body.action === 'generate'
        ? { snapshot: 'snap', pages: [{ path: '', markdown: 'Preview' }], linkCount: 0, history: [] }
        : { changes: [{ path: '', action: 'Create' }], token: 'review', renames: [{ from: 'Repository abc', to: 'App' }] } })
    })
    await page.getByRole('button', { name: 'Wiki', exact: true }).click()
    await page.getByLabel('Dedicated root page').fill('New root')
    await page.getByLabel('Destination project').selectOption('other')
    await page.getByLabel('Destination Wiki').selectOption('three')
    await page.getByLabel('Destination project').selectOption('first')
    await page.getByText(/This Wiki is also a source.*New root/).waitFor()
    assert.equal(await page.getByLabel('Destination Wiki').count(), 0)
    const compare = page.getByRole('button', { name: 'Compare Changes' })
    await page.getByText(/preview is generated automatically/).waitFor()
    await compare.click()
    const publish = page.getByRole('button', { name: 'Publish Now' })
    await publish.waitFor()
    assert.ok(await publish.isDisabled())
    assert.ok(actions.slice(0, -1).every(a => a.action === 'generate'))
    assert.equal(actions.at(-1).action, 'compare')
    for (const action of actions.slice(-2)) {
      assert.equal(action.root, '/New root')
      assert.equal(action.wikiId, 'one')
    }
    await page.getByLabel(/All destination readers/).check()
    assert.ok(await publish.isDisabled())
    await page.getByLabel(/Rename these folders/).check()
    assert.ok(await publish.isEnabled())
    await page.getByLabel('Dedicated root page').fill('/Changed')
    assert.equal(await publish.count(), 0)
    await page.getByText(/preview is generated automatically/).waitFor()
    assert.equal(actions.at(-1).root, '/Changed')
    await compare.click()
    await page.getByLabel(/All destination readers/).check()
    await page.getByLabel(/Rename these folders/).check()
    page.once('dialog', dialog => dialog.accept())
    await publish.click()
    await page.getByText('Publishing · 1/1').waitFor()
    assert.equal(await page.getByText(/Publish completed!/).count(), 0)
    assert.equal(actions.find(a => a.action === 'write').runId, actions.find(a => a.action === 'progress').runId)
    finishPublish.resolve()
    await page.getByText(/Publish completed! 1\/1 pages verified/).waitFor()
    assert.ok(await page.getByLabel('Destination project').locator('option[value="last"]').isDisabled())
    await page.getByLabel('Destination project').selectOption('stage')
    await page.getByLabel('Destination Wiki').selectOption('three')
    await page.getByLabel('Dedicated root page').fill('/DynamicWiki-MCT-Live')
    await page.getByLabel(/Copy MCT Overview/).check()
    await page.getByText('/MCT Overview → Imported').click()
    await page.getByText('Source body', { exact: true }).waitFor()
    await compare.click()
    await page.getByText(/destination edits protected/).waitFor()
    await page.getByLabel(/All destination readers/).check()
    assert.ok(await publish.isDisabled())
    await page.getByRole('button', { name: 'Connections', exact: true }).click()
    await page.unroute('**/api/ado/test')
    await page.getByText('Personal access token').click()
    assert.equal(await page.getByLabel('Organization name or URL').inputValue(), 'https://dev.azure.com/bardydx')
    assert.equal(await page.getByText('Sample resources').count(), 0)
    await page.getByLabel('Organization name or URL').fill('example')
    await page.getByText('Test connection').click()
    assert.match(await page.getByRole('alert').innerText(), /Set DYNAMICWIKI_ADO_PAT/)
  } finally {
    await browser.close()
  }
})
