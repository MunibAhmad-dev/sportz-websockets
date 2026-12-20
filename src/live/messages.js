/** Every message that can cross the socket, in both directions. */
import { Refused } from '../refused.js'

const MAX_ID = 2 ** 31 - 1
const whole = (value, min) => Number.isInteger(value) && value >= min && value <= MAX_ID

/** Reads what a client sent. Anything not listed here is refused, never guessed at. */
export function readMessage(data, isBinary) {
  if (isBinary) throw new Refused('bad_message', 'send text, not binary')
  let m
  try { m = JSON.parse(data) } catch { throw new Refused('bad_message', 'that is not JSON') }

  switch (m?.type) {
    case 'subscribe':
      if (!whole(m.match, 1)) throw new Refused('bad_message', 'match must be the number of a match')
      if (m.after !== undefined && !whole(m.after, 0)) throw new Refused('bad_message', 'after must be the number of the last event you have')
      return { type: 'subscribe', match: m.match, after: m.after }
    case 'unsubscribe':
      if (!whole(m.match, 1)) throw new Refused('bad_message', 'match must be the number of a match')
      return { type: 'unsubscribe', match: m.match }
    case 'ping':
      return { type: 'ping' }
    default:
      throw new Refused('bad_message', 'type must be subscribe, unsubscribe or ping')
  }
}

export const hello = heartbeatMs => ({ type: 'hello', heartbeatMs })
export const subscribed = match => ({ type: 'subscribed', match })
export const unsubscribed = id => ({ type: 'unsubscribed', match: id })
export const event = e => ({ type: 'event', event: e })
export const snapshot = (match, missed) => ({ type: 'snapshot', match, missed })
export const pong = () => ({ type: 'pong' })
export const error = (code, message) => ({ type: 'error', code, message })
