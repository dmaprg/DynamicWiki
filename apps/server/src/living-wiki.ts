import type { DatabaseSync } from 'node:sqlite'
import type { WikiPreview } from '../../shared'
import { DiscoveryError, object } from './ado.ts'
import { digest, type Remote } from './imports.ts'
import type { Publisher } from './sync-config.ts'

function escape(value: string) {
  return value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}[\]()<>!|#@~]/g, '\\$&')
}

export function previews(db: DatabaseSync, project: string, connection: string, portal: string): WikiPreview[] {
  const resources = db.prepare(`SELECT b.id,b.capability,v.name FROM resourceBindings b
    JOIN metadataVersions v ON v.bindingId=b.id AND v.version=b.currentVersion
    WHERE projectId=? AND connectionId=? ORDER BY v.name,b.id`).all(project, connection)
  const records = db.prepare(`SELECT externalId,title,url,occurredAt FROM imports
    WHERE bindingId=? AND current=1 AND kind=? ORDER BY occurredAt DESC,externalId LIMIT 50`)
  const count = db.prepare('SELECT count(*) AS n FROM imports WHERE bindingId=? AND current=1 AND kind=?')
  const pages: WikiPreview[] = []
  function add(path: string, title: string, body: string) {
    pages.push({ path, markdown: `# ${title}\n\n> DynamicWiki managed snapshot · selected resources only\n\n${body}` +
      `\n\n---\n\n[Open DynamicWiki Web App](<${portal}>)` })
  }
  const index: string[] = []
  const pipelines: string[] = []
  for (const row of resources) {
    const name = escape(String(row.name))
    const total = (kind: string) => Number(count.get(row.id!, kind)?.n)
    const links = (kind: string) => {
      const lines = records.all(row.id!, kind).map(r =>
        `- [${escape(String(r.title))}](<${r.url}>)${r.occurredAt ? ` · ${r.occurredAt}` : ''}`)
      if (!lines.length) return 'No records in this snapshot.'
      if (total(kind) > lines.length) lines.push(`\nShowing ${lines.length} of ${total(kind)}.`)
      return lines.join('\n')
    }
    index.push(`- ${name} · ${row.capability}`)
    if (row.capability === 'sourceControl') {
        const key = digest(String(row.id)).slice(0, 12)
      add(`Repository ${key}`, `${name} · Summary`,
        `Default branch: ${total('file')} files, ${total('commit')} commits. Repository-wide: ${total('pullRequest')} PRs.`)
      add(`Repository ${key}/Structure`, `${name} · Structure`, links('file'))
      add(`Repository ${key}/Recent Changes`, `${name} · Recent Changes`,
        `## Commits\n\n${links('commit')}\n\n## Pull requests\n\n${links('pullRequest')}`)
    } else if (row.capability === 'pipelines') {
      pipelines.push(`## ${name}\n\n${links('pipeline')}\n\nCompleted runs: ${total('run')}\n\n${links('run')}`)
    } else {
      const board = row.capability === 'workItems'
      add(`${board ? 'Board' : 'Wiki'} ${digest(String(row.id)).slice(0, 12)}`, name,
        links(board ? 'workItem' : 'page'))
    }
  }
  if (pipelines.length) add('Pipeline Index', 'Pipeline Index', pipelines.join('\n\n'))
  add('Project Resources', 'Project Resources', index.join('\n'))
  return pages
}

export async function publishPage(db: DatabaseSync, get: Remote, owner: string, target: Publisher,
                                  page: WikiPreview, active: () => boolean) {
  const path = `${target.root}/${page.path}`
  const route = `${target.projectId}/_apis/wiki/wikis/${target.wikiId}/pages?path=${encodeURIComponent(path)}`
  const previous = db.prepare('SELECT * FROM publications WHERE target=?').get(route)
  const hash = digest(page.markdown)
  const conflict = () => new DiscoveryError(`Review Wiki conflict: ${path}. Existing content was not overwritten.`, 409)
  if (previous && previous.owner !== owner) throw conflict()
  let version: string | null = null
  let identical = false
  try {
    const { data, etag } = await get(`${route}&includeContent=true`)
    if (!object(data) || data.path !== path || !etag || typeof data.content !== 'string') throw conflict()
    version = etag
    identical = data.content === page.markdown
    const owned = previous && previous.etag === etag && previous.digest === digest(data.content)
    if (!owned && !(identical && previous?.pending === hash)) throw conflict()
  } catch (error) {
    if (!(error instanceof DiscoveryError) || error.status !== 404 || previous?.etag) throw error
  }
  if (!active()) throw new DiscoveryError('Selection or lease changed before publication.', 409)
  if (!identical) {
    // Persist intent before network I/O so a lost response can be reconciled without adopting a human page.
    db.prepare(`INSERT INTO publications VALUES (?,?,'','',0,?)
      ON CONFLICT(target) DO UPDATE SET pending=excluded.pending`).run(route, owner, hash)
    const result = await get(route, undefined, { etag: version, content: page.markdown })
    if (!object(result.data) || result.data.path !== path || !result.etag)
      throw new DiscoveryError('Wiki write not confirmed. Reconcile before retrying.')
    version = result.etag
  }
  if (!identical || previous?.pending)
    db.prepare('UPDATE publications SET digest=?,etag=?,published=?,pending=NULL WHERE target=?')
      .run(hash, version, Date.now(), route)
  return identical ? 'unchanged' : 'published'
}
