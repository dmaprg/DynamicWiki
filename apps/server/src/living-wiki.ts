import type { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import type { FolderRename, Layout, WikiPreview } from '../../shared'
import { DiscoveryError, object } from './ado.ts'
import { digest, type Remote } from './imports.ts'
import type { Publisher } from './sync-config.ts'
import { transaction } from './storage.ts'
import { escape, type projectReports } from './reports.ts'

export function previews(db: DatabaseSync, project: string, connection: string, scan?: number): WikiPreview[] {
  const resources = db.prepare(`SELECT b.id,b.capability,v.name FROM resourceBindings b
    JOIN metadataVersions v ON v.bindingId=b.id AND v.version=b.currentVersion
    WHERE projectId=? AND connectionId=? AND b.active=1 ORDER BY v.name,b.id`).all(project, connection)
  const filter = `FROM imports WHERE bindingId=? AND current=1 AND kind=? AND (? IS NULL OR seen=?)`
  const records = db.prepare(`SELECT externalId,title,url,occurredAt ${filter} ORDER BY occurredAt DESC,externalId LIMIT 50`)
  const count = db.prepare(`SELECT count(*) AS n ${filter}`)
  const pages: WikiPreview[] = []
  function add(path: string, title: string, body: string, label = title, repositoryName?: string) {
    pages.push({ path, label, ...(repositoryName && { repositoryName }),
      markdown: `# ${title}\n\n> ${scan ? 'Incomplete scan · do not publish' : 'DynamicWiki managed snapshot · selected resources only'}\n\n${body}` })
  }
  const index: string[] = []
  const pipelines: string[] = []
  const pipelineNames: string[] = []
  for (const row of resources) {
    const name = escape(String(row.name))
    const params = (kind: string) => [row.id!, kind, scan ?? null, scan ?? null]
    const total = (kind: string) => Number(count.get(...params(kind))?.n)
    const links = (kind: string) => {
      const lines = records.all(...params(kind)).map(r =>
        `- [${escape(String(r.title))}](<${r.url}>)${r.occurredAt ? ` · ${r.occurredAt}` : ''}`)
      if (!lines.length) return 'No records in this snapshot.'
      if (total(kind) > lines.length) lines.push(`\nShowing ${lines.length} of ${total(kind)}.`)
      return lines.join('\n')
    }
    index.push(`- ${name} · ${row.capability}`)
    if (row.capability === 'sourceControl') {
      const key = digest(String(row.id)).slice(0, 12)
      add(`Repository ${key}`, `${name} · Summary`,
        `Default branch: ${total('file')} files, ${total('commit')} commits. Repository-wide: ${total('pullRequest')} PRs.`,
        `Repository · ${row.name} · Summary`, String(row.name))
      add(`Repository ${key}/Structure`, `${name} · Structure`, links('file'), `Repository · ${row.name} · Structure`)
      add(`Repository ${key}/Recent Changes`, `${name} · Recent Changes`,
        `## Commits\n\n${links('commit')}\n\n## Pull requests\n\n${links('pullRequest')}`, `Repository · ${row.name} · Recent Changes`)
    } else if (row.capability === 'pipelines') {
      pipelineNames.push(String(row.name))
      pipelines.push(`## ${name}\n\n${links('pipeline')}\n\nCompleted runs: ${total('run')}\n\n${links('run')}`)
    } else {
      const board = row.capability === 'workItems'
      add(`${board ? 'Board' : 'Wiki'} ${digest(String(row.id)).slice(0, 12)}`, name,
        links(board ? 'workItem' : 'page'), `${board ? 'Work items' : 'Wiki'} · ${row.name}`)
    }
  }
  if (pipelines.length) add('Pipeline Index', 'Pipeline Index', pipelines.join('\n\n'), `Pipelines · ${pipelineNames.join(', ')}`)
  add('Project Resources', 'Project Resources', index.join('\n'))
  return pages
}

declare const DW_OUTLINES: string[]

export function wikiLinks(db: DatabaseSync, project: string, connection: string, destination: string, scan?: number) {
  return db.prepare(`SELECT b.resourceId,v.name,i.title,i.url FROM resourceBindings b
    JOIN metadataVersions v ON v.bindingId=b.id AND v.version=b.currentVersion
    JOIN imports i ON i.bindingId=b.id AND i.kind='page' AND i.current=1
    WHERE b.projectId=? AND b.connectionId=? AND b.active=1 AND b.capability='documents'
      AND b.resourceId<>? COLLATE NOCASE AND (? IS NULL OR i.seen=?)
    ORDER BY v.name,i.title,i.url`).all(project, connection, destination, scan ?? null, scan ?? null)
    .map(r => ({ wikiId: String(r.resourceId), wiki: String(r.name), path: String(r.title), url: String(r.url) }))
}

export function topicMatcher(pages: WikiPreview[], full: boolean) {
  const normalize = (text: string) => text.toLowerCase().replace(/^\d+[. _-]+/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const topics = new Map<string, WikiPreview | null>()
  for (const page of pages) {
    if (!page.path || page.legacyFolder) continue
    const key = normalize(page.path.split('/').at(-1)!)
    if (key) topics.set(key, topics.has(key) ? null : page)
  }
  const aliases: [RegExp, string][] = [
    [/\b(pipelines?|ci cd|continuous integration)\b/, full ? 'pipeline overview' : 'pipeline index'],
    [/\b(setup|installation|onboarding|development environment)\b/, full ? 'environment setup' : 'development setup'],
    [/\b(build|test|testing|tests)\b/, full ? 'local build and run' : 'build and test'],
    [/\b(architecture|system design)\b/, full ? 'system architecture' : 'architecture'],
    [/\b(source code|repositories|repository)\b/, 'source code'],
    [/\b(boards?|work items?|project management)\b/, 'project management'],
    [/\b(releases?|release notes)\b/, full ? 'releases and delivery' : 'releases']
  ]
  return (path: string) => {
    const parts = path.split('/').reverse().map(normalize).filter(Boolean)
    let target = parts.map(part => topics.get(part)).find(Boolean)
    if (!target) {
      for (const part of parts) {
        const match = aliases.find(([pattern]) => pattern.test(part))
        if (match && (target = topics.get(match[1]))) break
      }
    }
    return target
  }
}

function groupLinks(pages: WikiPreview[], links: ReturnType<typeof wikiLinks>, full: boolean) {
  const match = topicMatcher(pages, full)
  const fallback = match(full ? 'Related Wiki Pages' : 'Related Resources')
  if (!fallback) throw new Error('Wiki template is missing its reference page.')
  const grouped = new Map<WikiPreview, string[]>()
  for (const link of links) {
    const page = match(link.path) ?? fallback
    const lines = grouped.get(page) ?? []
    lines.push(`- [${escape(link.wiki)} · ${escape(link.path)}](<${link.url}>)`)
    grouped.set(page, lines)
  }
  for (const [page, lines] of grouped) page.markdown += `\n\n## Related Wiki links\n\n${lines.join('\n')}`
}

export function outline(pages: WikiPreview[], layout: Layout, portal: string, partial = false,
                        reports?: ReturnType<typeof projectReports>, links: ReturnType<typeof wikiLinks> = []): WikiPreview[] {
  const full = layout === 'full'
  const source = typeof DW_OUTLINES === 'undefined'
    ? readFileSync(`docs/STATIC-WIKI-${full ? 'FULL' : 'MVP'}.md`, 'utf8')
    : DW_OUTLINES[full ? 1 : 0]!
  const tree = source.split('```text')[1]!.split('```')[0]!
  const result: WikiPreview[] = []
  const parents: string[] = []
  const resources = pages.find(p => p.path === 'Project Resources')!
  const repositories = pages.filter(p => /^Repository [^/]+$/.test(p.path))
  const files = pages.filter(p => p.path.endsWith('/Structure')).map(p => p.markdown).join('\n')
  const stack = [['.NET', /\.csproj|\.sln/i], ['Node.js', /package\.json/i], ['Docker', /Dockerfile/i],
    ['Python', /pyproject\.toml|requirements\.txt/i], ['Java', /pom\.xml|build\.gradle/i]] as const
  const indicators = stack.filter(([, pattern]) => pattern.test(files)).map(([name]) => name)
  const sections = tree.split(/\r?\n/).filter(line => /^[├└]── 📁/.test(line))
    .map(line => `- ${line.slice(7)}`).join('\n')
  function add(path: string, title: string, body: string, legacyFolder?: string) {
    result.push({ path, ...(legacyFolder && { legacyFolder }),
      markdown: `# ${title}${partial ? '\n\n> Incomplete scan · do not publish' : ''}${body ? `\n\n${body}` : ''}` })
  }
  add('', 'DynamicWiki', `${sections}\n\n[Open this project in DynamicWiki](<${portal}>)`)
  let repoDepth = 0
  for (const line of tree.split(/\r?\n/)) {
    const match = /^((?:[ │]   )*)[├└]── (.+)$/.exec(line)
    if (!match) continue
    const depth = match[1]!.length / 4
    if (depth < repoDepth) repoDepth = 0
    const title = match[2]!.replace(/^\p{Extended_Pictographic} /u, '').replace(/^[^\x00-\x7F]+ /, '')
    if (title === 'Open DynamicWiki Web App' || title === 'Search Project Knowledge') continue
    parents.length = depth
    if (title === '[Repository Name]' && repositories.length) {
      repoDepth = depth + 1
    }
    parents.push(title.replaceAll('/', '-').replace(/[[\]]/g, ''))
    const path = parents.join('/')
    if (repoDepth) {
      for (const repo of repositories) {
        const raw = repo.repositoryName
        if (!raw) throw new DiscoveryError('Repository name unavailable. Refresh the snapshot.', 409)
        const folder = raw.replace(/[\\/:*?"<>|#\x00-\x1f]/g, '-').trim().replace(/^\.+|[. ]+$/g, '')
        if (!folder || /^Repository [0-9a-f]{12}$/i.test(folder))
          throw new DiscoveryError(`Cannot safely use repository name "${raw}" as a Wiki folder.`, 409)
        const location = path.replace('/Repository Name', () => `/${folder}`)
        const legacyFolder = `${parents.slice(0, repoDepth - 1).join('/')}/${repo.path}`
        const name = escape(raw)
        const suffix = /^(Directory )?Structure$/.test(title) ? '/Structure' :
          /^(Recent Changes|Change Summary)$/.test(title) ? '/Recent Changes' : ''
        const evidence = pages.find(p => p.path === repo.path + suffix)
        if (evidence && (/^(Repository )?Summary$/.test(title) ||
            (suffix && depth === repoDepth))) result.push({ ...evidence, path: location, legacyFolder })
        else add(location, title === '[Repository Name]' ? name : `${name} · ${title}`, '', legacyFolder)
      }
      continue
    }
    let content = ''
    switch (title) {
      case 'Project Resources': content = reports?.resources ?? resources.markdown; break
      case 'Current Status': case 'Current Project Status': content = reports?.status ?? ''; break
      case 'Progress Summary': case 'Project Progress': content = reports?.progress ?? ''; break
      case 'Bottlenecks': case 'Workflow Bottlenecks': content = reports?.bottlenecks ?? ''; break
      case '04. Source Code': case '05. Source Code': content = reports?.source ?? ''; break
      case 'Pipeline Index': case 'Pipeline Overview':
        content = pages.find(p => p.path === 'Pipeline Index')?.markdown.split('\n\n').slice(2).join('\n\n') ?? ''
        break
      case 'Technology Stack':
        if (indicators.length) content = `File indicators in sampled repository paths: ${indicators.join(', ')}.`
    }
    add(path, title, content)
  }
  if (new Set(result.map(p => p.path.toLowerCase())).size !== result.length)
    throw new DiscoveryError('Repository names conflict with another Wiki path. Review the selected repositories.', 409)
  if (links.length) groupLinks(result, links, full)
  return result
}

function pageRoute(target: Publisher, path: string) {
  return `${target.projectId}/_apis/wiki/wikis/${target.wikiId}/pages?path=${encodeURIComponent(path)}`
}

export async function folderRenames(db: DatabaseSync, get: Remote, owner: string, target: Publisher,
                                    pages: WikiPreview[]) {
  const renames: FolderRename[] = []
  const seen = new Set<string>()
  for (const page of pages) {
    const from = page.legacyFolder
    if (!from || seen.has(from)) continue
    seen.add(from)
    const route = pageRoute(target, `${target.root}/${from}`)
    const previous = db.prepare('SELECT owner,digest FROM publications WHERE target=?').get(route)
    if (previous?.owner !== owner) continue
    const old = await inspectPage(db, get, owner, target, { ...page, path: from }, true)
    if (old.before === null) continue
    if (digest(old.before) !== previous.digest)
      throw new DiscoveryError(`The managed folder ${from} was edited. Review it before renaming.`, 409)
    const named = await inspectPage(db, get, owner, target, page, true)
    const mapped = db.prepare("SELECT 1 FROM publications WHERE target=? OR instr(target,? || '%2F')=1 LIMIT 1")
      .get(named.route, named.route)
    if (named.before !== null || mapped)
      throw new DiscoveryError(`Both ${from} and ${page.path} exist. Resolve the name conflict in ADO before publishing.`, 409)
    renames.push({ from, to: page.path })
  }
  return renames
}

export async function renameFolder(db: DatabaseSync, get: Remote, owner: string, target: Publisher,
                                   rename: FolderRename, active: () => boolean) {
  const path = `${target.root}/${rename.from}`
  const newPath = `${target.root}/${rename.to}`
  const from = pageRoute(target, path)
  const to = pageRoute(target, newPath)
  const { data } = await get(`${from}&includeContent=true`)
  const prior = db.prepare('SELECT digest FROM publications WHERE target=? AND owner=?').get(from, owner)
  if (!object(data) || data.path !== path || typeof data.content !== 'string' || !prior ||
      prior.digest !== digest(data.content) || typeof data.order !== 'number')
    throw new DiscoveryError(`Cannot verify managed folder ${path}. Compare again.`, 409)
  const named = await inspectPage(db, get, owner, target, { path: rename.to, markdown: '' }, true)
  if (!active() || named.before !== null)
    throw new DiscoveryError(`Destination changed for ${newPath}. Compare again.`, 409)
  await get(`${target.projectId}/_apis/wiki/wikis/${target.wikiId}/pagemoves`, undefined,
    { path, newPath, newOrder: data.order })
  const confirmed = await get(`${to}&includeContent=true`)
  if (!object(confirmed.data) || confirmed.data.path !== newPath || confirmed.data.content !== data.content)
    throw new DiscoveryError(`Could not confirm the move to ${newPath}. Check ADO before retrying.`, 409)
  transaction(db, () => {
    db.prepare(`UPDATE publications SET target=? || substr(target,length(?)+1)
      WHERE owner=? AND (target=? OR instr(target,? || '%2F')=1)`).run(to, from, owner, from, from)
    db.prepare('INSERT INTO wikiHistory VALUES(?,?,?,?,?)')
      .run(owner, Date.now(), `${target.projectId}/${target.wikiId}`, newPath, `renamed from ${path}`)
  })
}

export async function orderPages(get: Remote, target: Publisher, pages: WikiPreview[], active: () => boolean) {
  const api = `${target.projectId}/_apis/wiki/wikis/${target.wikiId}`
  const groups = new Map<string, string[]>()
  for (const page of pages) {
    if (!page.path) continue
    const path = `${target.root}/${page.path}`
    const parent = path.slice(0, path.lastIndexOf('/'))
    const siblings = groups.get(parent) ?? []
    siblings.push(path)
    groups.set(parent, siblings)
  }
  let moved = 0
  for (const [parent, siblings] of groups) {
    if (siblings.length < 2) continue
    siblings.sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }))
    const conflict = () => new DiscoveryError(`Pages published, but could not verify order under ${parent}. Compare again.`, 409)
    async function read() {
      const { data } = await get(`${api}/pages?path=${encodeURIComponent(parent)}&recursionLevel=oneLevel`)
      if (!object(data) || data.path !== parent || !Array.isArray(data.subPages)) throw conflict()
      const ordered = data.subPages.flatMap((row: unknown) => {
        if (!object(row) || typeof row.path !== 'string' || !siblings.includes(row.path)) return []
        if (typeof row.order !== 'number' || !Number.isSafeInteger(row.order)) throw conflict()
        return [{ path: row.path, order: row.order }]
      }).sort((a, b) => a.order - b.order)
      if (ordered.length !== siblings.length || new Set(ordered.map(r => r.path)).size !== siblings.length) throw conflict()
      return ordered
    }
    let ordered = await read()
    for (const [index, path] of siblings.entries()) {
      if (ordered[index]!.path === path) continue
      if (!active()) throw conflict()
      await get(`${api}/pagemoves`, undefined, { path, newPath: path, newOrder: ordered[index]!.order })
      moved++
      ordered = await read()
      if (ordered[index]!.path !== path) throw conflict()
    }
    if (ordered.some((r, i) => r.path !== siblings[i])) throw conflict()
  }
  return moved
}

export async function inspectPage(db: DatabaseSync, get: Remote, owner: string, target: Publisher,
                                  page: WikiPreview, interactive = false) {
  const path = page.path ? `${target.root}/${page.path}` : target.root
  const route = pageRoute(target, path)
  const previous = db.prepare('SELECT * FROM publications WHERE target=?').get(route)
  const hash = digest(page.markdown)
  const conflict = () => new DiscoveryError(`Review Wiki conflict: ${path}. Existing content was not overwritten.`, 409)
  if (!interactive && previous && previous.owner !== owner) throw conflict()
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
    if (!interactive && !owned && !(identical && previous?.pending === hash)) throw conflict()
  } catch (error) {
    if (!(error instanceof DiscoveryError) || error.status !== 404 || (!interactive && previous?.etag)) throw error
  }
  const revision = digest(JSON.stringify([version, before]))
  const manualEdit = before !== null && !identical && (previous?.owner !== owner || previous.digest !== digest(before))
  return { version, revision, before, identical, manualEdit, pending: previous?.pending === hash, hash, path, route }
}

