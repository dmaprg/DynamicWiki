import type { DatabaseSync } from 'node:sqlite'
import type { SearchPage, SyncStatus } from '../../shared'
import { DiscoveryError } from './ado.ts'

function day(value: unknown) {
  if (value === undefined || value === '') return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)
    throw new DiscoveryError('Choose a valid UTC date.', 400)
  return value
}

export function searchRecords(db: DatabaseSync, sync: SyncStatus, input: Record<string, unknown>): SearchPage {
  if (sync.state !== 'completed') throw new DiscoveryError('Complete synchronization before searching.', 409)
  const { query, binding = '', kind = '', offset = 0 } = input
  if (typeof query !== 'string' || !query.trim() || query.length > 160 || query.includes('\0'))
    throw new DiscoveryError('Enter a search term of up to 160 characters.', 400)
  if (typeof binding !== 'string' || typeof kind !== 'string' ||
      !sync.steps.some(s => (!binding || s.binding === binding) && (!kind || s.kind === kind)))
    throw new DiscoveryError('Choose a resource and type from the current selection.', 400)
  const from = day(input.from)
  const to = day(input.to)
  if (from && to && from > to) throw new DiscoveryError('Start date must not follow end date.', 400)
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
    throw new DiscoveryError('Invalid search offset.', 400)
  const term = query.trim()
  if (input.exact !== undefined && typeof input.exact !== 'boolean')
    throw new DiscoveryError('Choose a valid ID search mode.', 400)
  // Build only from this verified snapshot. No other project's terms or ranking statistics participate.
  db.exec(`CREATE VIRTUAL TABLE temp.recordSearch USING fts5(title, externalId, tokenize='trigram')`)
  try {
    db.prepare(`INSERT INTO temp.recordSearch(rowid,title,externalId)
      SELECT i.rowid,i.title,i.externalId FROM metadataJobs j
      JOIN resourceBindings b ON b.projectId=j.projectId AND b.connectionId=j.connectionId AND b.active=1
      JOIN imports i ON i.bindingId=b.id AND i.current=1
      WHERE j.id=? AND (?='' OR b.id=?) AND (?='' OR i.kind=?)
        AND (? IS NULL OR i.occurredAt>=?) AND (? IS NULL OR substr(i.occurredAt,1,10)<=?)`)
      .run(sync.id, binding, binding, kind, kind, from, from, to, to)
    // Trigrams cannot match a one- or two-character term, including common Chinese words.
    const short = Array.from(term).length < 3
    const match = input.exact ? 's.externalId=? COLLATE NOCASE' :
      short ? 'instr(lower(s.title),lower(?)) OR instr(lower(s.externalId),lower(?))' : 'recordSearch MATCH ?'
    const args = input.exact ? [term] : short ? [term, term] : [`"${term.replaceAll('"', '""')}"`]
    const rows = db.prepare(`SELECT i.*,v.name FROM temp.recordSearch s JOIN imports i ON i.rowid=s.rowid
      JOIN resourceBindings b ON b.id=i.bindingId
      JOIN metadataVersions v ON v.bindingId=b.id AND v.version=b.currentVersion
      WHERE (${match}) ORDER BY (i.externalId=? COLLATE NOCASE) DESC,i.occurredAt DESC,i.rowid
      LIMIT 51 OFFSET ?`).all(...args, term, offset)
    return { more: rows.length > 50, records: rows.slice(0, 50).map(row => ({
      id: String(row.externalId), title: String(row.title), source: String(row.name), kind: String(row.kind),
      version: String(row.version), url: String(row.url), date: row.occurredAt ? String(row.occurredAt) : null
    })) }
  } finally {
    db.exec('DROP TABLE temp.recordSearch')
  }
}
