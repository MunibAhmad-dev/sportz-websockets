import { Refused } from '../refused.js'
import { Channel } from './channel.js'
import * as messages from './messages.js'

/** Connects clients to the matches they follow. A match is only held in memory while somebody follows it. */
export class Hub {
  #store
  #limits
  #channels = new Map()

  constructor(store, limits) {
    this.#store = store
    this.#limits = limits
    store.on('event', e => this.#channels.get(e.match)?.accept(e))
    store.on('gap', () => { for (const channel of this.#channels.values()) channel.catchUp() })
  }

  get size() { return this.#channels.size }

  async follow(client, id, after) {
    const known = client.channels.some(c => c.id === id)
    if (!known && client.channels.length >= this.#limits.maxSubscriptions) throw new Refused('too_many', `you can follow ${this.#limits.maxSubscriptions} matches at a time`)

    let channel = this.#channels.get(id)
    if (!channel) this.#channels.set(id, channel = new Channel(id, this.#store, this.#limits.keepEvents))
    channel.followers.add(client) // before the wait, so that nobody closes the channel meanwhile
    try {
      await channel.ready
    } catch (error) {
      this.#release(client, channel)
      throw error
    }
    if (!client.isOpen) return this.#release(client, channel)

    // A number we have not reached yet comes from before a restart that forgot it. Start that client from now.
    const { seq } = channel.match
    client.say(messages.subscribed(channel.match))
    client.follow(channel, after === undefined || after > seq ? seq : after)
    client.wake()
  }

  leave(client, id) {
    const channel = client.channels.find(c => c.id === id)
    if (!channel) throw new Refused('not_following', `you do not follow match ${id}`)
    this.#release(client, channel)
    client.say(messages.unsubscribed(id))
  }

  drop(client) {
    for (const channel of client.channels) this.#release(client, channel)
  }

  #release(client, channel) {
    client.unfollow(channel)
    channel.followers.delete(client)
    if (channel.followers.size || this.#channels.get(channel.id) !== channel) return
    this.#channels.delete(channel.id)
    this.#store.unfollow(channel.id)
  }
}
