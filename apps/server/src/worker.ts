import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(process.argv[2]!, { readOnly: true, timeout: 3000 })
function heartbeat() {
  db.prepare('SELECT 1 FROM projects LIMIT 1').get()
  process.send!('ready')
}
heartbeat()
setInterval(heartbeat, 2000)
process.on('disconnect', () => {
  db.close()
  process.exit(0)
})
