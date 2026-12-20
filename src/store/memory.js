import { EventEmitter } from 'node:events'
import { newMatch, play, sameAgain } from '../match.js'
import { Refused } from '../refused.js'

/** Keeps the latest matches in memory. Good for the demo and for tests; a restart forgets everything. */
export class MemoryStore extends EventEmitter {
  #matches = new Map() // id -> { match, log, keys }
  #lastId = 0

  constructor({ maxMatches = 50 } = {}) {
    super()
    this.maxMatches = maxMatches
  }

  async open() {}
  async close() {}
  async check() {}
  async follow() {}
  unfollow() {}

  #find(id) {
    const found = this.#matches.get(id)
    if (!found) throw new Refused('no_such_match', `there is no match ${id}`, 404)
    return found
  }

  async matches() {
    return [...this.#matches.values()].map(m => m.match).reverse()
  }

  async match(id) {
    return this.#find(id).match
  }

  async createMatch(teams) {
    const match = newMatch(++this.#lastId, teams)
    this.#matches.set(match.id, { match, log: [], keys: new Map() })
    if (this.#matches.size > this.maxMatches) this.#matches.delete(this.#matches.keys().next().value)
    return match
  }

  async addEvent(id, input, key = null) {
    const kept = this.#find(id)
    if (kept.keys.has(key)) return sameAgain(kept.keys.get(key), input)
    const { match, event } = play(kept.match, input)
    kept.match = match
    kept.log.push(event)
    if (key !== null) kept.keys.set(key, event)
    this.emit('event', event)
    return event
  }

  async eventsAfter(id, seq, limit) {
    return this.#find(id).log.slice(seq, seq + limit) // event number n sits at n - 1
  }
}
