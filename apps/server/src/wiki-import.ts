import type { Layout, WikiPreview } from '../../shared'
import { DiscoveryError, object, wikiIdentity } from './ado.ts'
import type { Remote } from './imports.ts'
import { topicMatcher, type wikiLinks } from './living-wiki.ts'

const overview = '/MCT Overview'

function sourceLinks(markdown: string, base: string, repository: string, wiki: string, page: string,
                     destinations: Map<string, { path: string }>) {
  function resolve(value: string) {
    if (/^(?:[a-z][\w+.-]*:|\/\/|#|\?)/i.test(value)) return value
    const [raw, fragment] = value.split('#', 2)
    const path = new URL(raw!, `https://wiki.invalid${page.split('/').map(encodeURIComponent).join('/')}/`).pathname
    let decoded: string
    try {
      decoded = decodeURIComponent(path)
    } catch (error) {
      if (!(error instanceof URIError)) throw error
      throw new DiscoveryError(`Invalid link in ${page}. Review the source page.`, 422)
    }
    const attachment = decoded.match(/\/\.attachments\/(.+)$/i)
    const migrated = destinations.get(decoded)
    if (migrated) return encodeURI(`/DynamicWiki-MCT-Live/${migrated.path}`) + (fragment ? `#${fragment}` : '')
    const url = attachment
      ? `${base}/_apis/git/repositories/${repository}/items?path=${encodeURIComponent('/.attachments/' + attachment[1])}&api-version=7.1&$format=octetStream`
      : `${base}/_wiki/wikis/${wiki}?pagePath=${encodeURIComponent(decoded)}`
    return fragment ? `${url}#${fragment}` : url
  }
  let fence = ''
  return markdown.split('\n').map(line => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = ''
      return line
    }
    if (fence || /^(?: {4}|\t)/.test(line)) return line
    return line.replace(/(`+).*?\1|(\]\(\s*|^ {0,3}\[[^\]]+\]:\s*)(?:<([^>]+)>|((?:[^\s()]|\([^()]*\))+))|(\b(?:src|href)=["'])([^"']+)/gi,
      (original, _code, prefix, enclosed, plain, html, attr) => {
        if (html) return html + resolve(attr)
        if (!prefix) return original
        const link = resolve(enclosed ?? plain)
        return prefix + (enclosed ? `<${link}>` : link)
      })
  }).join('\n')
}

export async function importOverview(read: Remote, organization: string, sourceProject: string,
                                     sourceWiki: string, destinationProject: string, destinationWiki: string,
                                     links: ReturnType<typeof wikiLinks>, pages: WikiPreview[], layout: Layout) {
  const source = await wikiIdentity(read, sourceProject, sourceWiki)
  const target = await wikiIdentity(read, destinationProject, destinationWiki)
  if (source.project !== 'mct' || source.name !== 'mct.wiki' || typeof source.repositoryId !== 'string' ||
      !/^[a-z0-9-]+$/i.test(source.repositoryId) || target.project !== 'devops' || target.type !== 'projectWiki' ||
      sourceWiki.toLowerCase() === destinationWiki.toLowerCase())
    throw new DiscoveryError('Copy MCT Overview only from MCT.wiki to the Devops project Wiki.', 403)
  const selected = links.filter(l => l.wikiId === sourceWiki && (l.path === overview || l.path.startsWith(`${overview}/`)))
    .sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path))
  if (selected[0]?.path !== overview)
    throw new DiscoveryError('MCT Overview is missing from the saved Wiki snapshot. Sync MCT.wiki first.', 409)
  const match = topicMatcher(pages, layout === 'full')
  const occupied = new Set(pages.map(p => p.path.toLowerCase()))
  const destinations = new Map<string, { topic: string; path: string }>()
  const base = `https://dev.azure.com/${organization}/${sourceProject}`
  pages.push({ path: 'Imported', markdown: '# Imported' })
  for (const { path } of selected) {
    const split = path.lastIndexOf('/')
    const name = path.slice(split + 1)
    const parent = destinations.get(path.slice(0, split))
    if ((path !== overview && !parent) || !name.trim() || name === '.' || name === '..' || /[\\\x00-\x1f]/.test(name))
      throw new DiscoveryError(`Incomplete or invalid MCT Overview path: ${path}. Sync again.`, 409)
    const topic = match(name)?.path ?? parent?.topic ?? 'Imported'
    const safeName = name.replace(/[:*?"<>|#]/g, '-').trim().replace(/^\.+|[. ]+$/g, '')
    if (!safeName) throw new DiscoveryError(`Invalid destination name for ${path}.`, 409)
    const destination = `${parent?.topic === topic ? parent.path : topic}/${safeName}`
    if (occupied.has(destination.toLowerCase()))
      throw new DiscoveryError(`Two pages map to ${destination}. Resolve the name conflict before publishing.`, 409)
    occupied.add(destination.toLowerCase())
    destinations.set(path, { topic, path: destination })
  }
  for (const [path, destination] of destinations) {
    const { data } = await read(`${sourceProject}/_apis/wiki/wikis/${sourceWiki}/pages?path=${encodeURIComponent(path)}&includeContent=true`)
    if (!object(data) || data.path !== path || typeof data.content !== 'string')
      throw new DiscoveryError(`Cannot verify the Markdown for ${path}. Refresh the source selection.`, 409)
    pages.push({ path: destination.path, importedFrom: path,
      markdown: sourceLinks(data.content, base, source.repositoryId, sourceWiki, path, destinations) })
  }
  return selected.length
}
