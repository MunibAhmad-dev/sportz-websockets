import { createServer } from 'node:http'
import { createApi } from './api.js'
import { config, limits } from './config.js'
import { createLiveServer } from './live/server.js'
import { MemoryStore } from './store/memory.js'

async function openStore(url) {
  if (!url) return new MemoryStore()
  const { PostgresStore } = await import('./store/postgres.js')
  return new PostgresStore(url)
}

/** Puts the pieces together. Tests start real servers with this, with their own settings. */
export async function startServer(options = {}) {
  const settings = { ...config, ...options, limits: { ...limits, ...options.limits } }
  const store = await openStore(settings.databaseUrl)
  await store.open()

  let live
  const http = createServer(createApi({ store, editorToken: settings.editorToken, liveStats: () => live.stats() }))
  live = createLiveServer({ ...settings, http, store })
  await new Promise((resolve, reject) => http.once('error', reject).listen(settings.port, resolve))

  return {
    port: http.address().port,
    store,
    live,
    async close() {
      const closed = new Promise(resolve => http.close(resolve)) // no new connections from here on
      await live.close()
      http.closeAllConnections()
      await closed
      await store.close()
    },
  }
}
