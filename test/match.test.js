import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newMatch, play, readEvent, readMatch } from '../src/match.js'
import { teams } from './helpers.js'

const run = (...events) => events.reduce((match, e) => play(match, { minute: 1, text: 'x', ...e }).match, newMatch(1, teams))

test('a match runs from kick-off to full-time and counts the goals', () => {
  const match = run({ kind: 'kickoff' }, { kind: 'goal', team: 'home' }, { kind: 'half-time' }, { kind: 'second-half' }, { kind: 'goal', team: 'away' }, { kind: 'goal', team: 'home' }, { kind: 'full-time' })
  assert.deepEqual(match.score, { home: 2, away: 1 })
  assert.equal(match.status, 'finished')
  assert.equal(match.seq, 7)
})

test('things that cannot happen are refused', () => {
  assert.throws(() => run({ kind: 'goal', team: 'home' }), { code: 'not_now' })
  assert.throws(() => run({ kind: 'kickoff' }, { kind: 'kickoff' }), { code: 'not_now' })
  assert.throws(() => run({ kind: 'kickoff' }, { kind: 'half-time' }, { kind: 'goal', team: 'away' }), { code: 'not_now' })
})

test('playing an event leaves the match before it untouched', () => {
  const before = run({ kind: 'kickoff' })
  play(before, { kind: 'goal', team: 'home', minute: 2, text: 'x' })
  assert.deepEqual(before.score, { home: 0, away: 0 })
})

test('badly formed input is refused', () => {
  const good = { kind: 'goal', team: 'home', minute: 10, text: 'GOAL!' }
  assert.deepEqual(readEvent(good), good)
  for (const bad of [undefined, null, [], { ...good, kind: 'toString' }, { ...good, kind: ['goal'] }, { ...good, team: undefined }, { ...good, team: 'referee' }, { ...good, minute: 1.5 }, { ...good, minute: 131 }, { ...good, text: ' ' }, { ...good, text: 'a\nb' }, { ...good, text: 'x'.repeat(281) }]) {
    assert.throws(() => readEvent(bad), { code: 'bad_request' }, JSON.stringify(bad))
  }
  assert.throws(() => readMatch({ home: 'Rovers', away: ' rovers ' }), { code: 'bad_request' })
})

test('a goal can be taken back, but only one that was given', () => {
  const start = [{ kind: 'kickoff' }, { kind: 'goal', team: 'home' }]
  assert.deepEqual(run(...start, { kind: 'no-goal', team: 'home' }).score, { home: 0, away: 0 })
  assert.deepEqual(run(...start, { kind: 'half-time' }, { kind: 'no-goal', team: 'home' }).score, { home: 0, away: 0 })
  assert.throws(() => run(...start, { kind: 'no-goal', team: 'away' }), { code: 'not_now' })
  assert.throws(() => run(...start, { kind: 'no-goal', team: 'home' }, { kind: 'no-goal', team: 'home' }), { code: 'not_now' })
  assert.throws(() => readEvent({ kind: 'no-goal', minute: 1, text: 'x' }), { code: 'bad_request' })
})
