import { DatabaseSync } from 'node:sqlite'
import { claim, commitBatch, retry } from './jobs'

const db = new DatabaseSync(process.argv[2]!, { timeout: 3000 })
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
setInterval(processNext, 500)
setInterval(heartbeat, 2000)
process.on('disconnect', () => {
  db.close()
  process.exit(0)
})
