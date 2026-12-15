import { useState } from 'react'
import { BookOpen, Columns3, GitBranch, PlayCircle, PlugZap } from 'lucide-react'
import type { AdoAuth, AdoSession, ResourceGroup } from '../../shared'

const groups = {
  sourceControl: { title: 'Repositories', icon: GitBranch },
  workItems: { title: 'Boards · default team', icon: Columns3 },
  pipelines: { title: 'Pipelines', icon: PlayCircle },
  documents: { title: 'Wikis', icon: BookOpen }
}
const methods = [
  { id: 'demo', name: 'Offline sample', help: 'Local example only. No sign-in, network requests to Azure or saved connection.' },
  { id: 'entra', name: 'Microsoft Entra ID', help: 'Uses Azure CLI on this computer. Run az login --allow-no-subscriptions first.' },
  { id: 'pat', name: 'Personal access token', help: 'Uses DYNAMICWIKI_ADO_PAT from the startup environment. Do not paste your token here.' }
] as const

interface Props {
  request<T>(route: string, payload: object): Promise<T>
}

export function Connections({ request }: Props) {
  const [auth, setAuth] = useState<AdoAuth>('demo')
  const [organization, setOrganization] = useState('')
  const [session, setSession] = useState<AdoSession>()
  const [selected, setSelected] = useState('')
  const [resources, setResources] = useState<ResourceGroup[]>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  function clear() {
    setSession(undefined)
    setSelected('')
    setResources(undefined)
    setError('')
  }
  async function load(target?: AdoSession) {
    setBusy(true)
    setResources(undefined)
    setError('')
    try {
      if (target) {
        setResources(await request<ResourceGroup[]>('ado/resources', {
          auth, organization: target.organization, projectId: selected,
          accountId: target.account.id, instanceId: target.instanceId
        }))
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
    <p>Check access and preview resource names. Nothing is imported or published.</p>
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
          onChange={e => { setSelected(e.target.value); setResources(undefined); setError('') }}>
          {session.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
        <div className="actions"><button className="primary" disabled={busy || !selected}>Discover resources</button></div>
      </>}
    </form>}
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Loading…</p>}
    {resources && <>
      <h2>{auth === 'demo' ? 'Sample resources' : 'Visible resources'}</h2>
      <div className="resource-grid">
        {resources.map(group => {
          const { icon: Icon, title } = groups[group.capability]
          return <article key={group.capability}>
            <div><Icon/>{title}<b>{group.ok ? group.items.length : 'Unavailable'}</b></div>
            {!group.ok ? <p role="alert">{group.message}</p> : group.items.length === 0 ? <p>No visible items</p> :
              <ul>{group.items.map(item => <li key={item.id}>{item.name}</li>)}</ul>}
          </article>
        })}
      </div>
    </>}
  </>
}
