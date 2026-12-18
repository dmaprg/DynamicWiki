import type { Project } from '../../shared'

export interface Connection {
  id: string
  provider: string
  instanceId: string
  endpoint: string
  credentialRef: string | null
}

const kinds = {
  sourceControl: ['repository', 'branch', 'commit', 'pullRequest', 'file'],
  workItems: ['workItem', 'comment', 'iteration'],
  pipelines: ['pipeline', 'run', 'stage', 'artifact', 'deployment'],
  documents: ['page', 'document']
} as const

export type ReadCapability = keyof typeof kinds

export function isReadCapability(value: unknown): value is ReadCapability {
  return typeof value === 'string' && Object.hasOwn(kinds, value)
}

export interface ResourceBinding {
  id: string
  projectId: Project['id']
  connectionId: Connection['id']
  capability: ReadCapability
  resourceId: string
}

export interface ReadRequest {
  binding: ResourceBinding
  partition: string
  cursor: string | null
  since: string | null
}

export interface SourceRecord {
  resourceId: string
  namespace: string
  kind: (typeof kinds)[ReadCapability][number]
  externalId: string
  version: string
  url: string
  title: string
  occurredAt: string | null
}

// Identity belongs to the source, not to a particular connection or import.
export interface SourceIdentity {
  projectId: string
  provider: string
  instanceId: string
  namespace: string
  kind: SourceRecord['kind']
  externalId: string
}

export type Page<T> = {
  ok: true
  records: readonly T[]
} & (
  | { complete: false; nextCursor: string; coveredThrough: null }
  | { complete: true; nextCursor: null; coveredThrough: string | null }
)

type Failure = { ok: false; message: string } & (
  | { code: 'rateLimited' | 'unavailable'; retryAfterMs: number | null }
  | { code: 'unauthorized' | 'forbidden' | 'unsupported' | 'incompatible' | 'notFound'
      | 'scopeMismatch' | 'invalidPage' }
)

export type ReadResult<T = SourceRecord> = Page<T> | Failure

export interface ReadConnector {
  readonly connection: Connection
  readonly capabilities: readonly ReadCapability[]
  readPage(request: ReadRequest): Promise<ReadResult>
}

export async function readBoundPage(
  connector: ReadConnector, request: ReadRequest
): Promise<ReadResult<SourceRecord & { identity: SourceIdentity }>> {
  const { binding, cursor } = request
  const { connection } = connector
  if (binding.connectionId !== connection.id)
    return { ok: false, code: 'scopeMismatch', message: 'Binding belongs to another connection.' }
  if (!connector.capabilities.includes(binding.capability))
    return { ok: false, code: 'unsupported', message: `Unsupported capability: ${binding.capability}` }

  const page = await connector.readPage(request)
  if (!page.ok) return page
  if (!page.complete && (!page.nextCursor.trim() || page.nextCursor === cursor))
    return { ok: false, code: 'invalidPage', message: 'Continuation cursor did not advance.' }

  const allowed: readonly string[] = kinds[binding.capability]
  const records = []
  for (const record of page.records) {
    if (record.resourceId !== binding.resourceId || !allowed.includes(record.kind))
      return { ok: false, code: 'scopeMismatch', message: 'Record outside the requested resource or capability.' }
    if (!record.namespace.trim() || !record.externalId.trim() || !record.version.trim())
      return { ok: false, code: 'invalidPage', message: 'Source identity or version is missing.' }
    const identity: SourceIdentity = {
      projectId: binding.projectId,
      provider: connection.provider,
      instanceId: connection.instanceId,
      namespace: record.namespace,
      kind: record.kind,
      externalId: record.externalId
    }
    records.push({ ...record, identity })
  }
  return { ...page, records }
}
