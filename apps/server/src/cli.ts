import { fork } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, realpathSync, renameSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { serve } from './api'
import { checkDatabase, openDatabase, projects, schema } from './storage'
import { readConfig, savedConfig } from './sync-config'
import { applyApproval, recoverSteps } from './sync'

declare const DW_VERSION: string
const version = DW_VERSION
const home = resolve(process.env.DYNAMICWIKI_HOME || '.dynamicwiki')
const file = join(home, 'dynamicwiki.db')
const command = process.argv[2] ?? 'start'

function channel() {
  const path = realpathSync(home)
  const hash = createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex')
  return process.platform === 'win32' ? `\\\\.\\pipe\\dynamicwiki-${hash}` : `\0dynamicwiki-${process.getuid!()}-${hash}`
}

async function control(action: string) {
  const socket = createConnection(channel())
  socket.setTimeout(5000, () => socket.destroy(new Error('Control channel timeout')))
  socket.write(action + '\n')
  let text = ''
  for await (const chunk of socket) text += chunk
  if (!text) throw new Error('No response from instance')
  console.log(text)
}

function offline(action: string) {
  const input = process.argv[3]
  if (action === 'restore' && !input) throw new Error('Usage: restore <backup.db>')
  const source = action === 'restore' ? resolve(input!) : file
  const db = new DatabaseSync(source, { readOnly: true })
  try {
    checkDatabase(db, action === 'restore')
    if (action === 'doctor') {
      console.log(JSON.stringify({ version, home, database: 'ok', schema, worker: 'stopped' }))
      return
    }
    const target = action === 'backup' ? resolve(input || join(home, `backup-${Date.now()}.db`)) : `${file}.restoring`
    if (existsSync(target)) throw new Error(`Destination exists: ${target}`)
    db.prepare('VACUUM INTO ?').run(target)
    if (action === 'restore') {
      renameSync(target, file)
    }
    console.log(action === 'restore' ? file : target)
  } finally {
    db.close()
  }
}

async function main() {
  if (command === 'version') return console.log(version)
  if (!['start', 'status', 'stop', 'doctor', 'backup', 'restore'].includes(command))
    throw new Error('Usage: dynamicwiki start|status|stop|doctor|version|backup [file]|restore <file>')
  if (command === 'start' || command === 'restore') mkdirSync(home, { recursive: true, mode: 0o700 })
  if (!existsSync(home)) throw new Error(`Data directory missing: ${home}`)
  if (command === 'status' || command === 'stop') return control(command)

  const lock = new DatabaseSync(join(home, 'instance.lock'))
  try {
    lock.exec('BEGIN EXCLUSIVE')
  } catch (e) {
    if (e instanceof Error && 'errcode' in e && e.errcode === 5) {
      if (command === 'doctor') return control('doctor')
      throw new Error('Instance is running. Stop it before starting another or performing maintenance.')
    }
    throw e
  }
  if (command !== 'start') {
    if (command === 'restore' && existsSync(file)) throw new Error('Restore requires an empty data directory')
    offline(command)
    lock.close()
    return
  }

  const port = Number(process.env.DYNAMICWIKI_PORT ?? 8080)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DYNAMICWIKI_PORT')
  const db = openDatabase(file)
  const key = randomBytes(32).toString('hex')
  const adoPat = process.env.DYNAMICWIKI_ADO_PAT
  delete process.env.DYNAMICWIKI_ADO_PAT
  recoverSteps(db)
  const sync = readConfig() ?? (process.env.DYNAMICWIKI_SYNC_PAT ? savedConfig(db) : undefined)
  if (sync && (!process.env.DYNAMICWIKI_SYNC_PAT || (sync.publisher && !process.env.DYNAMICWIKI_PUBLISH_PAT)))
    throw new Error('Configured background identities require separate startup credentials.')
  applyApproval(db, sync)
  const workerEnv = { ...process.env }
  delete workerEnv.DYNAMICWIKI_HOOK_KEY
  delete process.env.DYNAMICWIKI_SYNC_PAT
  delete process.env.DYNAMICWIKI_PUBLISH_PAT
  const worker = fork(join(__dirname, 'worker.cjs'), [file], { env: workerEnv })
  let lastBeat = 0
  let stopping = false
  worker.on('message', msg => { if (msg === 'ready') lastBeat = Date.now() })
  worker.on('exit', () => {
    if (!stopping) {
      console.error('Worker exited unexpectedly; stopping API')
      process.exit(1)
    }
  })
  await Promise.race([once(worker, 'message'), wait(10000, null, { ref: false }).then(() => {
    throw new Error('Worker startup timeout')
  })])
  const health = () => ({ version, worker: Date.now() - lastBeat < 7000, lastBeat })
  const app = await serve(db, projects(db), port, key, health, adoPat, {
    reader: !!workerEnv.DYNAMICWIKI_SYNC_PAT, writer: !!workerEnv.DYNAMICWIKI_PUBLISH_PAT
  })
  const ipc = createServer(socket => {
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('error', e => console.error(e.message))
    socket.once('data', data => {
      const action = data.toString().trim()
      if (action === 'stop') {
        void stop().then(() => socket.end('Stopped')).catch(fail)
        return
      }
      try {
        if (action === 'doctor') checkDatabase(db)
        socket.end(JSON.stringify({ ...health(), port, home, schema, database: 'ok', pid: process.pid }))
      } catch (e) {
        console.error(e)
        socket.destroy()
      }
    })
  })
  async function stop() {
    if (stopping) return
    stopping = true
    ipc.close()
    await app.close()
    const exited = once(worker, 'exit')
    worker.disconnect()
    await exited
    db.close()
    lock.close()
  }
  ipc.listen(channel())
  await once(ipc, 'listening')
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => void stop().catch(fail))
  console.log(`DynamicWiki ${version} | ${home}\nSign in: http://127.0.0.1:${port}/` +
    `\nPrivate password setup/reset: http://127.0.0.1:${port}/#${key}`)
}

function fail(error: unknown): never {
  console.error(`DynamicWiki: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
main().catch(fail)
