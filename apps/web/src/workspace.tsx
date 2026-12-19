import { useState } from 'react'
import type { AdoAuth, AdoSession, Comparison, Layout, RecordPage, Resource, ResourceGroup,
  SyncStatus, SyncStep, WikiPlan } from '../../shared'

interface Props {
  sync: SyncStatus
  auth: AdoAuth
  workspace<T>(action: string, input?: object): Promise<T>
  refresh(): void
}
const defaultRoot = '/DynamicWiki-MCT-Live'
const operations: Record<string, string> = {
  commit: 'Commits', file: 'File tree', pullRequest: 'Pull requests', workItem: 'Board work items',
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
    {sync.state !== 'completed' && <p className="warning">Incomplete scan. Counts include only current records seen in this scan. Publishing is blocked.</p>}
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

export function Wiki({ auth, session, sync, workspace, discover, refresh }: Props & {
  session: AdoSession; discover(projectId: string): Promise<ResourceGroup[]>
}) {
  const { busy, run, status } = useOperation()
  const [layout, setLayout] = useState<Layout>('standard')
  const [plan, setPlan] = useState<WikiPlan>()
  const [paths, setPaths] = useState<string[]>([])
  const [projectId, setProject] = useState(session.projects.find(p => p.name.toLowerCase() === 'devops')?.id ?? '')
  const [wikis, setWikis] = useState<Resource[]>([])
  const [wikiId, setWiki] = useState('')
  const [root, setRoot] = useState(defaultRoot)
  const [review, setReview] = useState<Comparison>()
  const [approved, setApproved] = useState(false)
  const [notice, setNotice] = useState('')
  function reset() {
    setReview(undefined)
    setApproved(false)
    setNotice('')
  }
  function generate() {
    reset()
    setPlan(undefined)
    void run(async () => {
      const result = await workspace<WikiPlan>('generate', { layout })
      setPlan(result)
      setPaths(result.pages.map(page => page.path))
    })
  }
  const target = { layout, paths, destinationId: projectId, wikiId, root, snapshot: plan?.snapshot }
  const destination = `${session.organization} / ${session.projects.find(p => p.id === projectId)?.name} / ${wikis.find(w => w.id === wikiId)?.name} ${root}`
  return <div className="sync">
    <p>Source sync: {sync.state} · {sync.lastSuccess ? new Date(sync.lastSuccess).toLocaleString() : 'No complete snapshot'}</p>
    <button disabled={busy} onClick={refresh}>Refresh Status</button>
    {sync.state !== 'completed' && <p className="warning">Incomplete sources cannot be published. Complete synchronization first.</p>}
    <fieldset disabled={busy}>
      <legend>Generate & preview</legend>
      <label>Template<select value={layout} onChange={e => {
        reset(); setPlan(undefined); setLayout(e.target.value === 'full' ? 'full' : 'standard')
      }}><option value="standard">Standard · 9 sections</option><option value="full">Comprehensive · 19 sections</option></select></label>
      <button className="primary" disabled={!sync.pages.length} onClick={generate}>Generate</button>
      {plan && <>
        <h3>Generated pages · {paths.length} of {plan.pages.length} selected</h3>
        <p>Expand a page for Markdown. Selecting a page includes its parent pages. Topics without evidence are marked for review.</p>
        <div className="actions">
          <button onClick={() => { reset(); setPaths(plan.pages.map(p => p.path)) }}>Select All</button>
          <button onClick={() => { reset(); setPaths([]) }}>Unselect All</button>
        </div>
        <div className="scroll">{plan.pages.map(({ path, markdown }) => <div className="page-row" key={path}>
          <input type="checkbox" aria-label={`Include ${path || root}`} checked={paths.includes(path)} onChange={e => {
            reset()
            const include = e.target.checked
            setPaths(plan.pages.map(p => p.path).filter(item => include
              ? paths.includes(item) || !item || item === path || path.startsWith(`${item}/`)
              : paths.includes(item) && !!path && item !== path && !item.startsWith(`${path}/`)))
          }}/>
          <details><summary>{path || root}</summary><pre>{markdown}</pre></details>
        </div>)}</div>
      </>}
    </fieldset>
    {auth !== 'entra' ? <p>Connect with Microsoft Entra ID to publish interactively.</p> :
      <fieldset disabled={busy || sync.state !== 'completed' || !plan}>
        <legend>Publishing settings · {session.account.name}</legend>
        <label>Destination project<select value={projectId} onChange={e => {
          reset(); setProject(e.target.value); setWikis([]); setWiki('')
        }}><option value="">Choose a project</option>{session.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <button disabled={!projectId} onClick={() => run(async () => {
          reset(); setWikis([]); setWiki('')
          const group = (await discover(projectId)).find(g => g.capability === 'documents')
          if (!group?.ok) throw new Error(group?.message ?? 'Cannot list Wikis.')
          if (!group.items.length) throw new Error('No visible destination Wikis.')
          setWikis(group.items)
        })}>Find Wikis</button>
        <label>Destination Wiki<select value={wikiId} onChange={e => { reset(); setWiki(e.target.value) }}>
          <option value="">Choose a Wiki</option>{wikis.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select></label>
        <label>Dedicated root<input value={root} onChange={e => { reset(); setRoot(e.target.value) }}/></label>
        <button disabled={!wikiId || !root || !paths.length} onClick={() => run(async () => {
          reset(); setReview(await workspace<Comparison>('compare', target))
        })}>Compare Changes</button>
        {review && <>
          <strong>{destination}</strong>
          <div className="scroll">{review.changes.map(change => <details key={change.path}>
            <summary>{change.action} · {change.path || root}</summary>
            <h4>Current</h4><pre>{change.before ?? 'New page'}</pre>
            <h4>Proposed</h4><pre>{plan?.pages.find(p => p.path === change.path)?.markdown}</pre>
          </details>)}</div>
          <p>ADO checks your write permissions. Pages are written individually; a failure may leave earlier pages published.</p>
          <label><input type="checkbox" checked={approved} onChange={e => setApproved(e.target.checked)}/> All destination readers may see this content.</label>
          <button className="primary" disabled={!approved} onClick={() => {
            if (!window.confirm(`Publish ${paths.length} pages to ${destination} as ${session.account.name}?`)) return
            void run(async () => {
              reset()
              const result = await workspace<{ published: number; unchanged: number }>('write',
                { ...target, token: review.token, audienceApproved: approved })
              setNotice(`${result.published} published · ${result.unchanged} unchanged`)
              setPlan(await workspace<WikiPlan>('generate', { layout }))
            })
          }}>Publish Now</button>
        </>}
      </fieldset>}
    {status}
    {notice && <p role="status">{notice}</p>}
    {plan && <details><summary>Publication history · last 100 page results</summary>
      {!plan.history.length && <p>No publications recorded.</p>}
      {plan.history.map((h, i) => <p key={i}>{new Date(h.time).toLocaleString()} · {h.result} · {h.destination}{h.path}</p>)}
    </details>}
  </div>
}
