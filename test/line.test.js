/** The browser's side of the line (public/live.js), with a tunnel in between that the tests can cut. */
import assert from 'node:assert/strict'
import { connect as dial, createServer } from 'node:net'
import { test } from 'node:test'
import { WebSocketServer } from 'ws'
import { LiveLine } from '../public/live.js'
import { comment, numbers, serve, teams, until } from './helpers.js'

const quick = { firstRetryMs: 20, longestRetryMs: 40 }

/** Passes bytes on to the server. Can be cut, or left open with nothing coming through. */
async function tunnel(t, server) {
  const ends = new Set()
  const state = { dialled: 0, blocked: false }
  const entrance = createServer(near => {
    state.dialled++
    if (state.blocked) return near.destroy()
    const far = dial(server.port, '127.0.0.1')
    for (const end of [near, far]) {
      ends.add(end)
      end.on('error', () => {})
      end.on('close', () => { ends.delete(end); near.destroy(); far.destroy() })
    }
    near.pipe(far).pipe(near)
  })
  await new Promise(resolve => entrance.listen(0, '127.0.0.1', resolve))
  const cut = () => { for (const end of ends) end.destroy() }
  t.after(() => { cut(); entrance.close() })
  return Object.assign(state, {
    url: `ws://127.0.0.1:${entrance.address().port}/live`,
    cut,
    silence() { for (const end of ends) { end.unpipe(); end.resume() } },
  })
}

/** A page that writes down everything its line tells it. */
function page(t, url, times = quick) {
  const heard = []
  const on = Object.fromEntries(['status', 'subscribed', 'event', 'snapshot', 'error'].map(name => [name, (...args) => heard.push([name, ...args])]))
  const line = new LiveLine(url, on, times)
  t.after(() => line.cut())
  const all = name => heard.filter(h => h[0] === name)
  return {
    line, heard, all,
    seqs: () => all('event').map(([, e]) => e.seq),
    got: (name, count = 1) => until(() => all(name)[count - 1], `${count} x ${name}`),
    was: status => until(() => all('status').some(h => h[1] === status), `the line to be ${status}`),
  }
}

test('a page whose line breaks comes back by itself and gets every line once', async t => {
  const server = await serve(t), { store } = server, way = await tunnel(t, server)
  const { id } = await store.createMatch(teams)
  const { line, got, seqs, was } = page(t, way.url)
  line.follow(id)
  await got('subscribed')
  for (const n of numbers(1, 3)) await store.addEvent(id, comment(`line ${n}`))
  await got('event', 3)

  way.blocked = true
  way.cut()
  await was('lost')
  for (const n of numbers(4, 8)) await store.addEvent(id, comment(`line ${n}`))
  way.blocked = false
  const [, , missed] = await got('subscribed', 2)
  assert.equal(missed, 5)
  await got('event', 8)
  await store.addEvent(id, comment('line 9'))
  await got('event', 9)
  assert.deepEqual(seqs(), numbers(1, 9))
})

test('a line that is open but dead is noticed', async t => {
  const server = await serve(t, { limits: { shutdownMs: 50 } }), { store } = server, way = await tunnel(t, server)
  const { id } = await store.createMatch(teams)
  const { line, got, seqs } = page(t, way.url, { ...quick, checkEveryMs: 50, answerWithinMs: 50 })
  line.follow(id)
  await got('subscribed')
  way.silence() // no goodbye: the socket still looks open
  await store.addEvent(id, comment('line 1'))
  await got('event')
  assert.deepEqual(seqs(), [1])
})

test('a page that pulls the plug stays away until it is told to return', async t => {
  const server = await serve(t), { store } = server, way = await tunnel(t, server)
  const { id } = await store.createMatch(teams)
  const { line, got, seqs } = page(t, way.url)
  line.follow(id)
  await got('subscribed')
  line.cut()
  await store.addEvent(id, comment('line 1'))
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.deepEqual([way.dialled, seqs()], [1, []])
  line.restore()
  await got('event')
  assert.deepEqual(seqs(), [1])
})

test('a page that was away too long is given the score', async t => {
  const server = await serve(t, { limits: { keepEvents: 5 } }), { store } = server
  const { id } = await store.createMatch(teams)
  for (const n of numbers(1, 20)) await store.addEvent(id, comment(`line ${n}`))
  const { line, got } = page(t, `ws://127.0.0.1:${server.port}/live`)
  line.follow(id, 2)
  const [, match, missed] = await got('snapshot')
  assert.deepEqual([match.seq, missed, line.seq], [20, 18, 20])
})

test('choosing another match while waiting to reconnect does not open a second line', async t => {
  const server = await serve(t), { store } = server, way = await tunnel(t, server)
  const a = await store.createMatch(teams), b = await store.createMatch(teams)
  const { line, got, seqs, was } = page(t, way.url, { firstRetryMs: 200, longestRetryMs: 200 })
  line.follow(a.id)
  await got('subscribed')
  way.cut()
  await was('lost')
  line.follow(b.id)
  await got('subscribed', 2)
  await new Promise(resolve => setTimeout(resolve, 300)) // the planned retry would have happened by now
  await store.addEvent(b.id, comment('line 1'))
  await got('event')
  assert.deepEqual([server.live.stats().connections, way.dialled, seqs()], [1, 2, [1]])
})

test('a late answer about the previous match is ignored', async t => {
  const server = await serve(t), { store } = server
  const a = await store.createMatch(teams), b = await store.createMatch(teams)
  for (const n of numbers(1, 9)) await store.addEvent(a.id, comment(`line ${n}`))
  const { line, got, all } = page(t, `ws://127.0.0.1:${server.port}/live`)
  line.follow(b.id)
  await got('subscribed')
  line.follow(a.id)
  line.follow(b.id) // changed their mind before the answer came
  await until(() => all('subscribed').some(([, match], i) => i && match.id === b.id), 'the second answer')
  assert.deepEqual(all('subscribed').map(([, match]) => match.id), [b.id, b.id])
  await store.addEvent(b.id, comment('line 1'))
  await got('event')
  assert.equal(line.seq, 1)
})

test('a server that hangs up straight away is called less and less often', async t => {
  let calls = 0
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  server.on('connection', ws => { calls++; ws.close(1013, 'try again later') })
  await new Promise(resolve => server.once('listening', resolve))
  t.after(() => server.close())
  t.mock.method(Math, 'random', () => 1) // always the longest wait
  const { line } = page(t, `ws://127.0.0.1:${server.address().port}`, { firstRetryMs: 10, longestRetryMs: 10_000 })
  line.follow(1)
  await new Promise(resolve => setTimeout(resolve, 800))
  assert.ok(calls >= 2 && calls <= 8, `called ${calls} times`) // 10, 20, 40 ... 320 ms apart
})

test('a page that hears the network is back does not sit out the wait', async t => {
  const server = await serve(t), { store } = server, way = await tunnel(t, server)
  const { id } = await store.createMatch(teams)
  t.mock.method(Math, 'random', () => 1)
  const { line, got, was } = page(t, way.url, { firstRetryMs: 60_000, longestRetryMs: 60_000 })
  line.follow(id)
  line.hurry() // nothing to hurry: the first call is already on its way
  await got('subscribed')
  line.hurry()
  assert.equal(way.dialled, 1)
  way.cut()
  await was('lost')
  line.hurry()
  await got('subscribed', 2)
  assert.equal(way.dialled, 2)
  line.cut()
  line.hurry()
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(way.dialled, 2, 'a line that was cut on purpose stays cut')
})
