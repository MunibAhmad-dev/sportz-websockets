/** Invents football matches and plays them one after another, a match minute per second. */
import { setTimeout as wait } from 'node:timers/promises'

const CLUBS = {
  'Margalla Rovers': ['Haris', 'Bilal', 'Zubair', 'Danyal', 'Kashif', 'Umair', 'Saad', 'Faizan', 'Rehan'],
  'Clifton United': ['Asad', 'Nabeel', 'Taimoor', 'Waqar', 'Junaid', 'Shayan', 'Hamza', 'Arsalan', 'Yasir'],
  'Ravi Wanderers': ['Adeel', 'Imran', 'Sohail', 'Moiz', 'Talha', 'Nauman', 'Ahsan', 'Zain', 'Rizwan'],
  'Khyber Athletic': ['Gul', 'Sher', 'Aimal', 'Noor', 'Jawad', 'Shahid', 'Tariq', 'Abbas', 'Idrees'],
}
const SAY = {
  goal: ['GOAL! {a} buries it in the far corner!', 'GOAL! {a} heads in the cross from {b}!', 'GOAL! {a} chips the keeper from twenty yards!', 'GOAL! {b} squares it and {a} cannot miss!'],
  card: ['{a} is booked for pulling a shirt.', 'Yellow for {a}, who got there late.', '{a} talks too much and goes in the book.'],
  substitution: ['{a} makes way for {b}.', 'Fresh legs: {b} on, {a} off.'],
  comment: [
    '{a} shoots from distance. Over the bar.', 'Lovely footwork from {a} on the touchline.', 'Corner. {a} will take it.', '{a} wins it back in midfield.',
    'Off the post! So close for {a}.', '{a} and {b} play a quick one-two.', 'The keeper is off his line to smother it.', 'Free kick just outside the box. {a} over the ball.',
    '{a} slips at the worst moment.', 'Long ball from {b}, and {a} cannot reach it.', 'The crowd wanted a penalty there. Nothing given.', '{a} blocks it with his face. Brave.',
  ],
}
const pick = list => list[Math.floor(Math.random() * list.length)]

export function playDemo(store, { minuteMs = 1000, restMs = 12_000 } = {}) {
  const stop = new AbortController()
  const { signal } = stop

  async function playMatch() {
    const home = pick(Object.keys(CLUBS)), away = pick(Object.keys(CLUBS).filter(club => club !== home))
    const names = { home, away }
    const { id } = await store.createMatch(names)
    const say = (kind, minute, text, team) => store.addEvent(id, { kind, minute, text, team })

    async function half(from, to) {
      for (let minute = from; minute <= to; minute++) {
        await wait(minuteMs, undefined, { signal })
        const luck = Math.random()
        const kind = luck < 0.035 ? 'goal' : luck < 0.06 ? 'card' : luck < 0.075 ? 'substitution' : luck < 0.45 ? 'comment' : null
        if (!kind) continue
        const team = pick(['home', 'away']), squad = CLUBS[names[team]], a = pick(squad), b = pick(squad.filter(name => name !== a))
        await say(kind, minute, pick(SAY[kind]).replace('{a}', a).replace('{b}', b), team)
      }
    }

    await say('comment', 0, `The teams are out. ${home} against ${away}.`)
    await wait(minuteMs * 3, undefined, { signal })
    await say('kickoff', 0, 'And we are under way.')
    await half(1, 45)
    await say('half-time', 45, 'Half-time.')
    await wait(minuteMs * 5, undefined, { signal })
    await say('second-half', 45, 'The second half begins.')
    await half(46, 90)
    await say('full-time', 90, 'It is all over.')
    await wait(restMs, undefined, { signal })
  }

  (async () => { while (!signal.aborted) await playMatch() })().catch(error => {
    if (!signal.aborted) console.error('demo:', error)
  })
  return () => stop.abort()
}
