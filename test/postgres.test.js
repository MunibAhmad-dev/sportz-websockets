import assert from 'node:assert/strict'
import { test } from 'node:test'
import pg from 'pg'
import { comment, connect, numbers, serve, teams, until } from './helpers.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const options = { skip: !databaseUrl && 'set TEST_DATABASE_URL to run these' }

test('two servers share one match', options, async t => {
  const [a, b] = [await serve(t, { databaseUrl }), await serve(t, { databaseUrl })]
  const { id } = await a.store.createMatch(teams)
  const client = await connect(t, b)
  client.send({ type: 'subscribe', match: id })
  await client.got('subscribed')
  // Both servers write at the same moment; the log still has every number once.
  await Promise.all(numbers(1, 40).map(n => (n % 2 ? a : b).store.addEvent(id, comment(`line ${n}`))))
  await client.got('event', 40)
  assert.deepEqual(client.events().map(e => e.seq), numbers(1, 40))
  assert.deepEqual((await a.store.eventsAfter(id, 0, 100)).map(e => e.text), client.events().map(e => e.text))
})

test('a refused event leaves nothing behind', options, async t => {
  const server = await serve(t, { databaseUrl }), { id } = await server.store.createMatch(teams)
  await assert.rejects(server.store.addEvent(id, { kind: 'goal', team: 'home', minute: 1, text: 'GOAL!' }), { code: 'not_now' })
  await assert.rejects(server.store.addEvent(2 ** 31 - 1, comment('x')), { code: 'no_such_match' })
  assert.equal((await server.store.match(id)).seq, 0)
  assert.deepEqual(await server.store.eventsAfter(id, 0, 10), [])
})

test('events announced while the connection to Postgres was lost still arrive', options, async t => {
  const [a, b] = [await serve(t, { databaseUrl }), await serve(t, { databaseUrl })]
  const { id } = await a.store.createMatch(teams)
  const client = await connect(t, b)
  client.send({ type: 'subscribe', match: id })
  await client.got('subscribed')

  const admin = new pg.Client({ connectionString: databaseUrl })
  await admin.connect()
  t.after(() => admin.end())
  const { rowCount } = await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'sportz listener' and datname = current_database()`)
  assert.ok(rowCount >= 2)
  for (const n of numbers(1, 5)) await a.store.addEvent(id, comment(`line ${n}`)).catch(() => a.store.addEvent(id, comment(`line ${n}`)))
  await until(() => client.events().length === 5, 'the events to arrive')
  assert.deepEqual(client.events().map(e => e.seq), numbers(1, 5))
})

test('a goal that reaches two servers at once counts once', options, async t => {
  const [a, b] = [await serve(t, { databaseUrl }), await serve(t, { databaseUrl })]
  const { id } = await a.store.createMatch(teams)
  await a.store.addEvent(id, { kind: 'kickoff', minute: 0, text: 'off' })
  const goal = { kind: 'goal', team: 'away', minute: 5, text: 'GOAL!' }
  const answers = await Promise.all([a, b, a, b].map(server => server.store.addEvent(id, goal, 'goal-1')))
  assert.deepEqual(answers.map(e => e.seq), [2, 2, 2, 2])
  assert.deepEqual((await b.store.match(id)).score, { home: 0, away: 1 })
  await assert.rejects(b.store.addEvent(id, { ...goal, minute: 6 }, 'goal-1'), { code: 'key_used' })
})

test('a server hears only about the matches somebody there follows', options, async t => {
  const [a, b] = [await serve(t, { databaseUrl }), await serve(t, { databaseUrl })]
  const ours = await a.store.createMatch(teams), other = await a.store.createMatch(teams)
  const heard = []
  b.store.on('event', e => heard.push([e.match, e.seq]))
  const client = await connect(t, b)
  client.send({ type: 'subscribe', match: ours.id })
  await client.got('subscribed')
  await a.store.addEvent(other.id, comment('not for us'))
  await a.store.addEvent(ours.id, comment('line 1'))
  await client.got('event')

  client.send({ type: 'unsubscribe', match: ours.id })
  await client.got('unsubscribed')
  await a.store.addEvent(ours.id, comment('line 2'))
  client.send({ type: 'subscribe', match: ours.id, after: 1 })
  await client.got('event', 2)
  await a.store.addEvent(ours.id, comment('line 3'))
  await client.got('event', 3)
  assert.deepEqual(client.events().map(e => e.seq), [1, 2, 3])
  assert.deepEqual(heard, [[ours.id, 1], [ours.id, 3]])
})
