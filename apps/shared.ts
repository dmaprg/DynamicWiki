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
