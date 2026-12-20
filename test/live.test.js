import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import WebSocket from 'ws'
import { networkOf } from '../src/live/network.js'
import { comment, connect, numbers, serve, teams, until } from './helpers.js'

test('a follower gets every event in order, and only from its own match', async t => {
  const server = await serve(t), { store } = server
  const ours = await store.createMatch(teams), other = await store.createMatch(teams)
  const client = await connect(t, server)
  client.send({ type: 'subscribe', match: ours.id })
  assert.equal((await client.got('subscribed')).match.home, teams.home)

  await store.addEvent(other.id, comment('not for us'))
  for (const n of numbers(1, 50)) await store.addEvent(ours.id, comment(`line ${n}`))
  await client.got('event', 50)
  assert.deepEqual(client.events().map(e => e.seq), numbers(1, 50))
  assert.ok(client.events().every(e => e.match === ours.id))

  client.send({ type: 'unsubscribe', match: ours.id })
  await client.got('unsubscribed')
  assert.equal(server.live.stats().matches, 0, 'a match nobody follows is let go')
})

test('a client that was away gets exactly what it missed', async t => {
  const server = await serve(t), { store } = server
  const { id } = await store.createMatch(teams)
  const first = await connect(t, server)
  first.send({ type: 'subscribe', match: id })
  await first.got('subscribed')
  for (const n of numbers(1, 3)) await store.addEvent(id, comment(`line ${n}`))
  await first.got('event', 3)
  first.ws.terminate()
  for (const n of numbers(4, 9)) await store.addEvent(id, comment(`line ${n}`))

  const again = await connect(t, server)
  again.send({ type: 'subscribe', match: id, after: 3 })
  await again.got('event', 6)
  await store.addEvent(id, comment('line 10'))
  await again.got('event', 7)
  assert.deepEqual(again.events().map(e => e.seq), numbers(4, 10))
})

test('a client that was away too long gets the score instead of old news', async t => {
  const server = await serve(t, { limits: { keepEvents: 5 } }), { store } = server
  const { id } = await store.createMatch(teams)
  await store.addEvent(id, { kind: 'kickoff', minute: 0, text: 'off' })
  await store.addEvent(id, { kind: 'goal', team: 'away', minute: 1, text: 'GOAL!' })
  for (const n of numbers(3, 20)) await store.addEvent(id, comment(`line ${n}`))

  const client = await connect(t, server)
  client.send({ type: 'subscribe', match: id, after: 1 })
  const { match, missed } = await client.got('snapshot')
  assert.deepEqual([match.score, match.seq, missed], [{ home: 0, away: 1 }, 20, 19])
  await store.addEvent(id, comment('line 21'))
  assert.equal((await client.got('event')).event.seq, 21)
})

test('a client that stops reading is not written to, and slows nobody down', async t => {
  const limits = { highWater: 16 * 1024, lowWater: 4 * 1024, keepEvents: 50 }
  const server = await serve(t, { limits }), { store } = server
  const { id } = await store.createMatch(teams)
  const quick = await connect(t, server), stuck = await connect(t, server)
  for (const client of [quick, stuck]) {
    client.send({ type: 'subscribe', match: id })
    await client.got('subscribed')
  }

  stuck.ws.pause()
  let sent = 0
  const text = 'x'.repeat(280)
  while (!server.live.stats().paused || sent < 2000) { // the operating system swallows the first megabytes
    for (let i = 0; i < 20; i++) await store.addEvent(id, comment(text))
    sent += 20
    await until(() => quick.events().length === sent, `event ${sent}`)
    assert.ok(sent < 100_000, 'the stuck client never filled up')
  }
  const { waitingBytes } = server.live.stats()
  assert.ok(waitingBytes < limits.highWater + 1024, `${waitingBytes} bytes are waiting`)
  for (let i = 0; i < 200; i++) await store.addEvent(id, comment(text)) // more than is kept
  sent += 200

  stuck.ws.resume()
  const snapshot = await stuck.got('snapshot')
  const before = stuck.inbox.slice(0, stuck.inbox.indexOf(snapshot)).filter(m => m.type === 'event').length
  assert.deepEqual(stuck.events().slice(0, before).map(e => e.seq), numbers(1, before))
  assert.equal(before + snapshot.missed, snapshot.match.seq, 'it is told exactly how much it missed')
  await store.addEvent(id, comment('back to normal'))
  await until(() => stuck.events().at(-1)?.text === 'back to normal', 'the stuck client to be live again')
  assert.equal(stuck.events().at(-1).seq, sent + 1)
})

