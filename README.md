# Sportz

Live match commentary over WebSockets. The interesting part is not sending a goal to a thousand phones. It is what happens to the phone in a tunnel, the one on bad Wi-Fi, and the one that never reads what you send.

![Two viewers of one match. The line of the right one is cut, the match goes on, and when it reconnects it gets exactly the lines it missed.](docs/demo.avif)

```sh
npm install
npm run demo     # then open http://localhost:8000 and press "Cut my line"
```

No database is needed for that. The demo invents a match and plays it at one minute per second.

## The idea: a bookmark, not a queue

The usual broadcast loop calls `send()` for every client and moves on. If a client reads slowly, its unsent messages pile up in the server's memory, and a few of those can take the server down.

Here every match is a numbered log, and a client is only **a number in that log**: the last event it was given.

```mermaid
flowchart LR
  E[Editor posts a goal] --> S[(Match log<br>1, 2, 3 ... 57)]
  S --> A["Quick client, at 57"]
  S --> B["Slow client, at 41<br>64 KB waiting, so we stop writing"]
  S --> C["Client that was away, at 12<br>too far back: gets the score now"]
```

One number solves three problems:

- **Slow clients.** When 64 KB are waiting for a client, the server stops writing to it. Its number stays put, nothing is queued, and sending goes on from there once the bytes are gone. ([client.js](src/live/client.js))
- **Lost connections.** A client comes back with `"after": 41` and gets 42 onwards, each event once and in order. ([channel.js](src/live/channel.js))
- **Clients that are hopelessly behind.** Only the latest 200 events are kept in memory. Whoever needs an older one gets a single snapshot instead: the score now, and how many events were skipped.

## Does it hold?

`npm run load` opens real connections to a server in another process. This is one run on a Windows PC, with everything on the same machine:

| | Delivered | Half within | 99% within | Server memory |
|---|---|---|---|---|
| 1,000 readers, 20 events a second | 160,000 of 160,000 | 14 ms | 34 ms | 109 MB |
| The same, plus 50 clients that never read | 160,000 of 160,000 | 16 ms | 36 ms | 117 MB |

The 50 stuck clients had 3,219 KB waiting between them, which is the limit of 64 KB each. They did not slow the others down.

## What else it takes care of

- **Dead connections.** A phone that loses signal never says goodbye. The server pings every 30 seconds and cuts off whoever missed a whole beat. The page checks from its side too, because a browser cannot see those pings.
- **Coming back politely.** Pages wait a random, growing time before they reconnect, so a restart does not bring everyone back in the same second.
- **Strangers.** Browsers let any website open a WebSocket to any server, so the `Origin` header is checked before the connection is accepted.
- **Bad input.** Messages are limited in size and rate, and checked strictly. Ten refused messages end the connection.
- **More than one server.** With Postgres, a server hears through `LISTEN`/`NOTIFY` about the matches somebody there follows, and no others. If that connection drops, the gap in the numbers shows what was missed and it is read from the table.

What the server promises here is tested with real sockets: see [live.test.js](test/live.test.js), [postgres.test.js](test/postgres.test.js) and, for the page's side of the line, [line.test.js](test/line.test.js).

## Messages

Connect to `/live` and send JSON.

| You send | You get |
|---|---|
| `{"type":"subscribe","match":1}` | `subscribed` with the match as it is now, then an `event` for everything that happens |
| `{"type":"subscribe","match":1,"after":41}` | the same, starting with event 42, or a `snapshot` if 42 is no longer in memory |
| `{"type":"unsubscribe","match":1}` | `unsubscribed` |
| `{"type":"ping"}` | `pong` |
| anything else | `error` with a `code` and a `message` |

An event carries the score after it, so a client never has to add up goals:

```json
{"type":"event","event":{"match":1,"seq":42,"kind":"goal","team":"home","minute":57,"text":"GOAL! Haris buries it in the far corner!","score":{"home":2,"away":1},"status":"second-half","at":"2026-12-20T12:00:00.000Z"}}
```

## Two servers on your own machine

```sh
docker compose up --build --wait
node scripts/two-servers.js   # posts to localhost:8001, watches on localhost:8002
```

## Running a real match

```sh
docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=dev postgres:17
export DATABASE_URL=postgres://postgres:dev@localhost:5432/postgres EDITOR_TOKEN=pick-a-long-one
npm start

curl localhost:8000/api/matches -H "Authorization: Bearer $EDITOR_TOKEN" -H "Content-Type: application/json" \
  -d '{"home":"Margalla Rovers","away":"Clifton United"}'
curl localhost:8000/api/matches/1/events -H "Authorization: Bearer $EDITOR_TOKEN" -H "Content-Type: application/json" \
  -d '{"kind":"kickoff","minute":0,"text":"And we are under way."}'
```

The kinds are `kickoff`, `goal`, `no-goal` (the referee takes one back), `card`, `substitution`, `comment`, `half-time`, `second-half` and `full-time`. Impossible ones, like a goal at half-time, are refused.

An editor on bad Wi-Fi may not know whether the goal arrived. Send an `Idempotency-Key` header with every event and repeat the request with the same key: it counts once, and the answer is the event that was saved the first time.

The other settings are in [.env.example](.env.example), and `GET /api/health` shows the numbers of the live side. It answers 503 when the database does not.

## Where things are

```
src/match.js            the rules of a match, as pure functions
src/store/              the log, in memory or in Postgres
src/live/server.js      accepting, limiting and cutting off connections
src/live/hub.js         who follows which match
src/live/channel.js     one match: its latest events, ready to send
src/live/client.js      one connection: where it is, and when to stop writing
src/api.js              the HTTP side
public/live.js          the browser's end: reconnecting and catching up
```

`npm test` runs everything. Set `TEST_DATABASE_URL` to include the Postgres tests.

## Limits I know about

- A ping waits behind the bytes that are already on their way. A client that needs more than a minute for 64 KB is taken for dead and has to reconnect.
- Postgres commits transactions with a `NOTIFY` one after another. That is plenty for football, but not for thousands of events a second.

## Licence

[ISC](LICENSE): use it for anything, keep the copyright line.
