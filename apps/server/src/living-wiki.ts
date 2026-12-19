import type { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import type { Layout, WikiPreview } from '../../shared'
import { DiscoveryError, object } from './ado.ts'
import { digest, type Remote } from './imports.ts'
import type { Publisher } from './sync-config.ts'

function escape(value: string) {
  return value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}[\]()<>!|#@~]/g, '\\$&')
}

export function previews(db: DatabaseSync, project: string, connection: string, portal: string, scan?: number): WikiPreview[] {
  const resources = db.prepare(`SELECT b.id,b.capability,v.name FROM resourceBindings b
    JOIN metadataVersions v ON v.bindingId=b.id AND v.version=b.currentVersion
    WHERE projectId=? AND connectionId=? AND b.active=1 ORDER BY v.name,b.id`).all(project, connection)
  const records = db.prepare(`SELECT externalId,title,url,occurredAt FROM imports
    WHERE bindingId=? AND current=1 AND kind=? AND (? IS NULL OR seen=?) ORDER BY occurredAt DESC,externalId LIMIT 50`)
  const count = db.prepare('SELECT count(*) AS n FROM imports WHERE bindingId=? AND current=1 AND kind=? AND (? IS NULL OR seen=?)')
  const pages: WikiPreview[] = []
  function add(path: string, title: string, body: string) {
    pages.push({ path, markdown: `# ${title}\n\n> ${scan ? 'Incomplete scan · do not publish' : 'DynamicWiki managed snapshot · selected resources only'}\n\n${body}` +
      `\n\n---\n\n[Open DynamicWiki Web App](<${portal}>)` })
  }
  const index: string[] = []
  const pipelines: string[] = []
  for (const row of resources) {
    const name = escape(String(row.name))
    const total = (kind: string) => Number(count.get(row.id!, kind, scan ?? null, scan ?? null)?.n)
    const links = (kind: string) => {
      const lines = records.all(row.id!, kind, scan ?? null, scan ?? null).map(r =>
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

declare const DW_OUTLINES: string[]

export function outline(pages: WikiPreview[], layout: Layout, portal: string, partial = false): WikiPreview[] {
  const full = layout === 'full'
  const source = typeof DW_OUTLINES === 'undefined'
    ? readFileSync(`docs/STATIC-WIKI-${full ? 'FULL' : 'MVP'}.md`, 'utf8')
    : DW_OUTLINES[full ? 1 : 0]!
  const tree = source.split('```text')[1]!.split('```')[0]!
  const result: WikiPreview[] = []
  const parents: string[] = []
  const resources = pages.find(p => p.path === 'Project Resources')!
  const repositories = pages.filter(p => /^Repository [^/]+$/.test(p.path))
  const repositorySummary = repositories.map(p => p.markdown.split('\n\n---\n\n')[0]!.replace(/^# /, '## ')).join('\n\n')
  const files = pages.filter(p => p.path.endsWith('/Structure')).map(p => p.markdown).join('\n')
  const stack = [['.NET', /\.csproj|\.sln/i], ['Node.js', /package\.json/i], ['Docker', /Dockerfile/i],
    ['Python', /pyproject\.toml|requirements\.txt/i], ['Java', /pom\.xml|build\.gradle/i]] as const
  const indicators = stack.filter(([, pattern]) => pattern.test(files)).map(([name]) => name)
  const sections = tree.split(/\r?\n/).filter(line => /^[├└]── 📁/.test(line))
    .map(line => `- ${line.slice(7)}`).join('\n')
  const footer = `\n\n---\n\n[Open DynamicWiki Web App](<${portal}>)`
  function add(path: string, title: string, body: string) {
    result.push({ path, markdown: `# ${title}\n\n> ${partial ? 'Incomplete scan · do not publish' : 'DynamicWiki · selected sources'}\n\n${body}${footer}` })
  }
  add('', 'DynamicWiki', sections)
  let repoDepth = 0
  for (const line of tree.split(/\r?\n/)) {
    const match = /^((?:[ │]   )*)[├└]── (.+)$/.exec(line)
    if (!match) continue
    const depth = match[1]!.length / 4
    if (depth < repoDepth) repoDepth = 0
    const title = match[2]!.replace(/^\p{Extended_Pictographic} /u, '').replace(/^[^\x00-\x7F]+ /, '')
    parents.length = depth
    if (title === '[Repository Name]' && repositories.length) {
      repoDepth = depth + 1
    }
    parents.push(title.replaceAll('/', '-').replace(/[[\]]/g, ''))
    const path = parents.join('/')
    if (repoDepth) {
      for (const repo of repositories) {
        const location = path.replace('/Repository Name', `/${repo.path}`)
        const name = repo.markdown.split('\n')[0]!.slice(2).replace(/ · Summary$/, '')
        const suffix = /^(Directory )?Structure$/.test(title) ? '/Structure' :
          /^(Recent Changes|Change Summary)$/.test(title) ? '/Recent Changes' : ''
        const evidence = pages.find(p => p.path === repo.path + suffix)
        if (evidence && (title === '[Repository Name]' || /^(Repository )?Summary$/.test(title) ||
            (suffix && depth === repoDepth))) result.push({ ...evidence, path: location })
        else add(location, `${name} · ${title}`, 'No verified evidence for this topic in the imported snapshot. Review required.')
      }
      continue
    }
    const evidence = /Project Resources|Project Summary|Project Introduction|Project Scope|Component Index|Repositories|Repository Setup|System Overview/.test(title)
      ? [resources] : /Pipeline Index|Build and Test|Build Status|Build History|Delivery Evidence|Current (Project )?Status/.test(title)
        ? pages.filter(p => p.path === 'Pipeline Index')
        : /Related Resources|Documentation|References/.test(title) ? pages.filter(p => p.path.startsWith('Wiki '))
          : /Progress Summary|Requirements Overview|Sprint Status|Boards|Work Items/.test(title)
            ? pages.filter(p => p.path.startsWith('Board ')) : []
    const content = evidence.map(p => p.markdown.split('\n\n---\n\n')[0]!.replace(/^# /, '## ')).join('\n\n')
    const derived = /Technology Stack|Development Setup|Development Prerequisites/.test(title) && indicators.length
      ? `File indicators in the sampled repository paths: ${indicators.join(', ')}. Verify versions and prerequisites before setup.`
      : /Source Code|System Overview|Component Index|Change Summary/.test(title) ? repositorySummary : ''
    add(path, title, derived || content || (depth === 0 && /^\d\d\./.test(title)
      ? 'Browse the child pages for this section.' : 'No verified evidence for this topic in the imported snapshot. Review required.'))
  }
  return result
}

export async function inspectPage(db: DatabaseSync, get: Remote, owner: string, target: Publisher,
                                  page: WikiPreview) {
  const path = page.path ? `${target.root}/${page.path}` : target.root
  const route = `${target.projectId}/_apis/wiki/wikis/${target.wikiId}/pages?path=${encodeURIComponent(path)}`
  const previous = db.prepare('SELECT * FROM publications WHERE target=?').get(route)
  const hash = digest(page.markdown)
  const conflict = () => new DiscoveryError(`Review Wiki conflict: ${path}. Existing content was not overwritten.`, 409)
  if (previous && previous.owner !== owner) throw conflict()
  let version: string | null = null
  let identical = false
  let before: string | null = null
  try {
    const { data, etag } = await get(`${route}&includeContent=true`)
    if (!object(data) || data.path !== path || !etag || typeof data.content !== 'string') throw conflict()
    version = etag
    before = data.content
    identical = data.content === page.markdown
    const owned = previous && previous.etag === etag && previous.digest === digest(data.content)
    if (!owned && !(identical && previous?.pending === hash)) throw conflict()
  } catch (error) {
    if (!(error instanceof DiscoveryError) || error.status !== 404 || previous?.etag) throw error
  }
  return { version, before, identical, pending: !!previous?.pending, hash, path, route }
}

export async function publishPage(db: DatabaseSync, get: Remote, owner: string, target: Publisher,
                                  page: WikiPreview, active: () => boolean, expected?: string | null) {
  const current = await inspectPage(db, get, owner, target, page)
  const { identical, pending, hash, path, route } = current
  let version = current.version
  if (expected !== undefined && version !== expected)
    throw new DiscoveryError(`Page changed since review: ${path}. Compare again.`, 409)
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
  if (!identical || pending)
    db.prepare('UPDATE publications SET digest=?,etag=?,published=?,pending=NULL WHERE target=?')
      .run(hash, version, Date.now(), route)
  const result = identical ? 'unchanged' : 'published'
  db.prepare('INSERT INTO wikiHistory VALUES(?,?,?,?,?)')
    .run(owner, Date.now(), `${target.projectId}/${target.wikiId}`, path, result)
  return result
}
