export interface Project {
  id: string
  name: string
  createdAt: string
}

export interface Overview {
  bottleneckDays: number
  lastConnection?: ConnectionHint
  owner: string | null
  projects: Project[]
  worker: boolean
  version: string
  diagnostics: {
    port: number
    uptime: number
    node: string
    schema: number
    bytes: number
    lastBeat: number
    pending: number
    failed: number
    scheduled: boolean
  }
}

export type AdoAuth = 'entra' | 'pat' | 'demo'
export interface ConnectionHint {
  auth: AdoAuth
  organization: string
  instanceId: string
  accountId: string
  projectId: string
  localProjectId: string
}
export interface Resource {
  id: string
  name: string
  preferred?: boolean
}

export interface AdoSession {
  organization: string
  account: Resource
  instanceId: string
  projects: Resource[]
}

export type ResourceGroup = {
  capability: 'sourceControl' | 'workItems' | 'pipelines' | 'documents'
} & ({ ok: true; items: Resource[] } | { ok: false; message: string })

export interface SelectionItem {
  capability: ResourceGroup['capability']
  resourceId: string
}

export interface Selection {
  verificationError?: string
  retiredBoards?: boolean
  groups: ResourceGroup[]
  selected: SelectionItem[]
  revision: string | null
  sync?: SyncStatus
  progress: {
    state: string
    processed: number
    total: number
    attempts: number
    updatedAt: number
    error: string | null
  } | null
}

export interface WikiPreview {
  importedFrom?: string
  path: string
  label?: string
  repositoryName?: string
  legacyFolder?: string
  markdown: string
}

export interface SyncStep {
  binding: string
  name: string
  kind: string
  state: string
  error: string | null
  count: number
}

export interface RecordPage {
  records: { title: string; url: string; date: string | null; id: string }[]
  more: boolean
}

export interface SearchPage {
  records: (RecordPage['records'][number] & { source: string; kind: string; version: string })[]
  more: boolean
}

export type Layout = 'standard' | 'full'
export interface WikiPlan {
  importedCount: number
  linkCount: number
  pages: WikiPreview[]
  snapshot: string
  history: { time: number; destination: string; path: string; result: string }[]
}
export interface Comparison {
  token: string
  renames: FolderRename[]
  changes: { path: string; before: string | null; action: string }[]
}
export interface FolderRename {
  from: string
  to: string
}
export interface PublishProgress {
  phase: 'Checking pages' | 'Publishing' | 'Renaming folders' | 'Ordering pages'
  completed: number
  total: number
}

export interface SyncStatus {
  id: string
  scheduled: boolean
  state: string
  processed: number
  lastSuccess: number | null
  coveredThrough: number | null
  started: number | null
  error: string | null
  publication: string | null
  coverage: { name: string; count: number }[]
  pages: WikiPreview[]
  target: string | null
  autoPublish: boolean
  steps: SyncStep[]
  history: { time: number; state: string; processed: number; error: string | null }[]
  scheduleMinutes: number | null
  locked: boolean
}

export interface ProjectSource {
  localId: string
  upstream: string
  resources: string[]
  state: string
  lastSuccess: number | null
  warning: string | null
}
