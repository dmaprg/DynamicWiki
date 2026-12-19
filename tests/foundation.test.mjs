import { test } from 'node:test'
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

test('first-run UI creates a project, saves two bindings and verifies worker completion', { skip: !process.env.DW_BROWSER }, async t => {
  const { start } = await fixture(t)
  const browser = await chromium.launch({ executablePath: process.env.DW_BROWSER })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(6000)
    await page.goto((await start()).href)
    await page.getByLabel('Display name').fill('Local admin')
    await page.getByText('Continue').click()
    await page.getByLabel('Project name').fill('Orchid')
    await page.getByText('Create project', { exact: true }).click()
    await page.getByText('Orchid').waitFor()
    await page.getByText('System status').click()
    await page.getByText('Running').waitFor()
    await page.getByRole('button', { name: 'Connections' }).click()
    await page.getByText('Load sample').click()
    await page.getByText('Discover resources').click()
    await page.getByText('Customer API', { exact: true }).waitFor()
    await page.getByText('Customer Platform Wiki').waitFor()
    const repos = page.getByRole('article', { name: 'Repositories' })
    await repos.getByRole('checkbox', { name: 'Web portal' }).check()
    assert.equal(await repos.locator('li').first().innerText(), 'Web portal')
    await repos.getByRole('button', { name: 'Select All', exact: true }).click()
    assert.equal(await repos.locator('li').first().innerText(), 'Customer API')
    await page.locator('.selection').getByText(/Customer API, Web portal/).waitFor()
    await repos.getByRole('button', { name: 'Unselect All' }).click()
    assert.equal(await repos.getByRole('checkbox', { checked: true }).count(), 0)
    await page.getByRole('checkbox', { name: 'Customer API' }).check()
    await page.getByRole('checkbox', { name: 'Stories' }).check()
    await page.getByText('Save Selection', { exact: true }).click()
    await page.getByText('Selection saved.', { exact: true }).waitFor()
    for (let attempt = 0; attempt < 12; attempt++) {
      await page.getByRole('button', { name: 'Refresh Status' }).click()
      await page.getByText(/Metadata:/).waitFor()
      if (await page.getByText(/completed.*2\/2/).count()) break
      await new Promise(resolve => setTimeout(resolve, 150))
    }
    await page.getByText(/completed.*2\/2/).waitFor()
    assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 2)
    for (let attempt = 0; attempt < 20; attempt++) {
      await page.getByRole('button', { name: 'Refresh Status' }).click()
      await page.getByText(/Living Wiki/).waitFor()
      if (await page.getByText('Markdown preview').count()) break
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    await page.getByText('Markdown preview').waitFor()
    await page.locator('summary').filter({ hasText: 'Recent Changes' }).click()
    await page.locator('pre').filter({ hasText: 'Add export filters' }).waitFor()
    assert.equal(await page.getByText('Sync & Publish').count(), 0)
    await page.getByRole('button', { name: 'Synchronization', exact: true }).click()
    await page.getByRole('row').filter({ hasText: 'Commits' }).getByRole('button').click()
    await page.getByRole('link', { name: 'Add export filters' }).waitFor()
    await page.getByRole('button', { name: 'Wiki', exact: true }).click()
    await page.getByRole('button', { name: 'Generate', exact: true }).click()
    await page.getByText(/Generated pages · 36 of 36/).waitFor()
    await page.getByRole('button', { name: 'Connections' }).click()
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
    await page.getByRole('checkbox', { name: 'Stories' }).uncheck()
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
      projects: [{ id: 'first', name: 'First' }, { id: 'last', name: 'Last' }]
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
