/**
 * One connection, and how far it has got in each match it follows.
 *
 * Backpressure works by not writing. Once `highWater` bytes are waiting for a client we stop, and its
 * position simply stays where it is. When the bytes are gone we carry on from there. A client that never
 * reads therefore costs the server `highWater` bytes and one number per match, and holds up nobody else.
 */
export class Client {
  #socket
  #limits
  #stats
  #positions = new Map() // channel -> number of the last event given to this client
  #full = false

  constructor(socket, limits, stats) {
    this.#socket = socket
    this.#limits = limits
    this.#stats = stats
  }

  get isOpen() { return this.#socket.readyState === this.#socket.OPEN }
  get channels() { return [...this.#positions.keys()] }

  follow(channel, seq) { this.#positions.set(channel, seq) }
  unfollow(channel) { this.#positions.delete(channel) }

  /** Answers to this client's own messages. Their number is limited by how fast it may send. */
  say(message) {
    if (this.isOpen) this.#socket.send(JSON.stringify(message))
  }

  /** Sends whatever is new, one event per match in turn so that a busy match cannot starve a quiet one. */
  wake() {
    if (this.#full || !this.isOpen) return
    for (let sent = true; sent;) {
      sent = false
      for (const [channel, seq] of this.#positions) {
        if (this.#socket.bufferedAmount >= this.#limits.highWater) {
          this.#full = true
          this.#stats.paused++
          return
        }
        const next = channel.next(seq)
        if (!next) continue
        if (next.skipped) this.#stats.snapshots++
        this.#positions.set(channel, next.seq)
        this.#socket.send(next.frame, { binary: false }, this.#written)
        this.#stats.sent++
        sent = true
      }
    }
  }

  #written = error => {
    if (error || !this.#full || this.#socket.bufferedAmount > this.#limits.lowWater) return
    this.#full = false
    this.wake()
  }
}
