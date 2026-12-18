import { useState } from 'react'
import { BookOpen, Columns3, GitBranch, PlayCircle, PlugZap } from 'lucide-react'
import type { AdoAuth, AdoSession, Project, Selection, SelectionItem } from '../../shared'

const groups = {
  sourceControl: { title: 'Repositories', icon: GitBranch },
  workItems: { title: 'Boards · default team', icon: Columns3 },
  pipelines: { title: 'Pipelines', icon: PlayCircle },
  documents: { title: 'Wikis', icon: BookOpen }
}
const methods = [
  { id: 'demo', name: 'Offline sample', help: 'Local example only. Saved sample bindings stay separate from Azure.' },
  { id: 'entra', name: 'Microsoft Entra ID', help: 'Uses Azure CLI on this computer. Run az login --allow-no-subscriptions first.' },
  { id: 'pat', name: 'Personal access token', help: 'Uses DYNAMICWIKI_ADO_PAT from the startup environment. Do not paste your token here.' }
] as const

interface Props {
  projects: Project[]
  request<T>(route: string, payload: object): Promise<T>
}

export function Connections({ request, projects }: Props) {
  const [auth, setAuth] = useState<AdoAuth>('demo')
  const [organization, setOrganization] = useState('')
  const [session, setSession] = useState<AdoSession>()
  const [selected, setSelected] = useState('')
  const [localProjectId, setLocalProjectId] = useState(projects[0]?.id ?? '')
  const [result, setResult] = useState<Selection>()
  const [checked, setChecked] = useState<SelectionItem[]>([])
  const [saved, setSaved] = useState(false)
  const progress = result?.progress
  const sync = result?.sync
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  function clear() {
    setSession(undefined)
    setSelected('')
    setResult(undefined)
    setError('')
  }
  async function load(target?: AdoSession, action: 'save' | 'refresh' | 'publish' | 'selection' = 'selection') {
    const save = action === 'save'
    const selectionId = sync?.id
    setBusy(true)
    setResult(undefined)
    setSaved(false)
    setError('')
    try {
      if (target) {
        const scope = { auth, organization: target.organization, projectId: selected,
          accountId: target.account.id, instanceId: target.instanceId, localProjectId }
        const response: Selection = localProjectId
          ? await request<Selection>(save ? 'ado/selection/save' : `ado/${action}`,
              save ? { ...scope, revision: result?.revision, selected: checked } : { ...scope, selectionId })
          : { groups: await request('ado/resources', scope), selected: [], revision: null, progress: null }
        setResult(response)
        setChecked(response.selected)
        setSaved(save)
      } else {
        clear()
        const result = await request<AdoSession>('ado/test', { auth, organization })
        setSession(result)
        setSelected(result.projects[0]?.id ?? '')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return <>
    <small>Connections</small>
    <h1>Azure DevOps Services</h1>
    <p>Choose resources for a local project. Live imports and Wiki publication require separate administrator approval.</p>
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
          onChange={e => { setSelected(e.target.value); setResult(undefined); setError('') }}>
          {session.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
        {projects.length ? <>
          <label htmlFor="local-project">DynamicWiki project</label>
          <select id="local-project" value={localProjectId} disabled={busy}
            onChange={e => { setLocalProjectId(e.target.value); setResult(undefined); setError('') }}>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </> : <p>Preview only. Create a local project to save bindings.</p>}
        <div className="actions"><button className="primary" disabled={busy || !selected}>Discover resources</button></div>
      </>}
    </form>}
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Loading…</p>}
    {result && <>
      <h2>{auth === 'demo' ? 'Sample resources' : 'Visible resources'}</h2>
      <div className="resource-grid">
        {result.groups.map(group => {
          const { icon: Icon, title } = groups[group.capability]
          return <article key={group.capability}>
            <div><Icon/>{title}<b>{group.ok ? group.items.length : 'Unavailable'}</b></div>
            {!group.ok ? <p role="alert">{group.message}</p> : group.items.length === 0 ? <p>No visible items</p> :
              <ul>{group.items.map(item => {
                const matches = (entry: SelectionItem) =>
                  entry.capability === group.capability && entry.resourceId === item.id
                return <li key={item.id}><label>
                  {localProjectId && <input type="checkbox" checked={checked.some(matches)}
                    onChange={e => {
                      setSaved(false)
                      setChecked(e.target.checked ? [...checked, { capability: group.capability, resourceId: item.id }]
                        : checked.filter(entry => !matches(entry)))
                    }}/>}
                  {item.name}
                </label></li>
              })}</ul>}
          </article>
        })}
      </div>
      {localProjectId && <form onSubmit={e => { e.preventDefault(); void load(session, 'save') }}>
        <strong>{checked.length} selected · {projects.find(project => project.id === localProjectId)?.name}</strong>
        <p>Saving replaces visible bindings, resets sync approval and removes local history for unchecked resources.</p>
        {saved && <p role="status">Bindings saved.</p>}
        {progress && <>
          <p>Metadata: {progress.state} · {progress.processed}/{progress.total} · {new Date(progress.updatedAt).toLocaleString()}</p>
          {progress.error && <p role="alert">{progress.error}</p>}
        </>}
        {result.revision && !progress && <p>Progress hidden until all saved resources can be verified.</p>}
        <div className="actions">
          <button type="button" onClick={() => load(session)}>Reload saved selection</button>
          <button className="primary" disabled={!checked.length && !result.selected.length}>Save bindings</button>
        </div>
      </form>}
      {sync && <div className="sync">
        <h2>Living Wiki · {sync.state}</h2>
        <p>Saved selection: <code>{sync.id}</code></p>
        <p>Records processed: {sync.processed} · Last successful snapshot: {sync.lastSuccess
          ? new Date(sync.lastSuccess).toLocaleString() : 'Not yet available'}</p>
        {sync.coveredThrough && <p>History covered through {new Date(sync.coveredThrough).toLocaleString()}</p>}
        {sync.started && <p>Scan started {new Date(sync.started).toLocaleString()}</p>}
        {sync.error && <p role="alert">{sync.error}</p>}
        {sync.state === 'disabled' && auth !== 'demo' &&
          <p>Configure the background reader for this selection and restart to enable polling.</p>}
        {sync.publication && <p>Last publication: {sync.publication}</p>}
        {sync.target && <p>Approved Wiki target: {sync.target}</p>}
        <div className="actions">
          <button onClick={() => load(session)}>Check sync status</button>
          {sync.state !== 'disabled' && <button onClick={() => load(session, 'refresh')}>Refresh sources</button>}
          {sync.target && sync.state === 'completed' && <button className="primary"
            onClick={() => { if (window.confirm(`Refresh and publish to ${sync.target}?`)) void load(session, 'publish') }}>
            Refresh and publish
          </button>}
        </div>
        {sync.pages.length > 0 && <>
          <h3>Coverage · current records</h3>
          <ul>{sync.coverage.map((item, index) => <li key={index}>{item.name}: {item.count}</li>)}</ul>
          <h3>Markdown preview</h3>
          {sync.pages.map(page => <details key={page.path}>
            <summary>{page.path}</summary><pre>{page.markdown}</pre>
          </details>)}
        </>}
      </div>}
    </>}
  </>
}
