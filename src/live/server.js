import { WebSocketServer } from 'ws'
import { Refused } from '../refused.js'
import { Client } from './client.js'
import { Hub } from './hub.js'
import * as messages from './messages.js'
import { networkOf } from './network.js'

/** Accepts sockets on /live, keeps them honest, and gets rid of the dead ones. */
export function createLiveServer({ http, store, limits, allowedOrigins = [], trustProxy = false }) {
  const stats = { sent: 0, paused: 0, snapshots: 0, cutOff: 0, refused: 0 }
  const hub = new Hub(store, limits)
  const perAddress = new Map()
  // Compression is off: it costs memory for every connection, and these messages are about 200 bytes.
  const wss = new WebSocketServer({ noServer: true, maxPayload: limits.maxMessageBytes, perMessageDeflate: false })

  const addressOf = req => networkOf((trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress)

  // Browsers let any website open a socket to us, so the Origin header has to be checked by hand.
  function originAllowed({ headers: { origin, host } }) {
    if (!origin) return true // not a browser
    if (allowedOrigins.includes(origin)) return true
    return URL.canParse(origin) && new URL(origin).host === host
  }

  function reasonToRefuse(req) {
    if (req.url.split('?')[0] !== '/live') return '404 Not Found'
    if (!originAllowed(req)) return '403 Forbidden'
    if (wss.clients.size >= limits.maxConnections) return '503 Service Unavailable'
    if ((perAddress.get(addressOf(req)) ?? 0) >= limits.maxPerAddress) return '429 Too Many Requests'
    return null
  }

  http.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const reason = reasonToRefuse(req)
    if (reason) {
      stats.refused++
      socket.end(`HTTP/1.1 ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
      return
    }
    wss.handleUpgrade(req, socket, head, ws => welcome(ws, addressOf(req)))
  })

  function welcome(ws, address) {
    const client = new Client(ws, limits, stats)
    perAddress.set(address, (perAddress.get(address) ?? 0) + 1)
    ws.isAlive = true
    ws.on('pong', () => { ws.isAlive = true })
    ws.on('error', () => {}) // always followed by 'close'
    ws.on('close', () => {
      hub.drop(client)
      const left = perAddress.get(address) - 1
      if (left) perAddress.set(address, left)
      else perAddress.delete(address)
    })

    const allow = rateLimit(limits)
    let strikes = 0
    const refuse = error => {
      if (!(error instanceof Refused)) {
        console.error('live:', error)
        return client.say(messages.error('server_error', 'something went wrong on our side'))
      }
      client.say(messages.error(error.code, error.message))
      if (++strikes >= limits.maxStrikes) ws.close(1008, 'too many refused messages')
    }

    let turn = Promise.resolve() // a client's messages are handled in the order it sent them
    ws.on('message', (data, isBinary) => {
      ws.isAlive = true
      if (!client.isOpen) return
      if (!allow()) return refuse(new Refused('slow_down', `send at most ${limits.messagesPerSecond} messages a second`))
      turn = turn.then(() => handle(client, messages.readMessage(data, isBinary))).catch(refuse)
    })
    client.say(messages.hello(limits.heartbeatMs))
  }

  function handle(client, message) {
    switch (message.type) {
      case 'subscribe': return hub.follow(client, message.match, message.after)
      case 'unsubscribe': return hub.leave(client, message.match)
      case 'ping': return client.say(messages.pong())
    }
  }

  // A phone that drives into a tunnel never says goodbye. TCP can take many minutes to notice; this takes two beats.
  const heart = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        stats.cutOff++
        ws.terminate()
        continue
      }
      ws.isAlive = false
      ws.ping()
    }
  }, limits.heartbeatMs)

  return {
    stats() {
      let waitingBytes = 0 // written by us, not yet taken by the clients
      for (const ws of wss.clients) waitingBytes += ws.bufferedAmount
      return { connections: wss.clients.size, matches: hub.size, waitingBytes, ...stats }
    },

    /** Asks everyone to reconnect. They do so with the number of their last event, so a restart loses nothing. */
    async close() {
      clearInterval(heart)
      const gone = [...wss.clients].map(ws => new Promise(resolve => ws.once('close', resolve)))
      for (const ws of wss.clients) ws.close(1012, 'restarting')
      const impatient = setTimeout(() => { for (const ws of wss.clients) ws.terminate() }, limits.shutdownMs)
      await Promise.all(gone)
      clearTimeout(impatient)
    },
  }
}

/** A token bucket: a short burst is fine, a steady flood is not. */
function rateLimit({ messagesPerSecond, messageBurst }) {
  let tokens = messageBurst, last = performance.now()
  return () => {
    const now = performance.now()
    tokens = Math.min(messageBurst, tokens + (now - last) / 1000 * messagesPerSecond)
    last = now
    if (tokens < 1) return false
    tokens -= 1
    return true
  }
}
