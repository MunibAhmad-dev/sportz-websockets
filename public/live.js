/**
 * The browser's end of the line. It remembers the number of the last event it has, so whatever happens
 * to the connection, it can come back and ask for the rest.
 */
const TIMES = { firstRetryMs: 500, longestRetryMs: 15_000, checkEveryMs: 10_000, answerWithinMs: 5_000 }

export class LiveLine {
  #url; #on; #times
  #ws = null
  #match = null
  #seq = null         // last event we have, or null to start from now
  #tries = 0
  #retry = null
  #waiting = false    // between two tries
  #check = null
  #silence = null
  #cut = false

  constructor(url, on, times = {}) {
    this.#url = url
    this.#times = { ...TIMES, ...times } // tests make things happen quickly
    this.#on = on     // { status(name, detail), subscribed(match, missed), event(event), snapshot(match, missed), error(error) }
  }

  get seq() { return this.#seq }

  follow(match, after = null) {
    if (this.#match !== null && this.#match !== match) this.#send({ type: 'unsubscribe', match: this.#match })
    this.#match = match
    this.#seq = after
    if (this.#ws?.readyState === WebSocket.OPEN) this.#subscribe()
    else if (!this.#ws && !this.#cut) this.#connect()
  }

  /** Pulls the plug, and keeps it out until restore(). */
  cut() {
    this.#cut = true
    this.#waiting = false
    clearTimeout(this.#retry)
    this.#hangUp()
    this.#on.status('cut')
  }

  restore() {
    if (!this.#cut) return
    this.#cut = false
    this.#tries = 0
    this.#connect()
  }

  /** Skips the rest of the wait. For when the page knows better, like a phone that has signal again. */
  hurry() {
    if (this.#waiting) this.#connect()
  }

  #connect() {
    this.#waiting = false
    clearTimeout(this.#retry) // follow() may have been quicker than the planned retry
    this.#on.status('connecting')
    const ws = this.#ws = new WebSocket(this.#url)
    ws.onopen = () => {
      this.#subscribe()
      this.#check = setInterval(() => this.#askForLife(), this.#times.checkEveryMs)
    }
    ws.onmessage = ({ data }) => {
      clearTimeout(this.#silence)
      this.#silence = null
      this.#receive(JSON.parse(data))
    }
    ws.onclose = () => this.#lost()
  }

  #subscribe() {
    if (this.#match === null) return
    this.#send({ type: 'subscribe', match: this.#match, ...(this.#seq !== null && { after: this.#seq }) })
  }

  #send(message) {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(message))
  }

  #receive(message) {
    switch (message.type) {
      case 'subscribed': {
        const { match } = message
        if (match.id !== this.#match) return // an answer about the match before this one
        const missed = this.#seq === null ? 0 : Math.max(0, match.seq - this.#seq)
        if (this.#seq === null || this.#seq > match.seq) this.#seq = match.seq
        this.#tries = 0 // only now: a server in trouble may accept the line and hang up at once
        this.#on.status('open')
        return this.#on.subscribed(match, missed)
      }
      case 'event':
        if (message.event.match !== this.#match) return
        this.#seq = message.event.seq
        return this.#on.event(message.event)
      case 'snapshot':
        if (message.match.id !== this.#match) return
        this.#seq = message.match.seq
        return this.#on.snapshot(message.match, message.missed)
      case 'error':
        return this.#on.error(message)
    }
  }

  // A page cannot see the server's own pings, so it has to ask. A dead line can look open for minutes.
  #askForLife() {
    this.#send({ type: 'ping' })
    this.#silence ??= setTimeout(() => this.#lost(), this.#times.answerWithinMs)
  }

  #hangUp() {
    clearInterval(this.#check)
    clearTimeout(this.#silence)
    this.#silence = null
    if (!this.#ws) return
    this.#ws.onopen = this.#ws.onmessage = this.#ws.onclose = null
    this.#ws.close()
    this.#ws = null
  }

  #lost() {
    this.#hangUp()
    // A random wait, so that after a restart ten thousand pages do not all return in the same second.
    const wait = Math.random() * Math.min(this.#times.longestRetryMs, this.#times.firstRetryMs * 2 ** this.#tries++)
    this.#on.status('lost')
    this.#waiting = true
    this.#retry = setTimeout(() => this.#connect(), wait)
  }
}
