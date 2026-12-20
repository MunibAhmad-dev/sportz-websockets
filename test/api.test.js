import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connect, serve, teams } from './helpers.js'

const call = (server, path, { token, body, key } = {}) => fetch(`http://127.0.0.1:${server.port}${path}`, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...(key && { 'idempotency-key': key }), ...(token && { authorization: `Bearer ${token}` }) },
  body: typeof body === 'string' ? body : JSON.stringify(body),
})

test('an editor posts a goal and a follower sees it', async t => {
  const server = await serve(t), token = 'test-token'
  const match = await (await call(server, '/api/matches', { token, body: teams })).json()
  const client = await connect(t, server)
  client.send({ type: 'subscribe', match: match.id })
  await client.got('subscribed')

  const path = `/api/matches/${match.id}/events`
  assert.equal((await call(server, path, { token, body: { kind: 'kickoff', minute: 0, text: 'Off we go' } })).status, 201)
  assert.equal((await call(server, path, { token, body: { kind: 'goal', team: 'home', minute: 3, text: 'GOAL!' } })).status, 201)
  const { event } = await client.got('event', 2)
  assert.deepEqual([event.kind, event.score], ['goal', { home: 1, away: 0 }])

  assert.deepEqual((await (await call(server, path + '?after=1&limit=10')).json()).map(e => e.seq), [2])
  assert.equal((await (await call(server, '/api/matches')).json())[0].score.home, 1)
})

test('only editors can write', async t => {
  const server = await serve(t)
  assert.equal((await call(server, '/api/matches', { body: teams })).status, 401)
  assert.equal((await call(server, '/api/matches', { token: 'wrong', body: teams })).status, 401)
  const readOnly = await serve(t, { editorToken: null })
  assert.equal((await call(readOnly, '/api/matches', { token: 'null', body: teams })).status, 403)
})

test('bad requests get a clear answer', async t => {
  const server = await serve(t), token = 'test-token'
  const { id } = await server.store.createMatch(teams)
  const status = async (...args) => (await call(server, ...args)).status
  assert.equal(await status('/api/matches/abc'), 400)
  assert.equal(await status('/api/matches/99'), 404)
  assert.equal(await status(`/api/matches/${id}/events?limit=9999`), 400)
  assert.equal(await status('/api/matches', { token, body: '{' }), 400)
  assert.equal(await status(`/api/matches/${id}/events`, { token, body: { kind: 'goal', team: 'home', minute: 1, text: 'GOAL!' } }), 409)
  assert.equal(await status('/api/nothing'), 404)
})

test('the health check tells the truth about the store', async t => {
  const server = await serve(t)
  const healthy = await call(server, '/api/health')
  assert.deepEqual([healthy.status, (await healthy.json()).ok], [200, true])

  t.mock.method(console, 'error', () => {})
  t.mock.method(server.store, 'check', async () => { throw new Error('gone') })
  const sick = await call(server, '/api/health')
  assert.deepEqual([sick.status, (await sick.json()).ok], [503, false])
})

test('a goal that is sent twice counts once', async t => {
  const server = await serve(t), token = 'test-token'
  const { id } = await server.store.createMatch(teams), path = `/api/matches/${id}/events`
  const goal = { kind: 'goal', team: 'home', minute: 3, text: 'GOAL!' }
  await call(server, path, { token, body: { kind: 'kickoff', minute: 0, text: 'Off we go' } })
  const answers = await Promise.all([1, 2, 3].map(async () => (await call(server, path, { token, key: 'goal-1', body: goal })).json()))
  assert.deepEqual(answers.map(e => e.seq), [2, 2, 2])
  assert.deepEqual((await server.store.match(id)).score, { home: 1, away: 0 })

  assert.equal((await call(server, path, { token, key: 'goal-1', body: { ...goal, minute: 4 } })).status, 409)
  assert.equal((await call(server, path, { token, key: 'with space', body: goal })).status, 400)
  assert.equal((await (await call(server, path, { token, key: 'goal-2', body: goal })).json()).score.home, 2)
})
