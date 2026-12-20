import WebSocket from 'ws'
import { startServer } from '../src/server.js'

/** A real server on a free port, closed when the test ends. */
export async function serve(t, options = {}) {
  const server = await startServer({ port: 0, databaseUrl: null, editorToken: 'test-token', ...options })
  t.after(() => server.close())
  return server
}

/** A real client that remembers what it received. */
export async function connect(t, server, options) {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/live`, options)
  const inbox = []
  ws.on('message', data => inbox.push(JSON.parse(data)))
  ws.on('error', () => {})
  const closed = new Promise(resolve => ws.once('close', (code, reason) => resolve({ code, reason: String(reason) })))
  t.after(() => ws.terminate())
  const client = {
    ws, inbox, closed,
    send: message => ws.send(typeof message === 'string' ? message : JSON.stringify(message)),
    events: () => inbox.filter(m => m.type === 'event').map(m => m.event),
    got: (type, count = 1) => until(() => inbox.filter(m => m.type === type).length >= count && inbox.filter(m => m.type === type)[count - 1], `${count} x ${type}`),
  }
  await client.got('hello')
  return client
}

export async function until(check, what, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const result = await check()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error(`waited ${ms} ms for ${what}`)
}

export const teams = { home: 'Margalla Rovers', away: 'Clifton United' }
export const comment = (text, minute = 1) => ({ kind: 'comment', minute, text })
export const numbers = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
