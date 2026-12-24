import { useEffect, useState } from 'react'
import type { AdoAuth, AdoSession, Comparison, Layout, RecordPage, Resource, ResourceGroup,
  PublishProgress, SearchPage, SelectionItem, SyncStatus, SyncStep, WikiPlan } from '../../shared'

interface Props {
  sync: SyncStatus
  auth: AdoAuth
  workspace<T>(action: string, input?: object): Promise<T>
  refresh(): void
}
const defaultRoot = '/DynamicWiki-MCT-Live'
const operations: Record<string, string> = {
  commit: 'Commits', file: 'File tree', pullRequest: 'Pull requests', workItem: 'Project work items',
  pipeline: 'Pipeline definition', run: 'Build runs', page: 'Wiki references'
}

function useOperation() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return { busy, run, status: error ? <p role="alert">{error}</p> : busy ? <p role="status">Working…</p> : null }
}

export function SyncProgress({ sync }: { sync: SyncStatus }) {
  const resources = new Set(sync.steps.map(s => s.binding))
  const incomplete = new Set(sync.steps.filter(s => s.state !== 'completed').map(s => s.binding))
  const failed = new Set(sync.steps.filter(s => ['failed', 'interrupted'].includes(s.state)).map(s => s.binding))
  const completed = sync.steps.filter(s => s.state === 'completed').length
  const current = sync.steps.find(s => s.state === 'running')
  const step = current ?? sync.steps.find(s => s.state === 'pending')
  const running = ['running', 'queued', 'retry'].includes(sync.state)
  if (!resources.size) return null
  return <div role="status" className="sync-progress">
    <strong>{resources.size - incomplete.size} of {resources.size} {resources.size === 1 ? 'resource' : 'resources'} complete</strong>
    {' · '}{completed} of {sync.steps.length} operations complete
    {failed.size > 0 && <span className="warning"> · {failed.size} {failed.size === 1 ? 'resource needs' : 'resources need'} attention</span>}
    <progress aria-label="Sync operations" value={completed} max={sync.steps.length}/>
    {running && <p>{sync.state === 'retry' ? 'Waiting to retry' : current ? 'Reading' : step ? 'Up next' : 'Finalizing sync'}
      {step && `: ${step.name} · ${operations[step.kind]}`}
      {' · '}Status updates automatically.</p>}
  </div>
}