export async function publishPage(db: DatabaseSync, get: Remote, owner: string, target: Publisher,
                                  page: WikiPreview, active: () => boolean, expected?: string) {
  const current = await inspectPage(db, get, owner, target, page, expected !== undefined)
  const { identical, pending, hash, path, route } = current
  let version = current.version
  if (expected !== undefined && current.revision !== expected)
    throw new DiscoveryError(`Page changed since review: ${path}. Compare again.`, 409)
  if (!active()) throw new DiscoveryError('Selection or lease changed before publication.', 409)
  if (!identical) {
    // Persist intent before network I/O so a lost response can be reconciled without adopting a human page.
    db.prepare(`INSERT INTO publications VALUES (?,?,'','',0,?)
      ON CONFLICT(target) DO UPDATE SET pending=excluded.pending`).run(route, owner, hash)
    const result = await get(route, undefined, { etag: version, content: page.markdown }).catch(error => {
      if (error instanceof DiscoveryError && error.status === 404)
        throw new DiscoveryError(`ADO could not write ${path}. Verify the destination Wiki, its parent path and write access.`, 404)
      throw error
    })
    if (!object(result.data) || result.data.path !== path || !result.etag)
      throw new DiscoveryError('Wiki write not confirmed. Reconcile before retrying.')
    version = result.etag
  }
  if (!identical || pending)
    db.prepare('UPDATE publications SET owner=?,digest=?,etag=?,published=?,pending=NULL WHERE target=?')
      .run(owner, hash, version, Date.now(), route)
  const result = identical ? 'unchanged' : 'published'
  db.prepare('INSERT INTO wikiHistory VALUES(?,?,?,?,?)')
    .run(owner, Date.now(), `${target.projectId}/${target.wikiId}`, path, result)
  return result
}
