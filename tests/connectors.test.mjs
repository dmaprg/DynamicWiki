import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readBoundPage } from '../apps/server/src/connectors.ts'

const binding = {
  id: 'binding', projectId: 'crm', connectionId: 'git', capability: 'sourceControl', resourceId: 'repo'
}
const request = { binding, partition: 'main', cursor: null, since: '2026-12-01T00:00:00Z' }
const commit = {
  resourceId: 'repo', namespace: 'repo', kind: 'commit', externalId: '42', version: '1',
  title: 'CRM-42 Add export', url: 'https://example.invalid/commit/42', occurredAt: null
}
const complete = records => ({
  ok: true, records, complete: true, nextCursor: null, coveredThrough: '2026-12-15T00:00:00Z'
})

function mock(id, provider, capability, readPage) {
  return {
    connection: { id, provider, instanceId: 'org', endpoint: 'https://example.invalid', credentialRef: null },
    capabilities: [capability], readPage
  }
}

test('Git and Board can be swapped independently without conflating equal IDs', async () => {
  const boardRequest = {
    ...request, binding: { ...binding, id: 'tickets', connectionId: 'board', capability: 'workItems', resourceId: 'crm' }
  }
  const issue = { ...commit, resourceId: 'crm', namespace: 'crm', kind: 'workItem', title: 'Export' }
  const git = provider => mock('git', provider, 'sourceControl', async () => complete([commit]))
  const board = provider => mock('board', provider, 'workItems', async () => complete([issue]))
  const read = (a, b) => Promise.all([readBoundPage(a, request), readBoundPage(b, boardRequest)])
  const [code, work] = await read(git('ado'), board('ado'))
  assert.notDeepEqual(code.records[0].identity, work.records[0].identity)
  const [sameCode, jira] = await read(git('ado'), board('jira'))
  assert.deepEqual(code, sameCode)
  assert.equal(jira.records[0].identity.provider, 'jira')
  const [github, sameWork] = await read(git('github'), board('jira'))
  assert.deepEqual(jira, sameWork)
  assert.equal(github.records[0].identity.provider, 'github')
})

test('credential rotation preserves source identity, project or namespace changes do not', async () => {
  async function identity(id, projectId, namespace) {
    const connector = mock(id, 'ado', 'sourceControl', async () => complete([{ ...commit, namespace }]))
    const page = await readBoundPage(connector, { ...request, binding: { ...binding, projectId, connectionId: id } })
    return page.records[0].identity
  }
  const original = await identity('a', 'crm', 'repo')
  assert.deepEqual(original, await identity('b', 'crm', 'repo'))
  assert.notDeepEqual(original, await identity('a', 'other', 'repo'))
  assert.notDeepEqual(original, await identity('a', 'crm', 'fork'))
})

test('empty intermediate page is not final; preserve boundaries and reject stuck cursors', async () => {
  const first = { ok: true, complete: false, nextCursor: 'next', coveredThrough: null, records: [] }
  const connector = mock('git', 'ado', 'sourceControl', async input => {
    assert.equal(input.since, request.since)
    assert.equal(input.partition, 'main')
    return input.cursor === 'next' ? complete([]) : first
  })
  assert.deepEqual(await readBoundPage(connector, request), first)
  const next = { ...request, cursor: 'next' }
  assert.deepEqual(await readBoundPage(connector, next), complete([]))
  connector.readPage = async () => first
  assert.equal((await readBoundPage(connector, next)).code, 'invalidPage')
})

test('reject mismatched connections before I/O and fail the whole page on mixed scope', async () => {
  const connector = mock('board', 'jira', 'workItems', () => assert.fail('Unexpected read'))
  assert.equal((await readBoundPage(connector, request)).code, 'scopeMismatch')
  const wrongCapability = { ...binding, connectionId: 'board' }
  assert.equal((await readBoundPage(connector, { ...request, binding: wrongCapability })).code, 'unsupported')
  for (const change of [{ resourceId: 'other' }, { kind: 'workItem' }, { version: '' }]) {
    const git = mock('git', 'ado', 'sourceControl', async () => complete([commit, { ...commit, ...change }]))
    const result = await readBoundPage(git, request)
    assert.equal(result.code, 'version' in change ? 'invalidPage' : 'scopeMismatch')
    assert.ok(!('records' in result))
  }
})

test('access, availability and version failures are not empty successes or deletion signals', async () => {
  for (const code of ['unauthorized', 'forbidden', 'unsupported', 'incompatible', 'notFound', 'rateLimited', 'unavailable']) {
    const failure = { ok: false, code, message: code }
    if (['rateLimited', 'unavailable'].includes(code)) failure.retryAfterMs = 5000
    const connector = mock('git', 'ado', 'sourceControl', async () => failure)
    assert.deepEqual(await readBoundPage(connector, request), failure)
  }
})