function RecordSearch({ sync, workspace }: Pick<Props, 'sync' | 'workspace'>) {
  const { busy, run, status } = useOperation()
  const [binding, setBinding] = useState('')
  const [result, setResult] = useState<{ page: SearchPage; offset: number; filters: object }>()
  const resources = new Map(sync.steps.map(step => [step.binding, step.name]))
  const kinds = new Set(sync.steps.filter(step => !binding || step.binding === binding).map(step => step.kind))
  function search(filters: object, offset: number) {
    setResult(undefined)
    void run(async () => {
      const page = await workspace<SearchPage>('search', { ...filters, offset })
      setResult({ page, offset, filters })
    })
  }
  return <article className="selection">
    <h3>Search synced records</h3>
    <p>Search current IDs, titles and paths in this selection. File and Wiki bodies are not indexed.</p>
    <form onChange={() => setResult(undefined)} onSubmit={event => {
      event.preventDefault()
      const filters = new FormData(event.currentTarget)
      search({ ...Object.fromEntries(filters), exact: filters.has('exact') }, 0)
    }}>
      <fieldset disabled={busy}>
        <label>Search term<input name="query" type="search" required maxLength={160} placeholder="ID, title or path"/></label>
        <label><input type="checkbox" name="exact"/> Exact ID only</label>
        <label>Resource<select name="binding" value={binding} onChange={event => setBinding(event.target.value)}>
          <option value="">All resources</option>
          {[...resources].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label>Record type<select name="kind" key={binding}>
          <option value="">All types</option>
          {[...kinds].map(kind => <option key={kind} value={kind}>{operations[kind]}</option>)}
        </select></label>
        <label>From (UTC)<input type="date" name="from"/></label>
        <label>Through (UTC)<input type="date" name="to"/></label>
        <button>Search</button>
      </fieldset>
    </form>
    {status}
    {result && <>
      {!result.page.records.length && <p role="status">No matching records in this selection.</p>}
      <ol start={result.offset + 1}>{result.page.records.map((record, index) => <li key={index}>
        <a href={record.url} target="_blank" rel="noreferrer">{record.title}</a>
        {' · '}{record.source} · {operations[record.kind]} · {record.id}
        {record.date && ` · ${new Date(record.date).toLocaleString()}`}
        <details><summary>Imported version</summary><code>{record.version}</code></details>
      </li>)}</ol>
      {!!(result.offset || result.page.more) && <div className="actions">
        <button disabled={!result.offset} onClick={() => search(result.filters, result.offset - 50)}>Previous</button>
        <button disabled={!result.page.more} onClick={() => search(result.filters, result.offset + 50)}>Next</button>
      </div>}
    </>}
  </article>
}

export function SyncDetails({ sync, auth, workspace, refresh, retry, wiki }: Props & { retry(): void; wiki(): void }) {
  const { busy, run, status } = useOperation()
  const [browser, setBrowser] = useState<{ step: SyncStep; offset: number; page: RecordPage }>()
  const [publish, setPublish] = useState(false)
  function browse(step: SyncStep, offset = 0) {
    setBrowser(undefined)
    void run(async () => {
      const page = await workspace<RecordPage>('records', { binding: step.binding, kind: step.kind, offset })
      setBrowser({ step, offset, page })
    })
  }
  const failed = sync.steps.filter(step => step.state === 'failed' || step.state === 'interrupted')
  return <>
    <h2>Imported data</h2>
    {sync.state === 'completed' && <RecordSearch key={`${sync.id}:${sync.lastSuccess}`} sync={sync} workspace={workspace}/>}
    {sync.state !== 'completed' && <p className="warning">Publishing requires a complete scan. This is not a Wiki permission check.
      Counts include only current records seen in this scan.</p>}
    {failed.length > 0 && <article className="selection">
      <h3>Error details</h3>
      {failed.map(step => <p key={step.binding + step.kind}>{step.name} · {operations[step.kind]} · {step.error ?? sync.error}</p>)}
      <p>Check access and resource availability. Independent operations continue after missing resources or incomplete pages.</p>
      {failed.some(step => step.state === 'failed') && ['failed', 'partial'].includes(sync.state) &&
        <button disabled={busy} onClick={retry}>Retry Failed Resources & Continue</button>}
    </article>}
    <div className="scroll"><table><thead><tr><th>Resource</th><th>Operation</th><th>Status</th><th>Records</th></tr></thead>
      <tbody>{sync.steps.map(step => <tr key={step.binding + step.kind}>
        <td>{step.name}</td><td>{operations[step.kind]}</td><td>{step.state}</td>
        <td><button disabled={busy || !step.count || !sync.pages.length} onClick={() => browse(step)}>{step.count} · View</button></td>
      </tr>)}</tbody></table></div>
    {status}
    {browser && <article className="selection">
      <h3>{browser.step.name} · {operations[browser.step.kind]}</h3>
      <ol start={browser.offset + 1}>{browser.page.records.map(record => <li key={record.id}>
        <a href={record.url} target="_blank" rel="noreferrer">{record.title}</a>
        {record.date && ` · ${new Date(record.date).toLocaleString()}`}
      </li>)}</ol>
      <div className="actions">
        <button disabled={!browser.offset} onClick={() => browse(browser.step, browser.offset - 50)}>Previous</button>
        <button disabled={!browser.page.more} onClick={() => browse(browser.step, browser.offset + 50)}>Next</button>
      </div>
    </article>}
    <button disabled={!sync.pages.length} onClick={wiki}>Preview Generated Wiki</button>
    <details><summary>Synchronization history · current selection</summary>
      {!sync.history.length && <p>No finished runs recorded since upgrade.</p>}
      {sync.history.map((entry, i) => <p key={i}>{new Date(entry.time).toLocaleString()} · {entry.state} · {entry.processed} records {entry.error}</p>)}
    </details>
    {auth !== 'demo' && <details><summary>Scheduled synchronization and publishing</summary>
      <p>{sync.scheduled ? `Scheduled every ${sync.scheduleMinutes} minutes.` : 'Manual only.'}</p>
      {sync.locked ? <p>Managed by startup configuration or another selection.</p> :
        <form onSubmit={e => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          const settings = { readerId: data.get('reader'), minutes: Number(data.get('minutes')), uniformReadAccess: true,
            publisher: publish ? { accountId: data.get('writer'), projectId: data.get('project'), wikiId: data.get('wiki'),
              root: data.get('root'), automatic: data.has('automatic'), audienceApproved: true, layout: data.get('layout') } : undefined }
          if (window.confirm(`Start scheduled reads now? ${settings.publisher?.automatic ? 'Each successful scan will publish to ' + settings.publisher.root : ''}`))
            void run(async () => { await workspace('schedule', { enabled: true, settings }); refresh() })
        }}>
          <p>Use separate service identities. Supply DYNAMICWIKI_SYNC_PAT and optionally DYNAMICWIKI_PUBLISH_PAT at startup. Enter IDs only, never tokens.</p>
          <label>Reader account ID<input required name="reader"/></label>
          <label>Interval<select name="minutes" defaultValue={sync.scheduleMinutes ?? 15}>
            {[15, 30, 60, 360, 1440].map(n => <option key={n} value={n}>{n} minutes</option>)}
          </select></label>
          <label><input type="checkbox" required/> The reader and I can access the same resources and history.</label>
          <label><input type="checkbox" checked={publish} onChange={e => setPublish(e.target.checked)}/> Configure background publisher</label>
          {publish && <>
            <label>Writer account ID<input name="writer" required/></label>
            <label>Destination project ID<input name="project" required/></label>
            <label>Destination Wiki ID<input name="wiki" required/></label>
            <label>Dedicated root<input name="root" defaultValue={defaultRoot} required/></label>
            <label>Template<select name="layout"><option value="standard">9 sections</option><option value="full">19 sections</option></select></label>
            <label><input type="checkbox" required/> All Wiki readers may see all selected sources.</label>
            <label><input type="checkbox" name="automatic"/> Automatically publish all generated pages after each successful scan</label>
          </>}
          <div className="actions">
            {sync.scheduled && <button type="button" disabled={busy} onClick={() => run(async () => {
              await workspace('schedule', { enabled: false }); refresh()
            })}>Disable Schedule</button>}
            <button className="primary" disabled={busy}>Save Schedule</button>
          </div>
        </form>}
    </details>}
  </>
}

