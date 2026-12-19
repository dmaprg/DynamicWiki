import { object } from './ado.ts'
import type { DatabaseSync } from 'node:sqlite'
import type { Layout } from '../../shared'

export interface Publisher {
  accountId: string
  projectId: string
  wikiId: string
  root: string
  automatic: boolean
  layout?: Layout
}

export interface SyncConfig {
  selectionId: string
  readerId: string
  publisher?: Publisher
  portal: string
  minutes?: number
}

export function readConfig(raw = process.env.DYNAMICWIKI_SYNC): SyncConfig | undefined {
  if (!raw) return
  const data: unknown = JSON.parse(raw)
  const id = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9-]+$/i.test(value)
  if (!object(data) || !id(data.selectionId) || !id(data.readerId) || data.uniformReadAccess !== true)
    throw new Error('Sync requires a saved selection ID, reader ID and confirmed uniform read access.')
  const url = new URL(typeof data.portal === 'string' ? data.portal : 'http://127.0.0.1:8080/')
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')))
    throw new Error('Use an HTTPS or loopback portal without credentials, query or fragment.')
  const config: SyncConfig = { selectionId: data.selectionId, readerId: data.readerId, portal: url.href }
  if (data.minutes !== undefined) {
    if (typeof data.minutes !== 'number' || ![15, 30, 60, 360, 1440].includes(data.minutes))
      throw new Error('Select a supported polling interval.')
    config.minutes = data.minutes
  }
  const target = data.publisher
  if (target !== undefined) {
    if (!object(target) || !id(target.accountId) || target.accountId.toLowerCase() === data.readerId.toLowerCase() ||
        !id(target.projectId) || !id(target.wikiId) || target.audienceApproved !== true ||
        typeof target.root !== 'string' || !/^\/[a-z0-9][a-z0-9 _-]{0,70}$/i.test(target.root))
      throw new Error('Publication requires a separate writer, project and Wiki IDs, approved audience and dedicated root.')
    config.publisher = {
      accountId: target.accountId, projectId: target.projectId, wikiId: target.wikiId,
      root: target.root, automatic: target.automatic === true
    }
    if (target.layout === 'standard' || target.layout === 'full') config.publisher.layout = target.layout
  }

  return config
}

export function savedConfig(db: DatabaseSync) {
  const row = db.prepare('SELECT settings FROM schedule WHERE slot=1').get()
  return row ? readConfig(String(row.settings)) : undefined
}
