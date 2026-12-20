/**
 * How late does commentary arrive, and do clients that never read make it later?
 *   node scripts/load.js [readers] [stuck clients] [events per second] [seconds]
 * The server runs in its own process. Everything is on one computer, so the network itself is not measured.
 */
import { fork } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import WebSocket from 'ws'
import { startServer } from '../src/server.js'

const text = 'x'.repeat(280)

if (process.argv[2] === 'server') {
  const server = await startServer({ port: 0, databaseUrl: null, limits: { maxPerAddress: 1e6 } })
  const { store, live } = server
  const main = await store.createMatch({ home: 'Home', away: 'Away' }), flood = await store.createMatch({ home: 'Noise', away: 'More noise' })
  process.on('message', async ({ fill, play }) => {
    if (fill) while (live.stats().paused < fill) { // nobody but the stuck clients follows this match
      for (let i = 0; i < 100; i++) await store.addEvent(flood.id, { kind: 'comment', minute: 1, text })
      await wait(5)
    }
    if (play) for (let i = 0; i < play.count; i++) {
      await store.addEvent(main.id, { kind: 'comment', minute: 1, text: 'Lovely footwork on the touchline.' })
      await wait(play.every)
    }
    process.send({ done: true, stats: live.stats(), memoryMb: Math.round(process.memoryUsage().rss / 1e6) })
  })
  process.send({ port: server.port, main: main.id, flood: flood.id })
} else {
  const [readers = 1000, stuck = 50, perSecond = 20, seconds = 10] = process.argv.slice(2).map(Number)
  const server = fork(import.meta.filename, ['server'])
  const answer = () => new Promise(resolve => server.once('message', resolve))
  const ask = message => { const reply = answer(); server.send(message); return reply }
  const { port, main, flood } = await answer()

  let late = []
  const open = (...matches) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/live`)
    let left = matches.length
    ws.on('error', reject)
    ws.on('message', data => {
      const m = JSON.parse(data)
      if (m.type === 'hello') for (const match of matches) ws.send(JSON.stringify({ type: 'subscribe', match }))
      if (m.type === 'subscribed' && !--left) resolve(ws)
      if (m.type === 'event' && m.event.match === main) late.push(Date.now() - Date.parse(m.event.at))
    })
  })
  async function measure(title) {
    late = []
    const count = perSecond * seconds
    const { stats, memoryMb } = await ask({ play: { count, every: 1000 / perSecond } })
    for (let i = 0; i < 100 && late.length < readers * count; i++) await wait(50)
    late.sort((a, b) => a - b)
    const at = p => late[Math.min(late.length - 1, Math.floor(late.length * p))]
    console.log(`${title}: ${late.length} of ${readers * count} delivered, half within ${at(.5)} ms, 99% within ${at(.99)} ms, slowest ${at(1)} ms. Server memory ${memoryMb} MB, ${Math.round(stats.waitingBytes / 1024)} KB waiting.`)
  }

  for (let i = 0; i < readers; i += 100) await Promise.all(Array.from({ length: Math.min(100, readers - i) }, () => open(main)))
  await measure(`${readers} readers`)
  const jam = await Promise.all(Array.from({ length: stuck }, () => open(main, flood)))
  for (const ws of jam) ws.pause()
  await ask({ fill: stuck })
  await measure(`${readers} readers and ${stuck} stuck clients`)
  server.kill()
  process.exit(0)
}
