import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Activity, ArrowRight, BookOpen, Cable, Check, Database, Folder, FolderPlus, Layers, LayoutGrid,
  Monitor, RefreshCw, Server, UserRound, Wrench } from 'lucide-react'
import type { AdoAuth, AdoSession, Overview, ProjectSource } from '../../shared'
import { Connections } from './connections'
import './style.css'

let setupKey = location.hash.slice(1)
if (setupKey) history.replaceState(null, '', location.pathname)
sessionStorage.removeItem('access')
const changes = new BroadcastChannel('dynamicwiki-local-access')
class SignInRequired extends Error {}

async function request(route: string, payload?: object) {
  const response = await fetch(`/api/${route}`, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: { 'X-DynamicWiki': 'local', 'Content-Type': 'application/json',
      ...(route === 'auth/password' && setupKey ? { Authorization: `Bearer ${setupKey}` } : {}) },
    body: payload === undefined ? null : JSON.stringify(payload)
  })
  const data = await response.json()
  if (response.status === 401 && data.localLogin) {
    window.dispatchEvent(new Event('local-signout'))
    throw new SignInRequired(data.message)
  }
  if (!response.ok) throw new Error(data.message || `Request failed (${response.status})`)
  return data
}

function Access() {
  const [signedIn, setSignedIn] = useState(false)
  const [pending, setPending] = useState(!setupKey)
  const [checking, setChecking] = useState(!setupKey)
  const [error, setError] = useState('')
  const [initial, setInitial] = useState<Overview>()
  useEffect(() => {
    function lock() {
      setSignedIn(false)
      setInitial(undefined)
    }
    window.addEventListener('local-signout', lock)
    changes.addEventListener('message', lock)
    if (!setupKey) request('overview').then(data => {
      setInitial(data)
      setSignedIn(true)
    }).catch(e => {
      if (!(e instanceof SignInRequired)) setError(e.message)
    }).finally(() => { setPending(false); setChecking(false) })
    return () => {
      window.removeEventListener('local-signout', lock)
      changes.removeEventListener('message', lock)
    }
  }, [])
  if (checking) return <section>Checking local sign-in…</section>
  if (signedIn) return <App initial={initial}/>
  return <main><section>
    <small>DynamicWiki · Local administrator</small>
    <h1>{setupKey ? 'Set or reset your password' : 'Sign in'}</h1>
    <p>{setupKey ? 'This replaces any previous local password and signs out other browsers. Use a unique password, not your Microsoft password.' :
      'Use your DynamicWiki password. For first-time setup or a reset, open the private link printed in the startup terminal.'}</p>
    <form onSubmit={async e => {
      e.preventDefault()
      const fields = new FormData(e.currentTarget)
      const password = fields.get('password')
      if (setupKey && password !== fields.get('confirm')) {
        setError('Passwords do not match.')
        return
      }
      setError('')
      setPending(true)
      try {
        await request(setupKey ? 'auth/password' : 'auth/login', { password })
        if (setupKey) changes.postMessage('reset')
        setupKey = ''
        setSignedIn(true)
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        setPending(false)
      }
    }}>
      <label>Local password<input type="password" name="password" required minLength={4} maxLength={256}
        autoComplete={setupKey ? 'new-password' : 'current-password'}/></label>
      {setupKey && <><p>Use at least 4 characters. A longer, unique password is safer than a short PIN.</p>
        <label>Confirm password<input type="password" name="confirm" required autoComplete="new-password"/></label></>}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        {setupKey && <a href="/">Use existing password</a>}
        <button className="primary" disabled={pending}>{setupKey ? 'Save password' : 'Sign in'}</button>
      </div>
    </form>
  </section></main>
}