test('a client that stops answering is cut off, a quiet one is not', async t => {
  const server = await serve(t, { limits: { heartbeatMs: 60 } })
  const quiet = await connect(t, server), dead = await connect(t, server, { autoPong: false })
  assert.equal((await dead.closed).code, 1006)
  await wait(300)
  assert.equal(quiet.ws.readyState, WebSocket.OPEN)
  assert.deepEqual([server.live.stats().cutOff, server.live.stats().connections], [1, 1])
})

test('messages are handled in the order they were sent', async t => {
  const server = await serve(t), { id } = await server.store.createMatch(teams)
  const client = await connect(t, server)
  client.send({ type: 'subscribe', match: id })
  client.send({ type: 'unsubscribe', match: id })
  client.send({ type: 'ping' })
  await client.got('pong')
  assert.deepEqual(client.inbox.map(m => m.type), ['hello', 'subscribed', 'unsubscribed', 'pong'])
})

test('nonsense gets a clear answer, and too much of it the door', async t => {
  const server = await serve(t), client = await connect(t, server)
  const nonsense = ['{', 'null', '[]', '"hi"', '{"type":"constructor"}', '{"type":"subscribe"}', '{"type":"subscribe","match":"1"}', '{"type":"subscribe","match":1,"after":-1}', '{"type":"unsubscribe","match":7}']
  for (const text of nonsense) client.send(text)
  await client.got('error', nonsense.length)
  assert.equal(client.ws.readyState, WebSocket.OPEN)
  client.send({ type: 'subscribe', match: 999 })
  assert.equal((await client.closed).code, 1008)
  assert.equal(client.inbox.at(-1).code, 'no_such_match')
})

test('one client cannot flood, send huge messages or follow everything', async t => {
  const server = await serve(t, { limits: { messageBurst: 3, messagesPerSecond: 1, maxSubscriptions: 1 } })
  const a = await server.store.createMatch(teams), b = await server.store.createMatch(teams)
  const greedy = await connect(t, server)
  greedy.send({ type: 'subscribe', match: a.id })
  greedy.send({ type: 'subscribe', match: b.id })
  greedy.send({ type: 'ping' })
  greedy.send({ type: 'ping' })
  await greedy.got('pong')
  await greedy.got('error', 2)
  assert.deepEqual(greedy.inbox.filter(m => m.type === 'error').map(m => m.code).sort(), ['slow_down', 'too_many'])

  const huge = await connect(t, server)
  huge.send('x'.repeat(2000))
  assert.equal((await huge.closed).code, 1009)
})

test('other websites, wrong paths and crowds are refused before they get a socket', async t => {
  const server = await serve(t, { allowedOrigins: ['https://friend.example'], limits: { maxPerAddress: 2 } })
  const attempt = (path, origin) => new Promise(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}${path}`, { origin })
    t.after(() => ws.terminate())
    ws.on('open', () => resolve(101))
    ws.on('unexpected-response', (req, res) => { resolve(res.statusCode); req.destroy() })
    ws.on('error', () => {})
  })
  assert.equal(await attempt('/live', 'https://evil.example'), 403)
  assert.equal(await attempt('/live', 'null'), 403)
  assert.equal(await attempt('/elsewhere'), 404)
  assert.equal(await attempt('/live', 'https://friend.example'), 101)
  assert.equal(await attempt('/live', `http://127.0.0.1:${server.port}`), 101)
  assert.equal(await attempt('/live'), 429)
})

test('closing the server asks clients to come back', async t => {
  const server = await serve(t), client = await connect(t, server)
  server.live.close()
  assert.deepEqual(await client.closed, { code: 1012, reason: 'restarting' })
})

test('addresses of one IPv6 network are counted together', async t => {
  for (const [address, network] of [
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:aaaa::1', '2001:db8:1:2::/64'],
    ['2001:0db8:0001:0002:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['64:ff9b::192.0.2.1', '64:ff9b:0:0::/64'],
    ['1:2:3:4:5:6:192.0.2.1', '1:2:3:4::/64'],
    ['::1', '0:0:0:0::/64'],
  ]) assert.equal(networkOf(address), network)

  const server = await serve(t, { trustProxy: true, limits: { maxPerAddress: 2 } })
  const from = address => new Promise(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/live`, { headers: { 'x-forwarded-for': address } })
    t.after(() => ws.terminate())
    ws.on('open', () => resolve(101))
    ws.on('unexpected-response', (req, res) => { resolve(res.statusCode); req.destroy() })
    ws.on('error', () => {})
  })
  assert.deepEqual([await from('2001:db8::1'), await from('2001:db8::2'), await from('2001:db8::3'), await from('2001:db8:0:1::1')], [101, 101, 429, 101])
})
