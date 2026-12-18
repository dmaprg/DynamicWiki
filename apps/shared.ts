export interface Project {
  id: string
  name: string
  createdAt: string
}

export interface Overview {
  owner: string | null
  projects: Project[]
  worker: boolean
  version: string
}

export type AdoAuth = 'entra' | 'pat' | 'demo'
export interface Resource {
  id: string
  name: string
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
  path: string
  markdown: string
}

export interface SyncStatus {
  id: string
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
}