function App({ initial }: { initial: Overview | undefined }) {
  const [data, setData] = useState<Overview | undefined>(initial)
  const [page, setPage] = useState<'projects' | 'system' | 'settings' | 'create' | 'connections' | 'sync' | 'wiki'>('projects')
  const [linkedProject, setLinkedProject] = useState(new URLSearchParams(location.search).get('project'))
  const projects = data?.projects.filter(p => !linkedProject || p.id === linkedProject) ?? []
  const inWorkspace = page === 'connections' || page === 'sync' || page === 'wiki'
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [name, setName] = useState('')
  const [connection, setConnection] = useState<{ auth: AdoAuth; session: AdoSession }>()
  const [sources, setSources] = useState<ProjectSource[]>([])
  const [sourceError, setSourceError] = useState('')
  const [checking, setChecking] = useState(false)
  const [reload, setReload] = useState(0)
  const [sessionReset, setSessionReset] = useState(0)
  const diagnostics = data?.diagnostics
  const setup = !data?.owner
  const creating = setup || page === 'create' || !data?.projects.length
  function navigate(next: typeof page) {
    if (next === 'projects' && linkedProject) {
      history.replaceState(null, '', location.pathname)
      setLinkedProject(null)
    }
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
    } finally {
      setPending(false)
    }
  }
  useEffect(() => { if (!initial) void refresh() }, [])
  useEffect(() => {
    if (page !== 'projects' || !connection) return
    let current = true
    const { auth, session } = connection
    setChecking(true)
    setSources([])
    setSourceError('')
    request('ado/sources', { auth, organization: session.organization,
      accountId: session.account.id, instanceId: session.instanceId })
      .then(items => { if (current) setSources(items) })
      .catch(e => {
        if (!current) return
        setConnection(undefined)
        setSessionReset(n => n + 1)
        setSourceError(e.message)
      })
      .finally(() => { if (current) setChecking(false) })
    return () => { current = false }
  }, [page, connection, reload])
  return <div className="shell">
    <aside>
      <strong className="brand"><Layers size={28}/>DynamicWiki</strong>
      <small>Local instance</small>
      <button className={page === 'projects' || page === 'create' ? 'active' : ''} disabled={pending}
        onClick={() => navigate('projects')}><LayoutGrid/> Projects</button>
      <button className={page === 'connections' ? 'active' : ''} disabled={pending || setup}
        onClick={() => navigate('connections')}><Cable/> Connections</button>
      <button className={page === 'sync' ? 'active' : ''} disabled={pending || setup}
        onClick={() => navigate('sync')}><RefreshCw/> Synchronization</button>
      <button className={page === 'wiki' ? 'active' : ''} disabled={pending || setup}
        onClick={() => navigate('wiki')}><BookOpen/> Wiki</button>
      <button className={page === 'settings' ? 'active' : ''} disabled={pending || setup}
        onClick={() => navigate('settings')}><Wrench/> Settings</button>
      <button className={page === 'system' ? 'active' : ''} disabled={pending || !data}
        onClick={() => { navigate('system'); void refresh() }}><Activity/> System status</button>
      <div className="identity"><UserRound/><div>
        <small>DynamicWiki · Admin</small>{data?.owner ?? 'Not set up'}
        <small>{connection?.auth === 'demo' ? 'Offline sample' : 'Azure DevOps'}</small>
        {connection ? <>{connection.session.account.name} · {connection.session.organization}</> : 'Not connected'}
      </div></div>
      <button onClick={async () => {
        try {
          await request('auth/logout', {})
          changes.postMessage('logout')
          window.dispatchEvent(new Event('local-signout'))
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e))
        }
      }}>Sign out</button>
    </aside>
    <main>
      <header><span>DynamicWiki &nbsp; / &nbsp; {page === 'system' ? 'System' : page === 'connections' ? 'Connections' :
        page === 'sync' ? 'Synchronization' : page === 'wiki' ? 'Wiki' : page === 'settings' ? 'Settings' : 'Projects'}</span>
        {inWorkspace && data ? <span>Local administrator</span> :
          <button onClick={() => { setReload(n => n + 1); void refresh() }} disabled={pending}><RefreshCw/>Refresh</button>}</header>
      <section>
        {error && <p role="alert">{error}</p>}
        {data?.owner && <div key={sessionReset} hidden={!inWorkspace}>
          <Connections request={request} projects={data.projects} onConnection={setConnection}
            bottleneckDays={data.bottleneckDays}
            lastConnection={sessionReset ? undefined : data.lastConnection} restore={sessionReset === 0}
            active={inWorkspace} page={inWorkspace ? page : 'connections'} navigate={navigate}/>
        </div>}
        {!data ? <p>{pending ? 'Connecting…' : 'Refresh to reconnect.'}</p> :
        inWorkspace ? null :
        page === 'settings' ? <>
          <h1>Settings</h1>
          <form onSubmit={async e => {
            e.preventDefault()
            const days = Number(new FormData(e.currentTarget).get('days'))
            setPending(true)
            setError('')
            try {
              setData(await request('report-settings', { days }))
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e))
            } finally {
              setPending(false)
            }
          }}>
            <h2>Project management reports</h2>
            <label>Unresolved days before a bottleneck
              <input type="number" name="days" min={1} max={36500} required defaultValue={data.bottleneckDays}/>
            </label>
            <p>Saved threshold: {data.bottleneckDays} days · All projects. Reopened items start a new unresolved period.</p>
            <button className="primary" disabled={pending}>Save settings</button>
          </form>
        </> : page === 'system' ? <>
          <small>Instance diagnostics</small>
          <h1>System status</h1>
          <p>Snapshot at last refresh · DynamicWiki {data.version}</p>
          {diagnostics && <>
            <article><Monitor/><div>API<p>127.0.0.1:{diagnostics.port} · Node {diagnostics.node}</p>
              <p>Uptime: {Math.floor(diagnostics.uptime / 60)} min {diagnostics.uptime % 60} sec</p></div><b>Local only</b></article>
            <article><Database/><div>SQLite<p>Schema {diagnostics.schema} · {(diagnostics.bytes / 1048576).toFixed(2)} MB</p>
              <p>{data.projects.length} local projects</p></div><b>Connected</b></article>
            <article><Server/><div>Worker<p>Last heartbeat: {diagnostics.lastBeat ? new Date(diagnostics.lastBeat).toLocaleString() : 'Waiting'}</p>
              <p>Jobs: {diagnostics.pending} pending · {diagnostics.failed} failed</p>
              <p>Scheduled ADO sync: {diagnostics.scheduled ? 'Configured' : 'Not configured'}</p>
            </div><b>{data.worker ? 'Running' : 'Heartbeat overdue'}</b></article>
          </>}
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
            <p>{setup ? 'Bookmark the local address. Keep the password reset link private.' :
              'Stored locally in SQLite. No cloud account or AI provider required.'}</p>
            <div className="actions">
              {!!data.projects.length && <button type="button" disabled={pending} onClick={() => navigate('projects')}>Cancel</button>}
              <button className="primary" disabled={pending || !name.trim()}>{setup ? 'Continue' : 'Create project'}<ArrowRight/></button>
            </div>
          </form>
        </> : <>
          <small>Local instance</small>
          <h1>{linkedProject ? projects[0]?.name ?? 'Project not found on this instance' : 'Projects'}</h1>
          {linkedProject ? <button onClick={() => navigate('projects')}>All projects</button> :
            <div className="toolbar">{data.projects.length} total
              <button className="primary" onClick={() => navigate('create')}><FolderPlus/>New project</button></div>}
          {!connection && <p>Test a connection to verify access and view saved sources.</p>}
          {connection && checking && <p role="status">Verifying selected resources…</p>}
          {sourceError && <p role="alert">{sourceError}</p>}
          {projects.map(project => <article className="project" key={project.id}>
            <div className="toolbar"><Folder/><strong>{project.name}</strong>
              <time dateTime={project.createdAt}>{new Date(project.createdAt).toLocaleDateString()}</time></div>
            {connection && !checking && !sourceError && <>
              {!sources.some(item => item.localId === project.id) && <p>No saved sources for this account.</p>}
              {sources.filter(item => item.localId === project.id).map((item, index) =>
                <div className="source" key={index}>
                  <strong>{item.upstream} · {item.state === 'ready' ? 'Ready to sync' : item.state}</strong>
                  <p>Last successful sync: {item.lastSuccess ? new Date(item.lastSuccess).toLocaleString() : 'Not yet synced'}</p>
                  {item.warning && <p className="warning">{item.warning}</p>}
                  <details open={!!linkedProject || item.resources.length <= 5}><summary>{item.resources.length} selected resources</summary>
                    <ul>{item.resources.map(resource => <li key={resource}>{resource}</li>)}</ul>
                  </details>
                </div>)}
            </>}
          </article>)}
        </>}
      </section>
    </main>
  </div>
}

createRoot(document.getElementById('root')!).render(<Access/>)
