import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Activity, ArrowRight, Cable, Check, Database, Folder, FolderPlus, Layers, LayoutGrid,
  Monitor, RefreshCw, Server, UserRound } from 'lucide-react'
import type { Overview } from '../../shared'
import { Connections } from './connections'
import './style.css'

if (location.hash) {
  sessionStorage.setItem('access', location.hash.slice(1))
  history.replaceState(null, '', location.pathname)
}

async function request(route: string, payload?: object) {
  const response = await fetch(`/api/${route}`, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${sessionStorage.getItem('access')}`, 'Content-Type': 'application/json' },
    body: payload === undefined ? null : JSON.stringify(payload)
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.message || `Request failed (${response.status})`)
  return data
}

function App() {
  const [data, setData] = useState<Overview>()
  const [page, setPage] = useState<'projects' | 'system' | 'create' | 'connections'>('projects')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [name, setName] = useState('')
  const setup = !data?.owner
  const creating = setup || page === 'create' || !data?.projects.length
  function navigate(next: typeof page) {
    setPage(next)
    setName('')
    setError('')
  }
  async function refresh(save = false) {
    setPending(true)
    setError('')
    try {
      if (save) {
        await request(setup ? 'setup' : 'projects', { name: name.trim() })
        navigate('projects')
      }
      setData(await request('overview'))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      if (!save) setData(undefined)
    } finally {
      setPending(false)
    }
  }
  useEffect(() => { void refresh() }, [])
  return <div className="shell">
    <aside>
      <strong className="brand"><Layers size={28}/>DynamicWiki</strong>
      <small>Local instance</small>
      <button className={page === 'projects' || page === 'create' ? 'active' : ''} disabled={pending}
        onClick={() => navigate('projects')}><LayoutGrid/> Projects</button>
      <button className={page === 'connections' ? 'active' : ''} disabled={pending || setup}
        onClick={() => navigate('connections')}><Cable/> Connections</button>
      <button className={page === 'system' ? 'active' : ''} disabled={pending || !data}
        onClick={() => navigate('system')}><Activity/> System status</button>
      <div className="identity"><UserRound/>{data?.owner ?? 'Local administrator'}</div>
    </aside>
    <main>
      <header><span>DynamicWiki &nbsp; / &nbsp; {page === 'system' ? 'System' : page === 'connections' ? 'Connections' : 'Projects'}</span>
        {page === 'connections' && data ? <span>Read-only preview</span> :
          <button onClick={() => refresh()} disabled={pending}><RefreshCw/>Refresh</button>}</header>
      <section>
        {error && <p role="alert">{error}</p>}
        {!data ? <p>{pending ? 'Connecting…' : 'Refresh to reconnect.'}</p> :
        page === 'connections' ? <Connections request={request} projects={data.projects}/> :
        page === 'system' ? <>
          <small>Instance diagnostics</small>
          <h1>System status</h1>
          <p>Snapshot at last refresh · DynamicWiki {data.version}</p>
          <article><Monitor/> API <b>Local only</b></article>
          <article><Database/> SQLite <b>Connected</b></article>
          <article><Server/> Worker <b>{data.worker ? 'Running' : 'Heartbeat overdue'}</b></article>
        </> : creating ? <>
          <div className="hero">
            <small>{data.projects.length ? 'New project' : 'Getting started'}</small>
            <h1>{setup ? 'Welcome to DynamicWiki' : 'Create a project'}</h1>
            <p>{setup ? 'Set up your local project knowledge base.' : 'Group related work, code and documentation in one place.'}</p>
          </div>
          {!data.projects.length && <div className="steps"><i>{setup ? 1 : <Check/>}</i> Administrator
            <hr/><i className={setup ? 'later' : ''}>2</i> First project</div>}
          <form onSubmit={e => { e.preventDefault(); void refresh(true) }}>
            <h2>{setup ? 'Local administrator' : 'Project details'}</h2>
            <label htmlFor="name">{setup ? 'Display name' : 'Project name'}</label>
            <input id="name" autoFocus required maxLength={80} value={name} disabled={pending}
              onChange={e => setName(e.target.value)} placeholder={setup ? 'Your name' : 'e.g. Customer platform'}/>
            <p>{setup ? 'Keep the private link from your terminal safe. It grants access until restart.' :
              'Stored locally in SQLite. No cloud account or AI provider required.'}</p>
            <div className="actions">
              {!!data.projects.length && <button type="button" disabled={pending} onClick={() => navigate('projects')}>Cancel</button>}
              <button className="primary" disabled={pending || !name.trim()}>{setup ? 'Continue' : 'Create project'}<ArrowRight/></button>
            </div>
          </form>
        </> : <>
          <small>Local instance</small>
          <h1>Projects</h1>
          <div className="toolbar">{data.projects.length} total
            <button className="primary" onClick={() => navigate('create')}><FolderPlus/>New project</button></div>
          {data.projects.map(project => <article key={project.id}><Folder/>{project.name}
            <time dateTime={project.createdAt}>{new Date(project.createdAt).toLocaleDateString()}</time></article>)}
        </>}
      </section>
    </main>
  </div>
}

createRoot(document.getElementById('root')!).render(<App/>)
