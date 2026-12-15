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
  progress: {
    state: string
    processed: number
    total: number
    attempts: number
    updatedAt: number
    error: string | null
  } | null
}
