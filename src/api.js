import { createHash, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { readEvent, readKey, readMatch } from './match.js'
import { Refused } from './refused.js'

const at = path => fileURLToPath(new URL(path, import.meta.url))
const digest = text => createHash('sha256').update(text).digest()

/** Plain HTTP: the list of matches, older events, and the editor's side. */
export function createApi({ store, editorToken, liveStats }) {
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '4kb' }))

  const number = (value, name, { min, max, otherwise }) => {
    if (value === undefined && otherwise !== undefined) return otherwise
    const n = /^\d{1,10}$/.test(value) ? Number(value) : NaN
    if (!(n >= min && n <= max)) throw new Refused('bad_request', `${name} must be a whole number from ${min} to ${max}`)
    return n
  }
  const matchId = req => number(req.params.id, 'match', { min: 1, max: 2 ** 31 - 1 })

  const editorsOnly = (req, res, next) => {
    const given = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
    if (!editorToken) throw new Refused('read_only', 'this server has no EDITOR_TOKEN, so nobody can write to it', 403)
    if (!given || !timingSafeEqual(digest(given), digest(editorToken))) throw new Refused('not_an_editor', 'send the editor token as "Authorization: Bearer ..."', 401)
    next()
  }

  app.get('/api/health', async (req, res) => {
    const ok = await store.check().then(() => true, error => { console.error('health:', error.message); return false })
    res.status(ok ? 200 : 503).json({ ok, uptime: Math.round(process.uptime()), memoryMb: Math.round(process.memoryUsage().rss / 1e6), live: liveStats() })
  })
  app.get('/api/matches', async (req, res) => res.json(await store.matches()))
  app.get('/api/matches/:id', async (req, res) => res.json(await store.match(matchId(req))))
  app.get('/api/matches/:id/events', async (req, res) => {
    const after = number(req.query.after, 'after', { min: 0, max: 2 ** 31 - 1, otherwise: 0 })
    const limit = number(req.query.limit, 'limit', { min: 1, max: 200, otherwise: 100 })
    res.json(await store.eventsAfter(matchId(req), after, limit))
  })
  app.post('/api/matches', editorsOnly, async (req, res) => res.status(201).json(await store.createMatch(readMatch(req.body))))
  app.post('/api/matches/:id/events', editorsOnly, async (req, res) => res.status(201).json(await store.addEvent(matchId(req), readEvent(req.body), readKey(req.headers['idempotency-key']))))

  app.use('/font', express.static(at('../node_modules/@fontsource/vt323/files'), { maxAge: '30d', index: false }))
  app.use(express.static(at('../public')))
  app.use((req, res, next) => next(new Refused('not_found', 'there is nothing here', 404)))

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    if (error instanceof Refused) return res.status(error.status).json({ error: error.code, message: error.message })
    if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: 'bad_request', message: 'that request could not be read' })
    console.error('api:', error)
    res.status(500).json({ error: 'server_error', message: 'something went wrong on our side' })
  })
  return app
}
