import * as messages from './messages.js'

const PAGE = 500

/**
 * One match that somebody is following: its latest events, numbered and ready to send.
 *
 * Nothing is queued per client here. A client only remembers the number of the last event it was given
 * and asks for the next one when its connection has room (see client.js).
 */
export class Channel {
  #store
  #keep
  #recent = [] // [{ seq, frame }], numbers without gaps
  #work        // everything that changes the channel runs in this chain, one at a time

  constructor(id, store, keep) {
    this.id = id
    this.match = null
    this.followers = new Set()
    this.#store = store
    this.#keep = keep
    this.ready = this.#load()
    this.#work = this.ready.catch(() => {})
  }

  async #load() {
    await this.#store.follow(this.id)
    const match = await this.#store.match(this.id)
    const events = await this.#store.eventsAfter(this.id, Math.max(0, match.seq - this.#keep), this.#keep)
    this.match = match
    for (const e of events) this.#append(e)
  }

  /** Takes an event from the store. It may arrive twice, or after one that was lost. Neither reaches a client. */
  accept(event) {
    return this.#then(async () => {
      if (event.seq > this.match.seq + 1) await this.#readMissing()
      if (event.seq === this.match.seq + 1) this.#append(event)
    })
  }

  /** Asks the store whether something was missed. */
  catchUp() {
    return this.#then(() => this.#readMissing())
  }

  #then(step) {
    this.#work = this.#work.then(async () => {
      if (!this.match) return // it never loaded
      const before = this.match.seq
      await step()
      if (this.match.seq > before) for (const client of this.followers) client.wake()
    }).catch(error => console.error(`match ${this.id}:`, error.message))
    return this.#work
  }

  async #readMissing() {
    for (;;) {
      const events = await this.#store.eventsAfter(this.id, this.match.seq, PAGE)
      for (const e of events) this.#append(e)
      if (events.length < PAGE) return
    }
  }

  #append(event) {
    // Turned into bytes once, however many clients will get it.
    this.#recent.push({ seq: event.seq, frame: Buffer.from(JSON.stringify(messages.event(event))) })
    if (this.#recent.length > this.#keep) this.#recent.shift()
    if (event.seq > this.match.seq) this.match = { ...this.match, seq: event.seq, score: event.score, minute: event.minute, status: event.status }
  }

  /** What to send to a client that has everything up to `seq`: the next event, or null if it has them all. */
  next(seq) {
    if (seq >= this.match.seq) return null
    const oldest = this.#recent[0].seq
    if (seq >= oldest - 1) return this.#recent[seq - oldest + 1]
    // The next event is no longer kept. Old news is worth less than the score right now.
    return { seq: this.match.seq, frame: Buffer.from(JSON.stringify(messages.snapshot(this.match, this.match.seq - seq))), skipped: true }
  }
}
