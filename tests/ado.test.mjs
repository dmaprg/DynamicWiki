import assert from 'node:assert/strict'
import { test } from 'node:test'
import { discovery } from '../apps/server/src/ado.ts'

const projectId = '22222222-2222-4222-8222-222222222222'
const target = { auth: 'pat', organization: 'https://dev.azure.com/Example/' }
const scope = { ...target, projectId, accountId: 'local', instanceId: 'instance' }
const identity = { instanceId: 'instance', authenticatedUser: { id: 'local', providerDisplayName: 'Example user' } }
const page = value => Response.json({ value })
const noAccess = () => assert.fail('Should not access Azure')

test('offline preview requires neither sign-in nor transport; invalid inputs stop before sign-in', async () => {
  const client = discovery(undefined, noAccess, noAccess)
  const sample = await client.test({ auth: 'demo' })
  assert.equal((await client.resources({ auth: 'demo', projectId: sample.projects[0].id })).length, 4)
  for (const organization of ['https://example.invalid', '../example', 'org?query', 'org/project'])
    await assert.rejects(client.test({ ...target, organization }), { status: 400 })
  await assert.rejects(client.resources({ ...scope, projectId: 'not-a-project-id' }), { status: 400 })
  await assert.rejects(discovery(undefined, noAccess).test(target), /DYNAMICWIKI_ADO_PAT/)
})

test('PAT reads only Azure DevOps with pagination and returns just account and project metadata', async () => {
  const paths = []
  const client = discovery('test-only', async (url, init) => {
    assert.equal(url.origin, 'https://dev.azure.com')
    assert.equal(init.redirect, 'manual')
    assert.match(init.headers.Authorization, /^Basic /)
    paths.push(url.pathname)
    if (url.pathname.endsWith('connectionData')) return Response.json(identity)
    assert.equal(url.searchParams.get('api-version'), '7.1')
    if (url.searchParams.get('continuationToken') === '5')
      return page([{ id: projectId, name: 'CRM', description: 'not requested' }])
    return Response.json({ value: [] }, { headers: { 'x-ms-continuationtoken': '5' } })
  })
  assert.deepEqual(await client.test(target), {
    organization: 'example', account: { id: 'local', name: 'Example user' },
    instanceId: 'instance', projects: [{ id: projectId, name: 'CRM' }]
  })
  assert.deepEqual(paths, ['/example/_apis/connectionData', '/example/_apis/projects', '/example/_apis/projects'])
})

test('Entra resources keep permission, throttling, empty lists and numeric IDs distinct', async () => {
  const client = discovery(undefined, async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer sample')
    if (url.pathname.endsWith('connectionData')) return Response.json(identity)
    assert.ok(url.pathname.startsWith(`/example/${projectId}/_apis/`))
    if (url.pathname.endsWith('/git/repositories')) return page([])
    if (url.pathname.endsWith('/wit/workitemtypes')) return new Response(null, { status: 403 })
    if (url.pathname.endsWith('/pipelines')) return page([{ id: 7, name: 'Build' }])
    if (url.pathname.endsWith('/wiki/wikis')) return new Response(null, { status: 429, headers: { 'retry-after': '3' } })
    return noAccess()
  }, async method => {
    assert.equal(method, 'entra')
    return 'Bearer sample'
  })
  const result = await client.resources({ ...scope, auth: 'entra' })
  assert.deepEqual(result[0].items, [])
  assert.match(result[1].message, /Access denied/)
  assert.deepEqual(result[2].items, [{ id: '7', name: 'Build' }])
  assert.match(result[3].message, /3 seconds/)
})

test('project work item discovery prioritizes supported defaults and refreshes additional types', async () => {
  const types = ['Epic', 'Task', 'Requirement', 'Change Request'].map(name => ({ name }))
  const client = discovery('test-only', async url => {
    if (url.pathname.endsWith('connectionData')) return Response.json(identity)
    if (url.pathname.endsWith('/wit/workitemtypes')) return page(types)
    return page([])
  })
  const group = (await client.resources(scope))[1]
  assert.deepEqual(group.items.map(item => item.name), types.map(item => item.name))
  assert.ok(group.items.every(item => item.preferred))
  types.push({ name: 'Bug' }, { name: 'Legacy', isDisabled: true }, { name: ' bug ' })
  const next = (await client.resources(scope))[1]
  assert.deepEqual(next.items.filter(item => !item.preferred), [{ id: 'wit:Bug', name: 'Bug', preferred: false }])
})

test('identity change, login redirects and malformed pages never produce a successful empty list', async () => {
  const client = discovery('test-only', async () => Response.json(identity))
  await assert.rejects(client.resources({ ...scope, accountId: 'changed' }), { status: 409 })
  for (const [reply, status] of [
    [() => new Response(null, { status: 302 }), 401],
    [() => new Response(null, { status: 401 }), 401],
    [() => new Response('<html>Sign in</html>'), 502],
    [() => Response.json({ value: [] }, { headers: { 'x-ms-continuationtoken': 'same' } }), 502],
    [() => Response.json({ count: 0 }), 502]
  ]) {
    const mock = discovery('test-only', async url =>
      url.pathname.endsWith('connectionData') ? Response.json(identity) : reply())
    await assert.rejects(mock.test(target), { status })
  }
})
