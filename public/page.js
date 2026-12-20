import { LiveLine } from './live.js'

const $ = id => document.getElementById(id)
const STATUS = { 'scheduled': 'KICK-OFF SOON', 'half-time': 'HALF-TIME', 'finished': 'FULL-TIME' }
const LINES = 60
let match = null, wasAway = false, owed = 0, received = 0

const line = new LiveLine(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live`, {
  status(name) {
    document.body.dataset.line = name
    if (name === 'cut' || name === 'lost') wasAway = true
    $('line').textContent = { connecting: 'CALLING THE SERVER', cut: 'LINE CUT. THE MATCH GOES ON', lost: 'LINE LOST. CALLING AGAIN', open: 'LINE OPEN' }[name]
    $('cut').disabled = name === 'cut'
    $('back').disabled = name !== 'cut'
  },
  subscribed(now, missed) {
    // A server without a database starts counting again after a restart, so this number may belong to another match now.
    const another = match && (now.seq < match.seq || now.home !== match.home || now.away !== match.away)
    const nothingComing = now.seq <= match?.seq // otherwise its latest lines are already on their way
    show(now)
    if (another) {
      $('log').replaceChildren()
      wasAway = false
      if (nothingComing) return line.follow(now.id, recent(now))
    }
    owed = wasAway ? missed : 0 // opening the page is not the same as having missed something
    received = 0
    wasAway = false
  },
  event(e) {
    show({ ...match, ...e, id: match.id })
    write(e)
    $('line').textContent = `LINE OPEN. LAST EVENT ${e.seq}`
    if (owed && ++received === owed) {
      note(owed === 1 ? 'The 1 line you missed is here.' : `The ${owed} lines you missed are all here.`)
      owed = 0
    }
    if (e.status === 'finished') setTimeout(findMatch, 3000)
  },
  snapshot(now, missed) {
    show(now)
    owed = 0
    note(`You were away for ${missed} lines. This is the score now.`)
  },
  error({ code, message }) {
    if (code === 'no_such_match') findMatch()
    else note(message)
  },
})

function show(now) {
  match = now
  $('home').textContent = now.home
  $('away').textContent = now.away
  $('score').textContent = `${now.score.home}-${now.score.away}`
  $('clock').textContent = STATUS[now.status] ?? `${now.minute} MIN`
}

function row(kind, ...cells) {
  const li = document.createElement('li')
  li.className = kind
  for (const text of cells) li.append(Object.assign(document.createElement('span'), { textContent: text }))
  $('log').prepend(li)
  while ($('log').children.length > LINES) $('log').lastChild.remove()
}
const recent = now => Math.max(0, now.seq - 12)
const write = e => row(e.kind, String(e.minute).padStart(2, ' '), e.text)
const note = text => row('note', '', text)

/** Follows the newest match. Waits for the next one when the newest is over. */
async function findMatch() {
  try {
    const [newest] = await (await fetch('/api/matches')).json()
    if (newest && newest.id !== match?.id) {
      $('log').replaceChildren()
      match = newest
      return line.follow(newest.id, recent(newest))
    }
    if (newest && newest.status !== 'finished') return
    if (!newest) $('clock').textContent = 'NO MATCH YET'
  } catch { /* the server is away; try again below */ }
  setTimeout(findMatch, 3000)
}

// No reason to sit out the wait when the network is back or somebody looks at the page again.
addEventListener('online', () => line.hurry())
document.addEventListener('visibilitychange', () => { if (!document.hidden) line.hurry() })

$('cut').onclick = () => line.cut()
$('back').onclick = () => line.restore()
$('replay').onclick = () => {
  if (!match) return
  $('log').replaceChildren()
  line.follow(match.id, 0)
}

const tick = () => {
  const now = new Date()
  $('date').textContent = now.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' }).replace(',', '')
  $('time').textContent = now.toLocaleTimeString('en-GB')
}
tick()
setInterval(tick, 1000)
findMatch()
