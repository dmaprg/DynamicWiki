import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, Columns3, GitBranch, PlayCircle, PlugZap } from 'lucide-react'
import type { AdoAuth, AdoSession, ConnectionHint, Project, Selection, SelectionItem } from '../../shared'
import { SyncDetails, SyncProgress, Wiki } from './workspace'

const groups = {
  sourceControl: { title: 'Repositories', icon: GitBranch },
  workItems: { title: 'Work item types', icon: Columns3 },
  pipelines: { title: 'Pipelines', icon: PlayCircle },
  documents: { title: 'Wikis', icon: BookOpen }
}
const methods = [
  { id: 'demo', name: 'Offline sample', help: 'Local example only. Saved sample bindings stay separate from Azure.' },
  { id: 'entra', name: 'Microsoft Entra ID', help: 'Uses Azure CLI on this computer. Run az login --allow-no-subscriptions first.' },
  { id: 'pat', name: 'Personal access token', help: 'Uses DYNAMICWIKI_ADO_PAT from the startup environment. Do not paste your token here.' }
] as const

interface Props {
  bottleneckDays: number
  lastConnection: ConnectionHint | undefined
  restore: boolean
  active: boolean
  projects: Project[]
  request<T>(route: string, payload: object): Promise<T>
  onConnection(value?: { auth: AdoAuth; session: AdoSession }): void
  page: 'connections' | 'sync' | 'wiki'
  navigate(page: 'connections' | 'sync' | 'wiki'): void
}

function contains(items: SelectionItem[], item: SelectionItem) {
  return items.some(other => other.capability === item.capability && other.resourceId === item.resourceId)
}

function preference(auth: AdoAuth, session: AdoSession) {
  return `dw:${auth}:${session.instanceId}:${session.account.id}`
}

function connectionHint(stored: string): ConnectionHint {
  const value: unknown = JSON.parse(stored)
  if (!value || typeof value !== 'object' || !('auth' in value) ||
      (value.auth !== 'demo' && value.auth !== 'entra' && value.auth !== 'pat') ||
      !('organization' in value) || typeof value.organization !== 'string' ||
      !('instanceId' in value) || typeof value.instanceId !== 'string' ||
      !('accountId' in value) || typeof value.accountId !== 'string' ||
      !('projectId' in value) || typeof value.projectId !== 'string' ||
      !('localProjectId' in value) || typeof value.localProjectId !== 'string')
    throw new Error('Invalid connection preferences.')
  return { auth: value.auth, organization: value.organization, instanceId: value.instanceId,
    accountId: value.accountId, projectId: value.projectId, localProjectId: value.localProjectId }
}

