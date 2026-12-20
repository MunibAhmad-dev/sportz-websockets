/** The rules of a match. Pure functions: both stores use them, so they cannot disagree. */
import { Refused } from './refused.js'

const PLAYING = ['first-half', 'second-half']

// kind of event -> the states it is allowed in, and the state it leads to
const RULES = {
  'comment': {},
  'kickoff': { from: ['scheduled'], to: 'first-half' },
  'half-time': { from: ['first-half'], to: 'half-time' },
  'second-half': { from: ['half-time'], to: 'second-half' },
  'full-time': { from: ['second-half'], to: 'finished' },
  'goal': { from: PLAYING, team: true },
  'no-goal': { from: [...PLAYING, 'half-time'], team: true }, // the referee takes one back, sometimes after the whistle
  'card': { from: PLAYING, team: true },
  'substitution': { from: [...PLAYING, 'half-time'], team: true },
}

export const newMatch = (id, { home, away }) => ({ id, home, away, score: { home: 0, away: 0 }, minute: 0, status: 'scheduled', seq: 0 })

/** The same request sent twice is answered with the first event. The same key on another event is a mistake. */
export function sameAgain(event, { kind, team, minute, text }) {
  if (event.kind === kind && event.team === (team ?? null) && event.minute === minute && event.text === text) return event
  throw new Refused('key_used', 'this Idempotency-Key was already used for another event', 409)
}

export function readKey(value) {
  if (value === undefined) return null
  if (!/^[\x21-\x7e]{1,100}$/.test(value)) throw new Refused('bad_request', 'Idempotency-Key must be 1 to 100 letters, digits or signs, without spaces')
  return value
}

/** Applies one event. Returns the match after it, and the event as it goes into the log. */
export function play(match, { kind, team, minute, text }, at = new Date()) {
  const rule = RULES[kind]
  if (rule.from && !rule.from.includes(match.status)) throw new Refused('not_now', `"${kind}" is not possible while the match is ${match.status}`, 409)

  const score = { ...match.score }
  if (kind === 'goal') score[team] += 1
  if (kind === 'no-goal') {
    if (!score[team]) throw new Refused('not_now', `there is no goal to take back from the ${team} team`, 409)
    score[team] -= 1
  }
  const next = { ...match, score, minute, status: rule.to ?? match.status, seq: match.seq + 1 }
  return { match: next, event: { match: match.id, seq: next.seq, kind, team: team ?? null, minute, text, score, status: next.status, at: at.toISOString() } }
}

const CONTROL = /[\u0000-\u001f\u007f]/
function line(value, name, max) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > max || CONTROL.test(text)) throw new Refused('bad_request', `${name} must be one line of 1 to ${max} characters`)
  return text
}

export function readMatch(body) {
  const home = line(body?.home, 'home', 40), away = line(body?.away, 'away', 40)
  if (home.toLowerCase() === away.toLowerCase()) throw new Refused('bad_request', 'a team cannot play itself')
  return { home, away }
}

export function readEvent(body) {
  const { kind, team, minute } = body ?? {}
  if (typeof kind !== 'string' || !Object.hasOwn(RULES, kind)) throw new Refused('bad_request', `kind must be one of: ${Object.keys(RULES).join(', ')}`)
  if (!Number.isInteger(minute) || minute < 0 || minute > 130) throw new Refused('bad_request', 'minute must be a whole number from 0 to 130')
  if (team !== undefined && team !== 'home' && team !== 'away') throw new Refused('bad_request', 'team must be "home" or "away"')
  if (RULES[kind].team && !team) throw new Refused('bad_request', `"${kind}" needs a team`)
  return { kind, team, minute, text: line(body.text, 'text', 280) }
}
