import { DatabaseSync } from 'node:sqlite'
import { claim, commitBatch, retry } from './jobs'
import { processSync } from './sync'
import { readConfig, savedConfig } from './sync-config'

const db = new DatabaseSync(process.argv[2]!, { timeout: 3000 })
const startup = readConfig()
const reader = process.env.DYNAMICWIKI_SYNC_PAT
const writer = process.env.DYNAMICWIKI_PUBLISH_PAT
delete process.env.DYNAMICWIKI_SYNC_PAT
delete process.env.DYNAMICWIKI_PUBLISH_PAT
let running: Promise<boolean> | undefined
function processNext() {
  const job = claim(db, Date.now())
  if (!job) return
  try {
    commitBatch(db, job)
  } catch (error) {
    console.error('Metadata batch failed', job.id, error)
    retry(db, job, Date.now())
  }
}
function heartbeat() {
  db.prepare('SELECT 1 FROM projects LIMIT 1').get()
  process.send!('ready')
}
heartbeat()
const metadata = setInterval(processNext, 500)
const beat = setInterval(heartbeat, 2000)
const sync = setInterval(() => {
  if (!running) {
    const config = startup ?? (reader ? savedConfig(db) : undefined)
    running = processSync(db, { config, reader, writer }).finally(() => { running = undefined })
  }
}, 200)
process.on('disconnect', async () => {
  clearInterval(metadata)
  clearInterval(beat)
  clearInterval(sync)
  await running
  db.close()
  process.exit(0)
})