export function Connections({ active, request, projects, onConnection, page, navigate, lastConnection, restore, bottleneckDays }: Props) {
  const [auth, setAuth] = useState<AdoAuth>('demo')
  const [organization, setOrganization] = useState('https://dev.azure.com/bardydx')
  const [session, setSession] = useState<AdoSession>()
  const [selected, setSelected] = useState('')
  const [localProjectId, setLocalProjectId] = useState(projects[0]?.id ?? '')
  const [result, setResult] = useState<Selection>()
  const [checked, setChecked] = useState<SelectionItem[]>([])
  const scroll = useRef<{ list: HTMLUListElement; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!scroll.current) return
    scroll.current.list.scrollTop = scroll.current.top
    scroll.current = null
  }, [checked])
  const [saved, setSaved] = useState(false)
  const [showAllTypes, setShowAllTypes] = useState(false)
  const [deleteHistory, setDeleteHistory] = useState(false)
  const progress = result?.progress
  const sync = result?.sync
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [starting, setStarting] = useState('')
  const added = checked.filter(item => !contains(result?.selected ?? [], item))
  const removed = result?.selected.filter(item => !contains(checked, item)) ?? []
  const dirty = !!(added.length || removed.length)
  const running = !!sync && ['running', 'queued', 'retry'].includes(sync.state)
  const preparing = !!progress && !['completed', 'failed'].includes(progress.state)
  useEffect(() => {
    if (!restore) return
    let current = true
    async function resume() {
      const stored = localStorage.getItem('dw:lastConnection')
      const prior = stored && connectionHint(stored)
      const hint = prior && projects.some(p => p.id === prior.localProjectId) ? prior : lastConnection
      if (!hint) return
      setBusy(true)
      setAuth(hint.auth)
      if (hint.auth !== 'demo') setOrganization(hint.organization)
      const verified = await request<AdoSession>('ado/test', { auth: hint.auth, organization: hint.organization })
      if (!current) return
      if (verified.instanceId !== hint.instanceId || verified.account.id !== hint.accountId ||
          !verified.projects.some(p => p.id === hint.projectId))
        throw new Error('The account, organization or project access changed.')
      const selection = await request<Selection>('ado/selection', hint)
      if (!current) return
      setSession(verified)
      setSelected(hint.projectId)
      setLocalProjectId(hint.localProjectId)
      setResult(selection)
      setChecked(selection.selected)
      onConnection({ auth: hint.auth, session: verified })
    }
    void resume().catch(e => {
      if (current) setError(`Could not restore connection. ${e.message} Test the connection again.`)
    }).finally(() => { if (current) setBusy(false) })
    return () => { current = false }
  }, [])
  useEffect(() => {
    if (!localProjectId && projects[0]) {
      setLocalProjectId(projects[0].id)
      setResult(undefined)
    }
  }, [localProjectId, projects])
  useEffect(() => {
    if (!session || !selected || !localProjectId) return
    const key = preference(auth, session)
    localStorage.setItem(`${key}:upstream`, selected)
    localStorage.setItem(`${key}:${selected}:local`, localProjectId)
    localStorage.setItem('dw:lastConnection', JSON.stringify({ auth, organization, instanceId: session.instanceId,
      accountId: session.account.id, projectId: selected, localProjectId } satisfies ConnectionHint))
  }, [session, auth, organization, selected, localProjectId])
  function chooseProject(target: AdoSession, id: string) {
    const last = localStorage.getItem(`${preference(auth, target)}:${id}:local`)
    setSelected(id)
    setLocalProjectId(projects.find(project => project.id === last)?.id ?? projects[0]?.id ?? '')
    setResult(undefined)
    setDeleteHistory(false)
    setError('')
  }
  function clear() {
    onConnection()
    setSession(undefined)
    setSelected('')
    setResult(undefined)
    setError('')
  }
  const scope = { auth, organization: session?.organization, projectId: selected,
    accountId: session?.account.id, instanceId: session?.instanceId, localProjectId }
  useEffect(() => {
    if (!active || !session || !sync || busy || dirty || (!preparing && !running)) return
    let current = true
    const timer = window.setTimeout(async () => {
      try {
        const next = await request<Selection>('ado/selection', scope)
        if (!current) return
        setResult(next)
        setChecked(next.selected)
        if (next.revision !== result?.revision) {
          setSaved(false)
          setError('Selection or visibility changed. Review the current resources.')
        }
      } catch (e) {
        if (!current) return
        clear()
        setError(e instanceof Error ? e.message : String(e))
      }
    }, preparing || auth === 'demo' ? 1500 : 15000)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [active, session, auth, selected, localProjectId, sync, busy, dirty, preparing, running, request])
  async function load(target?: AdoSession, action: 'save' | 'refresh' | 'retry' | 'publish' | 'selection' = 'selection') {
    const save = action === 'save'
    if (save && removed.length && !window.confirm(`Remove ${removed.length} resources from sync? ${
      deleteHistory ? 'Permanently delete their local history.' : 'Keep their local history.'} Azure DevOps will not be changed.`)) return
    const selectionId = sync?.id
    if (action === 'refresh' || action === 'publish') {
      const counts = Object.entries(groups).flatMap(([key, group]) => {
        const count = checked.filter(item => item.capability === key).length
        return count ? [`${group.title}: ${count}`] : []
      })
      setStarting(`Starting sync for ${checked.length} ${checked.length === 1 ? 'resource' : 'resources'} · ${counts.join(' · ')}. Checking access…`)
    }
    setBusy(true)
    setResult(undefined)
    setSaved(false)
    setError('')
    try {
      if (target) {
        const response: Selection = localProjectId
          ? await request<Selection>(save ? 'ado/selection/save' : `ado/${action}`,
              save ? { ...scope, revision: result?.revision, selected: checked, deleteHistory } : { ...scope, selectionId })
          : { groups: await request('ado/resources', scope), selected: [], revision: null, progress: null }
        setResult(response)
        const types = response.groups.find(group => group.capability === 'workItems')
        const defaults = types?.ok && localProjectId && action === 'selection' &&
          (!response.revision || response.retiredBoards)
          ? types.items.filter(item => item.preferred).map(item => ({ capability: types.capability, resourceId: item.id }))
          : []
        setChecked([...response.selected, ...defaults])
        setShowAllTypes(false)
        setDeleteHistory(false)
        setSaved(save)
      } else {
        clear()
        const result = await request<AdoSession>('ado/test', { auth, organization })
        setSession(result)
        onConnection({ auth, session: result })
        const prior = localStorage.getItem(`${preference(auth, result)}:upstream`)
        chooseProject(result, result.projects.find(project => project.id === prior)?.id ?? result.projects[0]?.id ?? '')
      }
    } catch (e) {
      clear()
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setStarting('')
      setBusy(false)
    }
  }
  function workspace<T>(action: string, input: object = {}) {
    return request<T>('ado/workspace', { ...input, ...scope, action, selectionId: sync?.id })
  }
  return <>
    {page !== 'connections' && <>
      <small>Saved selection</small>
      <h1>{page === 'sync' ? 'Synchronization' : 'Wiki'}</h1>
      <p>{busy ? 'Checking connection and selection…' : session && sync ? `${projects.find(p => p.id === localProjectId)?.name} · ${session.projects.find(p => p.id === selected)?.name} · ${session.account.name}` :
        'Test a connection, choose both projects and discover a saved selection first.'}</p>
      {dirty && result && <p className="warning">Save or discard your resource changes before continuing.</p>}
      <button onClick={() => navigate('connections')}>Choose sources in Connections</button>
    </>}
    <div hidden={page !== 'connections'}>
    <small>Connections</small>
    <h1>Azure DevOps Services</h1>
    <ol className="flow">{['Connect', 'Select resources', 'Sync & preview'].map((step, index) =>
      <li key={step} aria-current={index === (!session ? 0 : !sync || dirty ? 1 : 2) ? 'step' : undefined}>
        {index + 1}. {step}</li>)}</ol>
    <p>Save a local selection, then sync using your connected account. Scheduled imports and publishing require separate approval.</p>
    <form onSubmit={e => { e.preventDefault(); void load() }}>
      <div className="methods">
        {methods.map(method => <button type="button" key={method.id} disabled={busy}
          aria-pressed={auth === method.id} onClick={() => { clear(); setAuth(method.id) }}>
          {method.name}
        </button>)}
      </div>
      <p>{methods.find(method => method.id === auth)?.help}</p>
      {auth !== 'demo' && <>
        <label htmlFor="organization">Organization name or URL</label>
        <input id="organization" value={organization} disabled={busy} required
          placeholder="https://dev.azure.com/your-organization" onChange={e => { clear(); setOrganization(e.target.value) }}/>
      </>}
      <div className="actions">
        <button className="primary" disabled={busy || (auth !== 'demo' && !organization.trim())}>
          <PlugZap/>{auth === 'demo' ? 'Load sample' : 'Test connection'}
        </button>
      </div>
    </form>
    {session && <form onSubmit={e => { e.preventDefault(); void load(session) }}>
      <small>{auth === 'demo' ? 'Sample data · offline' : 'Verified identity'} · {session.organization}</small>
      <h2>{session.account.name}</h2>
      {session.projects.length === 0 ? <p>No projects visible to this account.</p> : <>
        <label htmlFor="ado-project">Azure DevOps project ({session.projects.length})</label>
        <select id="ado-project" value={selected} disabled={busy}
          onChange={e => chooseProject(session, e.target.value)}>
          {session.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
        {projects.length ? <>
          <label htmlFor="local-project">DynamicWiki project</label>
          <select id="local-project" value={localProjectId} disabled={busy}
            onChange={e => { setLocalProjectId(e.target.value); setResult(undefined); setDeleteHistory(false); setError('') }}>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </> : <p>Preview only. Create a local project to save bindings.</p>}
        <div className="actions"><button className="primary" disabled={busy || !selected}>Discover resources</button></div>
      </>}
    </form>}
    {result && <>
      <h2>{auth === 'demo' ? 'Sample resources' : 'Visible resources'}</h2>
      <div className="resource-grid">
        {result.groups.map(group => {
          const { icon: Icon, title } = groups[group.capability]
          const ids = new Set(checked.filter(item => item.capability === group.capability).map(item => item.resourceId))
          const all = group.ok ? [...group.items].sort((a, b) => Number(ids.has(b.id)) - Number(ids.has(a.id)) ||
            (!ids.has(a.id) ? Number(!!b.preferred) - Number(!!a.preferred) : 0) ||
            a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })) : []
          const items = group.capability === 'workItems' && !showAllTypes && !sync?.lastSuccess &&
            !sync?.started && !running && all.some(item => item.preferred)
            ? all.filter(item => item.preferred || ids.has(item.id)) : all
          function bulk(selectAll: boolean) {
            setSaved(false)
            setDeleteHistory(false)
            setChecked([...checked.filter(item => item.capability !== group.capability),
              ...(selectAll ? all.map(item => ({ capability: group.capability, resourceId: item.id })) : [])])
          }
          return <article key={group.capability} aria-label={title}>
            <div><Icon/>{title}<b>{group.ok ? `${ids.size} / ${all.length}` : 'Unavailable'}</b>
              {localProjectId && <span className="bulk">
                <button disabled={ids.size === all.length} onClick={() => bulk(true)}>Select All</button>
                <button disabled={!ids.size} onClick={() => bulk(false)}>Unselect All</button>
              </span>}</div>
            {group.capability === 'workItems' && group.ok && <p>{ids.size} selected of {all.length} project types.
              {' '}Includes types outside team boards and types with no work items. This is not a count of boards or records.</p>}
            {items.length < all.length && <button onClick={() => setShowAllTypes(true)}>
              Show {all.length - items.length} more types before sync
            </button>}
            {!group.ok ? <p role="alert">{group.message}</p> : group.items.length === 0 ? <p>No visible items</p> :
              <ul>{items.map(item => {
                const matches = (entry: SelectionItem) =>
                  entry.capability === group.capability && entry.resourceId === item.id
                return <li key={item.id}><label>
                  {localProjectId && <input type="checkbox" checked={checked.some(matches)}
                    onChange={e => {
                      const list = e.currentTarget.closest('ul')
                      if (list && !e.currentTarget.matches(':focus-visible')) {
                        scroll.current = { list, top: list.scrollTop }
                        e.currentTarget.blur()
                      }
                      setSaved(false)
                      setDeleteHistory(false)
                      setChecked(e.target.checked ? [...checked, { capability: group.capability, resourceId: item.id }]
                        : checked.filter(entry => !matches(entry)))
                    }}/>}
                  {item.name}
                </label></li>
              })}</ul>}
          </article>
        })}
      </div>
      {localProjectId && <><article className="selection">
        <h3>Selected resources</h3>
        {result.groups.map(group => <p key={group.capability}><strong>{groups[group.capability].title}: </strong>
          {group.ok ? group.items.filter(item => contains(checked, { capability: group.capability, resourceId: item.id }))
            .map(item => item.name).sort((a, b) => a.localeCompare(b)).join(', ') || 'None' : 'Unavailable'}</p>)}
        <strong>{checked.length} selected · {projects.find(project => project.id === localProjectId)?.name}</strong>
        <p>{added.length} added · {removed.length} removed · {checked.length - added.length} unchanged</p>
        <p>Saving changes only this local selection. Azure DevOps resources are not modified.</p>
        {dirty && sync?.scheduled && auth !== 'demo' && <p className="warning">Changing resources requires new approval for scheduled sync.</p>}
        {removed.length > 0 && <fieldset>
          <legend>Stop syncing these resources</legend>
          <ul>{removed.map(item => {
            const group = result.groups.find(g => g.capability === item.capability)
            return <li key={`${item.capability}:${item.resourceId}`}>{group?.ok && group.items.find(r => r.id === item.resourceId)?.name}</li>
          })}</ul>
          <label><input type="radio" name="history" checked={!deleteHistory} onChange={() => setDeleteHistory(false)}/> Keep local history</label>
          <label><input type="radio" name="history" checked={deleteHistory} onChange={() => setDeleteHistory(true)}/> Permanently delete local history</label>
        </fieldset>}
        {saved && <p role="status">Selection saved.</p>}
        {progress && <>
          <p>Metadata: {progress.state} · {progress.processed}/{progress.total} · {new Date(progress.updatedAt).toLocaleString()}</p>
          {progress.error && <p role="alert">{progress.error}</p>}
        </>}
        {result.retiredBoards ? <p className="warning">Old team boards were archived. Review project-wide work item types and save your selection again. Previous history is retained.</p> :
          result.revision && !progress && <p className="warning">{result.verificationError ?? 'Could not verify all saved resources. Refresh Status to retry.'}</p>}
        {!sync && result.revision && <button type="button" disabled={dirty} onClick={() => load(session)}>Refresh Status</button>}
      </article>
      <form className="selection-actions" onSubmit={e => { e.preventDefault(); void load(session, 'save') }}>
        <div className="actions">
          <button type="button" disabled={!dirty} onClick={() => {
            setChecked(result.selected); setDeleteHistory(false)
          }}>Discard Changes</button>
          <button className="primary" disabled={!dirty && progress?.state !== 'failed' && !(result.revision && !progress)}>Save Selection</button>
        </div>
      </form></>}
    </>}
    </div>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">{starting || 'Loading…'}</p>}
    {sync && session && <>
      <div className="sync" hidden={page === 'wiki'}>
        <h2>Living Wiki · {preparing ? 'Preparing resources' : progress?.error ? 'Setup failed' :
          sync.state === 'ready' ? 'Ready to sync' : sync.state}</h2>
        {dirty && <p>Showing the saved selection. Save or discard your changes before syncing.</p>}
        {!dirty && preparing && <p role="status">Preparing resources. Sync Now will become available automatically when setup finishes.</p>}
        {!dirty && !preparing && sync.state !== 'ready' && <SyncProgress sync={sync}/>}
        {!dirty && progress?.state === 'failed' && <p className="warning">Retry setup with Save Selection in Connections.</p>}
        {!dirty && sync.state === 'ready' && progress?.state === 'completed' && <p>{
          sync.scheduled ? 'Automatic sync is scheduled.' : `Select Sync Now to read the selected resources as ${session?.account.name}.`}</p>}
        {sync.state !== 'ready' && <p>Records processed: {sync.processed} · Last successful snapshot: {sync.lastSuccess
          ? new Date(sync.lastSuccess).toLocaleString() : 'Not yet available'}</p>}
        {sync.coveredThrough && <p>History covered through {new Date(sync.coveredThrough).toLocaleString()}</p>}
        {sync.started && <p>Scan started {new Date(sync.started).toLocaleString()}</p>}
        {sync.error && <p role="alert">{sync.error}</p>}
        <details>
          <summary>Sync settings</summary>
          <p>{auth === 'demo' ? 'Offline sample · automatic sync without Azure.' : sync.scheduled
            ? 'Scheduled sync uses the approved background reader.'
            : `Manual sync · ${session?.account.name}. Uses your current read permissions once. No background access or Wiki writes.`}</p>
          <p>Selection ID: <code>{sync.id}</code></p>
          {auth !== 'demo' && !sync.scheduled && <p>Optional: configure a separate reader under Synchronization → Scheduled synchronization and publishing.</p>}
        </details>
        {sync.publication && <p>Last publication: {sync.publication}</p>}
        {sync.target && <p>Approved Wiki target: {sync.target}</p>}
        {sync.autoPublish && <p className="warning">Automatic publishing is enabled. Sync Now also updates the approved Wiki.</p>}
        <div className="actions">
          <button disabled={dirty} onClick={() => load(session)}>Refresh Status</button>
          <button className="primary" disabled={dirty || running || progress?.state !== 'completed'}
            onClick={() => load(session, 'refresh')}>Sync Now</button>
          {sync.target && sync.state === 'completed' && <button className="primary" disabled={dirty}
            onClick={() => { if (window.confirm(`Refresh and publish to ${sync.target}?`)) void load(session, 'publish') }}>
            Sync & Publish
          </button>}
        </div>
        {!dirty && sync.state === 'completed' && auth === 'entra' &&
          <button className="primary" onClick={() => navigate('wiki')}>Open Wiki to generate and publish</button>}
        {page === 'connections' && sync.pages.length > 0 && <>
          <h3>Coverage · current records</h3>
          <ul>{sync.coverage.map((item, index) => <li key={index}>{item.name}: {item.count}</li>)}</ul>
          <h3>Markdown preview</h3>
          {sync.pages.map(page => <details key={page.path}>
            <summary>{page.label ?? page.path}</summary><pre>{page.markdown}</pre>
          </details>)}
        </>}
        {page === 'connections' && <button onClick={() => navigate('sync')}>View synchronization details</button>}
        {page === 'sync' && !dirty && <SyncDetails sync={sync} auth={auth} workspace={workspace}
          refresh={() => load(session)} retry={() => load(session, 'retry')} wiki={() => navigate('wiki')}/>}
      </div>
      {!dirty && <div hidden={page !== 'wiki'}><Wiki key={`${sync.id}:${bottleneckDays}`} sync={sync} auth={auth} session={session}
        sourceProject={session.projects.find(project => project.id === selected)?.name ?? ''}
        visible={page === 'wiki'} sources={result.selected}
        workspace={workspace} refresh={() => load(session)}
        discover={projectId => request('ado/resources', { ...scope, projectId })}/></div>}
    </>}
  </>
}
