/** Posts a match to one server and checks that a viewer of the other one sees it. Run it after `docker compose up`. */
import WebSocket from 'ws'

const [first, second] = ['localhost:8001', 'localhost:8002'], token = process.env.EDITOR_TOKEN || 'dev'
setTimeout(() => { console.error('nothing arrived in 10 seconds'); process.exit(1) }, 10_000)

async function post(path, body) {
  const response = await fetch(`http://${first}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`)
  return response.json()
}

const { id } = await post('/api/matches', { home: 'Margalla Rovers', away: 'Clifton United' })
const viewer = new WebSocket(`ws://${second}/live`)
viewer.on('open', () => viewer.send(JSON.stringify({ type: 'subscribe', match: id })))
viewer.on('message', async data => {
  const message = JSON.parse(data)
  if (message.type === 'subscribed') {
    await post(`/api/matches/${id}/events`, { kind: 'kickoff', minute: 0, text: 'And we are under way.' })
    await post(`/api/matches/${id}/events`, { kind: 'goal', team: 'home', minute: 3, text: 'GOAL!' })
  }
  if (message.event?.kind === 'goal') {
    console.log(`Posted to ${first}, seen on ${second}: ${message.event.text} ${message.event.score.home}-${message.event.score.away}`)
    process.exit(0)
  }
})
