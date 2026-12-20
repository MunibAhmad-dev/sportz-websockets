import { config } from './config.js'
import { playDemo } from './demo/play.js'
import { startServer } from './server.js'

const demo = process.argv.includes('--demo')
const server = await startServer()
console.log(`Sportz is on http://localhost:${server.port} (matches in ${config.databaseUrl ? 'Postgres' : 'memory'}${demo ? ', demo match on' : ''})`)

const stopDemo = demo ? playDemo(server.store) : null

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  if (stopping) process.exit(1) // asked twice
  stopping = true
  console.log('Closing: clients are asked to reconnect')
  stopDemo?.()
  await server.close()
  process.exit(0)
})
