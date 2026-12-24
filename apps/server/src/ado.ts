import { AzureCliCredential, CredentialUnavailableError, AuthenticationRequiredError } from '@azure/identity'
import type { AdoAuth, AdoSession, Resource, ResourceGroup } from '../../shared'

export class DiscoveryError extends Error {
  readonly retryAfterMs: number
  constructor(message: string, status = 502, retryAfterMs = 0) {
    super(message)
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
  readonly status: number
}

const projectId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const endpoints: readonly [ResourceGroup['capability'], string][] = [
  ['sourceControl', 'git/repositories'],
  ['workItems', 'wit/workitemtypes'],
  ['pipelines', 'pipelines'],
  ['documents', 'wiki/wikis']
]

const demo: AdoSession = {
  organization: 'Offline sample', instanceId: 'demo',
  account: { id: 'demo', name: 'Sample administrator' },
  projects: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Customer Platform' }]
}
const preferredTypes = ['Epic', 'Task', 'Requirement', 'Change Request']
function workItemType(name: string): Resource {
  return { id: `wit:${name}`, name, preferred: preferredTypes.some(type => type.toLowerCase() === name.toLowerCase()) }
}

const samples: ResourceGroup[] = [
  { capability: 'sourceControl', ok: true, items: [{ id: '1', name: 'Customer API' }, { id: '2', name: 'Web portal' }] },
  { capability: 'workItems', ok: true, items: [...preferredTypes, 'Bug'].map(workItemType) },
  { capability: 'pipelines', ok: true, items: [{ id: '4', name: 'Customer CI' }] },
  { capability: 'documents', ok: true, items: [{ id: '5', name: 'Customer Platform Wiki' }] }
]

export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function parseTarget(body: unknown): { auth: AdoAuth; organization: string } {
  if (object(body)) {
    if (body.auth === 'demo') return { auth: 'demo', organization: demo.organization }
    if ((body.auth === 'entra' || body.auth === 'pat') && typeof body.organization === 'string') {
      const match = /^(?:https:\/\/dev\.azure\.com\/)?([a-z0-9][a-z0-9-]{0,49})\/?$/i.exec(body.organization.trim())
      if (match?.[1]) return { auth: body.auth, organization: match[1].toLowerCase() }
    }
  }
  throw new DiscoveryError('Enter the organization name or https://dev.azure.com/organization.', 400)
}

async function authorize(auth: 'entra' | 'pat', pat: string | undefined) {
  if (auth === 'pat') {
    if (!pat?.trim()) throw new DiscoveryError('Set DYNAMICWIKI_ADO_PAT before starting DynamicWiki.', 400)
    return `Basic ${Buffer.from(`:${pat.trim()}`).toString('base64')}`
  }
  try {
    const credential = new AzureCliCredential({ processTimeoutInMs: 15000 })
    const token = await credential.getToken('499b84ac-1321-427f-aa17-267ca6975798/.default')
    return `Bearer ${token.token}`
  } catch (error) {
    // SDK failures can include account details. Only return remediation to the browser.
    if (error instanceof CredentialUnavailableError || error instanceof AuthenticationRequiredError)
      throw new DiscoveryError('Azure CLI sign-in unavailable. Install Azure CLI and run az login --allow-no-subscriptions under the account running DynamicWiki.', 401)
    throw new DiscoveryError('Azure CLI could not obtain Azure DevOps access. Check tenant, network and organization policies.', 502)
  }
}

function failed(response: Response): never {
  const status = response.status
  if (status === 401 || response.redirected || (status >= 300 && status < 400))
    throw new DiscoveryError('Sign-in required. Check your selected account or PAT.', 401)
  if (status === 403) throw new DiscoveryError('Access denied. Check membership and read permissions.', 403)
  if (status === 404) throw new DiscoveryError('Not found or not visible to this account.', 404)
  if (status === 429) {
    const delay = response.headers.get('retry-after')
    const ms = delay && /^\d+$/.test(delay) ? Number(delay) * 1000 : Date.parse(delay ?? '') - Date.now()
    throw new DiscoveryError(`Rate limited. ${delay && /^\d+$/.test(delay) ? `Retry in ${delay} seconds.` : 'Retry later.'}`, 429,
      Number.isFinite(ms) ? Math.max(ms, 0) : 0)
  }
  if ([409, 412].includes(status)) throw new DiscoveryError('Remote version changed. Review before publishing.', 409)
  throw new DiscoveryError(`Azure DevOps returned HTTP ${status}.`)
}

function resource(value: unknown): Resource {
  if (!object(value) || (typeof value.id !== 'string' && typeof value.id !== 'number')
      || !String(value.id).trim() || typeof value.name !== 'string' || !value.name.trim())
    throw new DiscoveryError('Invalid resource metadata returned by Azure DevOps.')
  return { id: String(value.id), name: value.name }
}

type Query = { query: string }
type WikiWrite = { content: string; etag: string | null }
type WikiMove = { path: string; newPath: string; newOrder: number }

type AdoRead = (path: string) => Promise<{ data: unknown }>

export async function wikiIdentity(read: AdoRead, project: string, wiki: string) {
  if (!/^[a-z0-9-]+$/i.test(project) || !/^[a-z0-9-]+$/i.test(wiki))
    throw new DiscoveryError('Choose a valid project and Wiki.', 400)
  const { data: info } = await read(`_apis/projects/${project}`)
  if (!object(info) || typeof info.name !== 'string' || !info.name || typeof info.id !== 'string' ||
      info.id.toLowerCase() !== project.toLowerCase())
    throw new DiscoveryError('Cannot verify the Azure DevOps project ID.', 403)
  const { data } = await read(`${project}/_apis/wiki/wikis/${wiki}`)
  if (!object(data) || typeof data.id !== 'string' || data.id.toLowerCase() !== wiki.toLowerCase() ||
      typeof data.projectId !== 'string' || data.projectId.toLowerCase() !== project.toLowerCase() ||
      typeof data.name !== 'string')
    throw new DiscoveryError('Cannot verify the Wiki belongs to this project.', 403)
  return { project: info.name.toLowerCase(), name: data.name.toLowerCase(), repositoryId: data.repositoryId, type: data.type }
}

type AdoRequest = (path: string, cursor?: string, body?: Query | WikiWrite | WikiMove) =>
  Promise<{ data: unknown; next: string | null; etag: string | null }>

function writableWiki(get: AdoRequest): AdoRequest {
  let verified = ''
  return async (path: string, cursor?: string, body?: Query | WikiWrite | WikiMove) => {
    if (body && !('query' in body)) {
      const route = /^([a-z0-9-]+)\/_apis\/wiki\/wikis\/([a-z0-9-]+)\/(?:pages\?|pagemoves$)/i.exec(path)
      if (!route) throw new DiscoveryError('Invalid destination Wiki route.', 400)
      if (verified !== route[0]) {
        const destination = await wikiIdentity(get, route[1]!, route[2]!)
        if (destination.project === 'mct' || destination.name === 'mct.wiki')
          throw new DiscoveryError('MCT is read-only. Publish to Devops instead.', 403)
        verified = route[0]
      }
    }
    return get(path, cursor, body)
  }
}

export function discovery(pat: string | undefined, send: typeof fetch = fetch, signIn = authorize) {
  async function client(auth: 'entra' | 'pat', organization: string) {
    const authorization = await signIn(auth, pat)
    async function get(path: string, cursor?: string, body?: WikiWrite | Query | WikiMove) {
      const query = body && 'query' in body ? body : undefined
      const write = body && 'content' in body ? body : undefined
      const move = body && 'newOrder' in body ? body : undefined
      if (move && (!/^[a-z0-9-]+\/_apis\/wiki\/wikis\/[a-z0-9-]+\/pagemoves$/i.test(path) ||
          !Number.isSafeInteger(move.newOrder) || move.newOrder < 0 ||
          (move.newPath !== move.path && (!/\/Repository [0-9a-f]{12}$/.test(move.path) ||
            move.newPath.slice(0, move.newPath.lastIndexOf('/')) !== move.path.slice(0, move.path.lastIndexOf('/'))))))
        throw new DiscoveryError('Invalid Wiki page move.', 400)
      if (query && !/^[a-z0-9-]+\/_apis\/wit\/wiql\?\$top=\d+$/i.test(path))
        throw new DiscoveryError('Invalid work item query destination.', 400)
      const signal = AbortSignal.timeout(30000)
      const url = new URL(`https://dev.azure.com/${organization}/${path}`)
      if (path !== '_apis/connectionData') url.searchParams.set('api-version', '7.1')
      if (cursor) url.searchParams.set('continuationToken', cursor)
      try {
        const headers: Record<string, string> = {
          Authorization: authorization, Accept: 'application/json', 'X-TFS-FedAuthRedirect': 'Suppress'
        }
        if (body) headers['Content-Type'] = 'application/json'
        if (write) {
          if (write.etag) headers['If-Match'] = write.etag
          else headers['If-None-Match'] = '*'
        }
        const response = await send(url, {
          signal, redirect: 'manual',
          headers, ...(write ? { method: 'PUT', body: JSON.stringify({ content: write.content }) } :
            query || move ? { method: 'POST', body: JSON.stringify(query ?? move) } : {})
        })
        if ((write || move) && response.status === 403) throw new DiscoveryError('ADO denied Wiki write access. Check Wiki permissions.', 403)
        if (!response.ok) failed(response)
        if (!response.headers.get('content-type')?.toLowerCase().includes('application/json'))
          throw new DiscoveryError('Expected JSON from Azure DevOps. Check sign-in and network access.')
        const data: unknown = await response.json()
        return { data, next: response.headers.get('x-ms-continuationtoken'), etag: response.headers.get('etag') }
      } catch (error) {
        if (error instanceof DiscoveryError) throw error
        if (signal.aborted) throw new DiscoveryError('Azure DevOps request timed out.', 504)
        if (error instanceof SyntaxError) throw new DiscoveryError('Invalid JSON returned by Azure DevOps.')
        if (error instanceof TypeError) throw new DiscoveryError('Cannot reach dev.azure.com. Check network, proxy and TLS settings.')
        throw error
      }
    }
    async function list(path: string, types = false) {
      const items: Resource[] = []
      const typeNames = new Set<string>()
      const seen = new Set<string>()
      let cursor: string | undefined
      do {
        const { data, next } = await get(path, cursor)
        if (!object(data) || !Array.isArray(data.value))
          throw new DiscoveryError('Expected an Azure DevOps resource list.')
        for (const item of data.value) {
          if (!types) items.push(resource(item))
          else {
            if (!object(item) || typeof item.name !== 'string' || !item.name.trim())
              throw new DiscoveryError('Invalid work item type returned by Azure DevOps.')
            const name = item.name.trim()
            if (!item.isDisabled && !typeNames.has(name.toLowerCase())) {
              typeNames.add(name.toLowerCase())
              items.push(workItemType(name))
            }
          }
        }
        if (!next) break
        if (seen.has(next) || seen.size >= 99) throw new DiscoveryError('Incomplete resource list: pagination limit or repeated cursor.')
        seen.add(next)
        cursor = next
      } while (cursor)
      return items
    }
    const { data } = await get('_apis/connectionData')
    if (!object(data) || typeof data.instanceId !== 'string' || !data.instanceId ||
        !object(data.authenticatedUser) || typeof data.authenticatedUser.id !== 'string' ||
        !data.authenticatedUser.id || data.authenticatedUser.id === '00000000-0000-0000-0000-000000000000')
      throw new DiscoveryError('Could not verify the Azure DevOps identity.', 401)
    const user = data.authenticatedUser
    const account = resource({ id: user.id, name: user.providerDisplayName || user.customDisplayName || user.displayName || user.id })
    return { list, get, instanceId: data.instanceId, account }
  }

  return {
    async wikiClient(organization: string, instanceId: string, accountId: string) {
      const remote = await client('entra', parseTarget({ auth: 'entra', organization }).organization)
      if (remote.account.id !== accountId || remote.instanceId !== instanceId)
        throw new DiscoveryError('Account changed. Test the connection again.', 409)
      return writableWiki(remote.get)
    },
    async interactive(auth: 'entra' | 'pat', organization: string, instanceId: string, accountId: string) {
      const target = parseTarget({ auth, organization })
      const remote = await client(auth, target.organization)
      if (remote.account.id !== accountId || remote.instanceId !== instanceId)
        throw new DiscoveryError('Account changed. Test the connection again.', 409)
      return (path: string, cursor?: string, body?: Query | WikiWrite | WikiMove) => {
        if (body && !('query' in body)) throw new DiscoveryError('This identity is read-only.', 403)
        return remote.get(path, cursor, body)
      }
    },
    async background(organization: string, instanceId: string, accountId: string, allowWrite = false) {
      const target = parseTarget({ auth: 'pat', organization })
      const remote = await client('pat', target.organization)
      if (remote.account.id !== accountId || remote.instanceId !== instanceId)
        throw new DiscoveryError('Background identity or organization changed.', 403)
      if (allowWrite) return writableWiki(remote.get)
      return (path: string, cursor?: string, body?: Query | WikiWrite | WikiMove) => {
        if (body && !('query' in body) && !allowWrite) throw new DiscoveryError('This identity is read-only.', 403)
        return remote.get(path, cursor, body)
      }
    },
    async test(body: unknown): Promise<AdoSession> {
      const { auth, organization } = parseTarget(body)
      if (auth === 'demo') return demo
      const { list, instanceId, account } = await client(auth, organization)
      return { organization, instanceId, account, projects: await list('_apis/projects') }
    },
    async resources(body: unknown): Promise<ResourceGroup[]> {
      const { auth, organization } = parseTarget(body)
      if (!object(body) || typeof body.projectId !== 'string' || !projectId.test(body.projectId))
        throw new DiscoveryError('Choose an Azure DevOps project.', 400)
      if (auth === 'demo') {
        if (body.projectId !== demo.projects[0]?.id) throw new DiscoveryError('Unknown sample project.', 400)
        return samples
      }
      const { list, instanceId, account } = await client(auth, organization)
      if (instanceId !== body.instanceId || account.id !== body.accountId)
        throw new DiscoveryError('Account or organization changed. Test the connection again.', 409)
      return Promise.all(endpoints.map(async ([capability, path]): Promise<ResourceGroup> => {
        try {
          return { capability, ok: true, items: await list(`${body.projectId}/_apis/${path}`, capability === 'workItems') }
        } catch (error) {
          if (!(error instanceof DiscoveryError) || error.status === 401) throw error
          return { capability, ok: false, message: error.message }
        }
      }))
    }
  }
}
