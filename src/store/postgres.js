import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { play, sameAgain } from '../match.js'
import { Refused } from '../refused.js'

const CHANNEL = 'sportz_events'
const toMatch = r => ({ id: r.id, home: r.home, away: r.away, score: { home: r.home_score, away: r.away_score }, minute: r.minute, status: r.status, seq: r.seq })
const toEvent = r => ({ match: r.match_id, seq: r.seq, kind: r.kind, team: r.team, minute: r.minute, text: r.text, score: { home: r.home_score, away: r.away_score }, status: r.status, at: r.at.toISOString() })

/**
 * Keeps matches in Postgres and lets several servers share them. Whichever server takes an event,
 * NOTIFY tells every server about it, this one included, so all of them broadcast the same way.
 */
export class PostgresStore extends EventEmitter {
  #url
  #pool
  #listener = null
  #closed = false
  #retry = null

  constructor(url) {
    super()
    this.#url = url
    this.#pool = new pg.Pool({ connectionString: url, max: 10 })
    this.#pool.on('error', error => console.error('postgres:', error.message))
  }

  async open() {
    const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
    await this.#transaction(async db => {
      await db.query(`select pg_advisory_xact_lock(hashtext('sportz schema'))`) // two servers may start at once
      await db.query(schema)
    })
    await this.#listen()
  }

  async close() {
    this.#closed = true
    clearTimeout(this.#retry)
    await this.#listener?.end().catch(() => {})
    await this.#pool.end()
  }

  async #listen() {
    const client = new pg.Client({ connectionString: this.#url, keepAlive: true })
    let lost = false
    const onLost = () => {
      if (lost || this.#closed) return
      lost = true
      client.end().catch(() => {})
      this.#retry = setTimeout(() => this.#listenAgain(), 1000)
    }
    client.on('error', onLost)
    client.on('end', onLost)
    client.on('notification', n => this.emit('event', JSON.parse(n.payload)))
    this.#listener = client
    try {
      await client.connect()
      await client.query(`listen ${CHANNEL}`)
    } catch (error) {
      onLost()
      throw error
    }
  }

  async #listenAgain() {
    try {
      await this.#listen()
      this.emit('gap') // what was announced while we were away is gone, so everyone must look again
    } catch (error) {
      console.error('postgres: still no connection:', error.message) // #listen has planned the next try
    }
  }

  async #transaction(work) {
    const db = await this.#pool.connect()
    try {
      await db.query('begin')
      const result = await work(db)
      await db.query('commit')
      return result
    } catch (error) {
      await db.query('rollback').catch(() => {})
      throw error
    } finally {
      db.release()
    }
  }

  /** Fails when the database does not answer in time. */
  async check() {
    let timer
    const tooSlow = new Promise((_, reject) => { timer = setTimeout(reject, 2000, new Error('no answer from Postgres')) })
    try {
      await Promise.race([this.#pool.query('select 1'), tooSlow])
    } finally {
      clearTimeout(timer)
    }
  }

  async matches() {
    const { rows } = await this.#pool.query('select * from matches order by id desc limit 50')
    return rows.map(toMatch)
  }

  async match(id) {
    const { rows } = await this.#pool.query('select * from matches where id = $1', [id])
    if (!rows.length) throw new Refused('no_such_match', `there is no match ${id}`, 404)
    return toMatch(rows[0])
  }

  async createMatch({ home, away }) {
    const { rows } = await this.#pool.query('insert into matches (home, away) values ($1, $2) returning *', [home, away])
    return toMatch(rows[0])
  }

  async addEvent(id, input, key = null) {
    return this.#transaction(async db => {
      // The row lock makes two editors take turns, so numbers have no gaps and are committed in order.
      const { rows } = await db.query('select * from matches where id = $1 for update', [id])
      if (!rows.length) throw new Refused('no_such_match', `there is no match ${id}`, 404)
      if (key !== null) { // the row lock also makes a retry wait for the request it repeats
        const { rows: [first] } = await db.query('select * from events where match_id = $1 and key = $2', [id, key])
        if (first) return sameAgain(toEvent(first), input)
      }
      const { match, event } = play(toMatch(rows[0]), input)
      const { score } = match
      await db.query(
        'update matches set home_score = $2, away_score = $3, minute = $4, status = $5, seq = $6 where id = $1',
        [id, score.home, score.away, match.minute, match.status, match.seq])
      await db.query(
        `insert into events (match_id, seq, kind, team, minute, text, home_score, away_score, status, at, key)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, event.seq, event.kind, event.team, event.minute, event.text, score.home, score.away, event.status, event.at, key])
      await db.query('select pg_notify($1, $2)', [CHANNEL, JSON.stringify(event)]) // delivered only if we commit
      return event
    })
  }

  async eventsAfter(id, seq, limit) {
    const { rows } = await this.#pool.query('select * from events where match_id = $1 and seq > $2 order by seq limit $3', [id, seq, limit])
    if (!rows.length) await this.match(id) // an unknown match is an error, an empty page is not
    return rows.map(toEvent)
  }
}
