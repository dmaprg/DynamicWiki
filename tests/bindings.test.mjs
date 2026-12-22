import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { boundResource, selection } from '../apps/server/src/bindings.ts'
import { claim, commitBatch, retry } from '../apps/server/src/jobs.ts'
import { openDatabase, projects } from '../apps/server/src/storage.ts'

const repo = { capability: 'sourceControl', resourceId: '0' }
const board = { capability: 'workItems', resourceId: '0' }

function fixture(t, count = 2) {
  const dir = mkdtempSync(join(tmpdir(), 'dw-jobs-'))
  const file = join(dir, 'test.db')
  const state = {
    db: openDatabase(file), account: 'a', boardAccess: true, repoAccess: true, name: 'Repository',
    reopen() {
      this.db.close()
      this.db = openDatabase(file)
    }
  }
  t.after(() => {
    state.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const provider = {
    async test() {
      return { account: { id: state.account }, instanceId: 'org', projects: [{ id: 'remote' }] }
    },
    async resources() {
      const items = Array.from({ length: count }, (_, i) => ({ id: String(i), name: `${state.name} ${i}` }))
      return [
        { capability: 'sourceControl', ok: true, items: state.repoAccess ? items : [] },
        state.boardAccess ? { capability: 'workItems', ok: true, items: [{ id: '0', name: 'Board' }] }
          : { capability: 'workItems', ok: false, message: 'Unavailable' }
      ]
    }
  }
  const target = {
    localProjectId: projects(state.db).create('Alpha').id, accountId: 'a', auth: 'pat',
    organization: 'example', projectId: 'remote', instanceId: 'org'
  }
  const read = (options = {}) => selection(state.db, provider, { ...target, ...options }, false)
  const save = (selected, revision = null, deleteHistory = false) =>
    selection(state.db, provider, { ...target, selected, revision, deleteHistory }, true)
  const bound = (resource, options = {}) => boundResource(state.db, provider, { ...target, ...options, resource })
  return { state, read, save, bound }
}

test('upgrading a team board archives it and requires a new approval without losing other selections', async t => {
  const { state, read, save } = fixture(t)
  const old = await save([repo, board])
  state.db.prepare('INSERT INTO schedule VALUES(1,?,?)').run(old.sync.id, '{}')
  state.db.exec('DROP TABLE reportSettings; DROP TABLE resourceInventory; PRAGMA user_version=8')
  state.reopen()
  const upgraded = await read()
  assert.equal(upgraded.retiredBoards, true)
  assert.deepEqual(upgraded.selected, [repo])
  assert.equal(upgraded.sync, undefined)
  assert.equal(state.db.prepare('SELECT count(*) n FROM schedule').get().n, 0)
  assert.equal(state.db.prepare("SELECT active FROM resourceBindings WHERE capability='workItems'").get().active, 0)
  const reviewed = await save([repo], upgraded.revision)
  assert.notEqual(reviewed.sync.id, old.sync.id)
  assert.equal(reviewed.progress.total, 1)
})

test('selection verifies upstream visibility and isolates local projects, identities and resource kinds', async t => {
  const { state, read, save, bound } = fixture(t)
  await assert.rejects(save([repo, { ...repo, resourceId: 'missing' }]), { status: 403 })
  assert.equal((await read()).revision, null)
  const saved = await save([repo, repo])
  assert.deepEqual(saved.selected, [repo])
  assert.equal((await bound(repo)).name, 'Repository 0')
  await assert.rejects(bound(board), { status: 403 })
  const other = { localProjectId: projects(state.db).create('Beta').id }
  await assert.rejects(bound(repo, other), { status: 403 })
  await assert.rejects(read({ projectId: 'unknown' }), { status: 403 })
  state.account = 'b'
  await assert.rejects(read(), { status: 409 })
  assert.deepEqual((await read({ accountId: 'b' })).selected, [])
  await assert.rejects(bound(repo, { accountId: 'b' }), { status: 403 })
})

test('revocation and unknown visibility hide progress and prevent stale updates and accidental removal', async t => {
  const { state, read, save, bound } = fixture(t)
  const original = await save([repo, board])
  state.boardAccess = false
  const partial = await read()
  assert.deepEqual(partial.selected, [repo])
  assert.equal(partial.progress, null)
  await assert.rejects(bound(board), { status: 403 })
  await assert.rejects(save([repo, board], original.revision), { status: 403 })
  const retained = await save([repo], partial.revision)
  state.boardAccess = true
  await assert.rejects(save([repo], retained.revision), { status: 409 })
  assert.equal((await bound(board)).name, 'Board')
  state.repoAccess = false
  await assert.rejects(bound(repo), { status: 403 })
  assert.deepEqual((await read()).selected, [board])
})

test('leased page resumes from committed cursor after a restart; stale writes and replay are fenced', async t => {
  const { state, save, read } = fixture(t, 31)
  const resources = Array.from({ length: 31 }, (_, i) => ({ ...repo, resourceId: String(i) }))
  const initial = await save(resources)
  const now = Date.now() + 100
  const first = claim(state.db, now)
  assert.equal(claim(state.db, now), null)
  assert.equal(commitBatch(state.db, first, () => now), true)
  const progress = (await read()).progress
  assert.ok(progress.processed > 0 && progress.processed < progress.total)
  const interrupted = claim(state.db, now)
  state.reopen()
  assert.equal(claim(state.db, now + 1), null)
  const later = now + 31000
  const replacement = claim(state.db, later)
  assert.equal(commitBatch(state.db, interrupted, () => later), false)
  assert.equal(commitBatch(state.db, replacement, () => later), true)
  assert.equal((await read()).progress.processed, 31)
  const count = () => state.db.prepare('SELECT count(*) AS n FROM metadataVersions').get().n
  assert.equal(count(), 31)
  const replay = await save(resources, initial.revision)
  assert.equal(replay.revision, initial.revision)
  for (let n = 0; n < 31 && (await read()).progress.state === 'queued'; n++)
    commitBatch(state.db, claim(state.db, later), () => later)
  assert.equal((await read()).progress.state, 'completed')
  assert.equal(count(), 31)
  const next = await save([repo], replay.revision, true)
  await assert.rejects(save([], initial.revision), { status: 409 })
  const obsolete = claim(state.db, later)
  await save([], next.revision, true)
  assert.equal(commitBatch(state.db, obsolete, () => later), false)
  assert.equal(count(), 0)
})

test('failed batches roll back versions and checkpoint together, back off, and allow manual replay', async t => {
  const { state, save, read } = fixture(t)
  const selected = [repo, board]
  const original = await save(selected)
  const now = Date.now() + 100
  state.db.exec(`CREATE TRIGGER interrupt BEFORE UPDATE OF processed ON metadataJobs
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END`)
  for (const offset of [0, 1000, 3000]) {
    const job = claim(state.db, now + offset)
    assert.throws(() => commitBatch(state.db, job, () => now + offset), /interrupted/)
    retry(state.db, job, now + offset)
    assert.equal(claim(state.db, now + offset + 999), null)
    assert.equal((await read()).progress.processed, 0)
    assert.equal(state.db.prepare('SELECT count(*) AS n FROM metadataVersions').get().n, 0)
  }
  assert.equal((await read()).progress.state, 'failed')
  assert.equal(claim(state.db, now + 60000), null)
  state.db.exec('DROP TRIGGER interrupt')
  await save(selected, original.revision)
  commitBatch(state.db, claim(state.db, now + 60000), () => now + 60000)
  assert.equal((await read()).progress.state, 'completed')
})