export function Wiki({ auth, session, sync, workspace, discover, refresh, visible, sources, sourceProject }: Props & {
  sourceProject: string
  visible: boolean; sources: SelectionItem[]
  session: AdoSession; discover(projectId: string): Promise<ResourceGroup[]>
}) {
  const { busy, run, status } = useOperation()
  const [layout, setLayout] = useState<Layout>('standard')
  const [generated, setGenerated] = useState<{ key: string; plan: WikiPlan }>()
  const [previewError, setPreviewError] = useState('')
  const [generation, setGeneration] = useState(0)
  const [paths, setPaths] = useState<string[]>([])
  const [projectId, setProject] = useState(session.projects.find(p => p.name.toLowerCase() === 'devops')?.id ?? '')
  const [wikis, setWikis] = useState<Resource[]>([])
  const [wikiId, setWiki] = useState('')
  const [finding, setFinding] = useState(false)
  const [wikiError, setWikiError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [root, setRoot] = useState(defaultRoot)
  const [copyOverview, setCopyOverview] = useState(false)
  const [review, setReview] = useState<Comparison>()
  const [approved, setApproved] = useState(false)
  const [renamesApproved, setRenamesApproved] = useState(false)
  const [runId, setRunId] = useState('')
  const [progress, setProgress] = useState<PublishProgress>()
  const [progressError, setProgressError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!runId) return
    let active = true
    let timer: number
    async function poll() {
      try {
        const result = await workspace<{ progress: PublishProgress | null }>('progress', { runId })
        if (!active) return
        if (result.progress) setProgress(result.progress)
        setProgressError('')
      } catch (e) {
        if (active) setProgressError(`Progress temporarily unavailable: ${e instanceof Error ? e.message : String(e)}`)
      }
      if (active) timer = window.setTimeout(poll, 600)
    }
    void poll()
    return () => { active = false; window.clearTimeout(timer) }
  }, [runId])
  function reset() {
    setReview(undefined)
    setApproved(false)
    setRenamesApproved(false)
    setNotice('')
  }
  useEffect(() => {
    if (!visible || auth !== 'entra' || !projectId || wikis.length) return
    let current = true
    setFinding(true)
    setWikiError('')
    discover(projectId).then(groups => {
      if (!current) return
      const group = groups.find(g => g.capability === 'documents')
      if (!group?.ok) throw new Error(group?.message ?? 'Cannot list Wikis.')
      const available = group.items
      if (!available.length) throw new Error('No visible Wikis. Create a Wiki in Azure DevOps or choose another project.')
      setWikis(available)
      if (available.length === 1) setWiki(available[0]!.id)
    }).catch(e => { if (current) setWikiError(e.message) })
      .finally(() => { if (current) setFinding(false) })
    return () => { current = false }
  }, [visible, auth, projectId, attempt])
  const rootPath = `/${root.trim().replace(/^\//, '')}`
  const validRoot = /^\/[a-z0-9][a-z0-9 _-]{0,70}$/i.test(rootPath)
  const sameWiki = sources.some(s => s.capability === 'documents' && s.resourceId.toLowerCase() === wikiId.toLowerCase())
  const staging = sourceProject.toLowerCase() === 'mct' && auth === 'entra'
  const canCopy = staging && session.projects.some(p => p.id === projectId && p.name.toLowerCase() === 'devops') &&
    !!wikiId && !sameWiki && sync.state === 'completed' && rootPath === defaultRoot && sources.some(s => s.capability === 'documents')
  const sourceOptions = { layout, destinationId: projectId, wikiId, root: rootPath, copyOverview }
  const previewKey = JSON.stringify([sync.id, sync.lastSuccess, layout, sameWiki || copyOverview ? sourceOptions : null, generation])
  const plan = generated?.key === previewKey ? generated.plan : undefined
  const waiting = auth === 'entra' && !!projectId && !wikis.length && !wikiError
  const canGenerate = !!sync.pages.length && !waiting && (!sameWiki || validRoot) && (!copyOverview || canCopy)
  useEffect(() => {
    if (!visible || plan || !canGenerate) return
    let current = true
    setPreviewError('')
    const timer = window.setTimeout(async () => {
      try {
        const result = await workspace<WikiPlan>('generate', sourceOptions)
        if (!current) return
        setGenerated({ key: previewKey, plan: result })
        setPaths(result.pages.map(page => page.path).filter(path => !generated || paths.includes(path)))
      } catch (e) {
        if (current) setPreviewError(e instanceof Error ? e.message : String(e))
      }
    }, sameWiki ? 400 : 0)
    return () => { current = false; window.clearTimeout(timer) }
  }, [visible, previewKey, canGenerate, plan])
  const target = { ...sourceOptions, paths, snapshot: plan?.snapshot }
  const conflicts = review?.changes.filter(c => c.action === 'Review') ?? []
  const destination = `${session.organization} / ${session.projects.find(p => p.id === projectId)?.name} / ${wikis.find(w => w.id === wikiId)?.name} ${rootPath}`
  return <div className="sync">
    <p>Source sync: {sync.state} · {sync.lastSuccess ? new Date(sync.lastSuccess).toLocaleString() : 'No complete snapshot'}</p>
    <button disabled={busy} onClick={refresh}>Refresh Status</button>
    {sync.state !== 'completed' && <p className="warning">Incomplete sources cannot be published. Complete synchronization first.</p>}
    <fieldset disabled={busy}>
      <legend>Generate & preview</legend>
      {staging && <>
        <label><input type="checkbox" checked={copyOverview} disabled={!canCopy && !copyOverview} onChange={e => {
          reset(); setGenerated(undefined); setCopyOverview(e.target.checked)
        }}/> Copy MCT Overview and its descendants into Devops</label>
        <p>MCT is read-only. This option reads Markdown for review, maps it to topics and keeps unmatched pages under Imported. Attachments stay in MCT.</p>
        {!canCopy && <p>Sync MCT.wiki and choose the Devops project Wiki and {defaultRoot} below.</p>}
      </>}
      <label>Template<select value={layout} onChange={e => {
        reset(); setGenerated(undefined); setLayout(e.target.value === 'full' ? 'full' : 'standard')
      }}><option value="standard">Standard · 9 sections</option><option value="full">Comprehensive · 19 sections</option></select></label>
      <button disabled={!canGenerate || (!plan && !previewError)} onClick={() => {
        reset(); setGeneration(n => n + 1)
      }}>Regenerate preview</button>
      {!plan && canGenerate && (previewError ? <p role="alert">{previewError}</p> : <p role="status">{copyOverview ? 'Reading MCT Overview pages for preview…' : 'Generating local preview…'}</p>)}
      {plan && <>
        <h3>Generated pages · {paths.length} of {plan.pages.length} selected</h3>
        {copyOverview && <p>{plan.importedCount} MCT Overview pages included. Review each source → destination mapping below.</p>}
        <p><strong>This preview is generated automatically. It does not write to Azure DevOps.</strong>
          {auth === 'entra' && ' Review publishing settings, compare changes, confirm the audience, then select Publish Now.'}</p>
        <p>Expand a page for Markdown. Selecting a page includes its parents. Topics without evidence have only a heading.</p>
        <p className="warning">Project Resources and Source Code include inventory beyond the selection, including names of unselected and previously visible resources. Only selected resources contribute detailed activity.</p>
        <div className="actions">
          <button onClick={() => { reset(); setPaths(plan.pages.map(p => p.path)) }}>Select All</button>
          <button onClick={() => { reset(); setPaths([]) }}>Unselect All</button>
        </div>
        <div className="scroll">{plan.pages.map(({ path, markdown, importedFrom }) => <div className="page-row" key={path}>
          <input type="checkbox" aria-label={`Include ${path || rootPath}`} checked={paths.includes(path)} onChange={e => {
            reset()
            const include = e.target.checked
            setPaths(plan.pages.map(p => p.path).filter(item => include
              ? paths.includes(item) || !item || item === path || path.startsWith(`${item}/`)
              : paths.includes(item) && !!path && item !== path && !item.startsWith(`${path}/`)))
          }}/>
          <details><summary>{importedFrom && `${importedFrom} → `}{path || rootPath}</summary><pre>{markdown}</pre></details>
        </div>)}</div>
      </>}
    </fieldset>
    {auth !== 'entra' ? <p>Connect with Microsoft Entra ID to publish interactively.</p> :
      <fieldset disabled={busy}>
        <legend>Publishing settings · {session.account.name}</legend>
        <label>Destination project<select value={projectId} onChange={e => {
          reset(); setProject(e.target.value); setWikis([]); setWiki(''); setWikiError(''); setFinding(false)
        }}><option value="">Choose a project</option>{session.projects.map(p => <option key={p.id} value={p.id}
          disabled={p.name.toLowerCase() === 'mct'}>{p.name}{p.name.toLowerCase() === 'mct' ? ' (read-only)' : ''}</option>)}</select></label>
        {finding && <p role="status">Finding destination Wikis…</p>}
        {wikiError && <p role="alert">{wikiError} <button onClick={() => setAttempt(n => n + 1)}>Retry</button></p>}
        {wikis.length === 1 && <p>Publishing to <strong>{wikis[0]!.name}</strong></p>}
        {wikis.length > 1 && <label>Destination Wiki<select value={wikiId} onChange={e => { reset(); setWiki(e.target.value) }}>
          <option value="">Choose a Wiki</option>{wikis.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select></label>}
        <label>Dedicated root page<input value={root} onChange={e => { reset(); setRoot(e.target.value) }}/></label>
        {sameWiki && <p className="warning">This Wiki is also a source. No pages from this entire Wiki are used as references, including pages outside {rootPath}.</p>}
        {!copyOverview && plan && wikiId && <p>{plan.linkCount} source Wiki links in this preview.
          {plan.linkCount === 0 && ' To include links, select and sync a different source Wiki or choose a different destination.'}</p>}
        {copyOverview ? <p>Only unchanged managed copies are updated. Destination edits are flagged for review. Other pages are kept.</p> : <>
          <p>Other selected Wikis contribute links by topic or folder. Unmatched links go to References. Page text is not copied.</p>
          <p>Publish Now creates missing pages, including a deleted root, inside the existing Wiki. It replaces selected matching paths, including manual edits. Other pages are kept.</p>
        </>}
        {!validRoot && <p role="alert">Enter one page name, 1–71 characters. Start with a letter or digit and use only English letters, digits, spaces, hyphens or underscores.</p>}
        {plan && !paths.length && <p>Select at least one page.</p>}
        <button disabled={sync.state !== 'completed' || !plan || !wikiId || !validRoot || !paths.length} onClick={() => run(async () => {
          reset(); setReview(await workspace<Comparison>('compare', target))
        })}>Compare Changes</button>
        {review && <>
          <strong>{destination}</strong>
          {conflicts.length > 0 && <p role="alert">{conflicts.length} destination edits protected. Resolve or deselect these pages and compare again: {conflicts.map(c => c.path || rootPath).join(', ')}</p>}
          {review.renames.length > 0 && <>
            <h3>Rename managed repository folders</h3>
            <ul>{review.renames.map(move => <li key={move.from}>{move.from} → {move.to}</li>)}</ul>
            <label><input type="checkbox" checked={renamesApproved} onChange={e => setRenamesApproved(e.target.checked)}/>
              Rename these folders and move all their children, including pages not selected for updates.</label>
          </>}
          <p>{review.changes.filter(c => c.action === 'Create').length} to create · {' '}
            {review.changes.filter(c => c.action === 'Replace').length} to replace · {' '}
            {review.changes.filter(c => c.action === 'Unchanged').length} unchanged</p>
          <div className="scroll">{review.changes.map(change => <details key={change.path}>
            <summary>{change.action} · {change.path || rootPath}</summary>
            <h4>Current</h4><pre>{change.before ?? 'New page'}</pre>
            <h4>Proposed</h4><pre>{plan?.pages.find(p => p.path === change.path)?.markdown}</pre>
          </details>)}</div>
          <p>Selected sibling pages will be ordered A–Z, including unchanged pages. ADO checks your write permissions. Pages are written individually; a failure may leave earlier pages published.</p>
          <label><input type="checkbox" checked={approved} onChange={e => setApproved(e.target.checked)}/> All destination readers may see this content.</label>
          <button className="primary" disabled={!approved || !!conflicts.length || (!!review.renames.length && !renamesApproved)} onClick={() => {
            const replacements = review.changes.filter(c => c.action === 'Replace').length
            if (!window.confirm(`Publish ${paths.length} pages to ${destination} as ${session.account.name}?` +
                (replacements ? `\nReplace ${replacements} matching pages${copyOverview ? ' with no destination edits' : ', including any manual edits shown in the comparison'}.` : '') +
                (review.renames.length ? `\nRename ${review.renames.length} folders with their children.` : ''))) return
            void run(async () => {
              const id = crypto.randomUUID()
              reset()
              setProgressError('')
              setProgress({ phase: 'Checking pages', completed: 0, total: paths.length })
              setRunId(id)
              try {
                const result = await workspace<{ published: number; unchanged: number; renamed: number }>('write',
                  { ...target, token: review.token, audienceApproved: approved, renamesApproved, runId: id })
                setNotice(`Publish completed! ${result.published + result.unchanged}/${paths.length} pages verified. ` +
                  `${result.published} written, ${result.unchanged} already up to date.` +
                  (result.renamed ? ` ${result.renamed} repository folders renamed.` : ''))
              } finally {
                setRunId('')
              }
              setGenerated({ key: previewKey, plan: await workspace<WikiPlan>('generate', sourceOptions) })
            })
          }}>Publish Now</button>
        </>}
      </fieldset>}
    {runId && progress ? <div className="sync-progress" role="status">
      <strong>{progress.phase} · {progress.completed}/{progress.total}</strong>
      <progress aria-label={progress.phase} value={progress.completed} max={progress.total}/>
      {progressError && <p className="warning">{progressError}</p>}
    </div> : status}
    {notice && <p role="status">{notice}</p>}
    {plan && <details><summary>Publication history · last 100 page results</summary>
      {!plan.history.length && <p>No publications recorded.</p>}
      {plan.history.map((h, i) => <p key={i}>{new Date(h.time).toLocaleString()} · {h.result} · {h.destination}{h.path}</p>)}
    </details>}
  </div>
}
