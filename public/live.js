/**
 * The browser's end of the line. It remembers the number of the last event it has, so whatever happens
 * to the connection, it can come back and ask for the rest.
 */
const FIRST_RETRY_MS = 500, LONGEST_RETRY_MS = 15_000, CHECK_EVERY_MS = 10_000, ANSWER_WITHIN_MS = 5_000

export class LiveLine {
  #url; #on
  #ws = null
  #match = null
  #seq = null         // last event we have, or null to start from now
  #tries = 0
  #retry = null
  #check = null
  #silence = null
  #cut = false

  constructor(url, on) {
    this.#url = url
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

  #connect() {
    this.#on.status('connecting')
    const ws = this.#ws = new WebSocket(this.#url)
    ws.onopen = () => {
      this.#tries = 0
      this.#subscribe()
      this.#check = setInterval(() => this.#askForLife(), CHECK_EVERY_MS)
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
        const { match } = message, missed = this.#seq === null ? 0 : Math.max(0, match.seq - this.#seq)
        if (this.#seq === null || this.#seq > match.seq) this.#seq = match.seq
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
    this.#silence ??= setTimeout(() => this.#lost(), ANSWER_WITHIN_MS)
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
    const wait = Math.random() * Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** this.#tries++)
    this.#on.status('lost')
    this.#retry = setTimeout(() => this.#connect(), wait)
  }
}
