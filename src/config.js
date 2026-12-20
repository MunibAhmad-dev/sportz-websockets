const list = value => (value ?? '').split(',').map(s => s.trim()).filter(Boolean)

export const config = {
  port: Number(process.env.PORT) || 8000,
  databaseUrl: process.env.DATABASE_URL || null,
  editorToken: process.env.EDITOR_TOKEN || null,
  allowedOrigins: list(process.env.ALLOWED_ORIGINS),
  trustProxy: process.env.TRUST_PROXY === '1',
}

/** Limits of the live side. Tests override them to make things happen quickly. */
export const limits = {
  heartbeatMs: 30_000,        // a client that misses one whole beat is cut off
  highWater: 64 * 1024,       // stop writing to a client with this many unsent bytes
  lowWater: 16 * 1024,        // and start again once it is back under this
  keepEvents: 200,            // events per match kept in memory for clients that are behind
  maxMessageBytes: 1024,      // longest message a client may send
  maxConnections: 10_000,
  maxPerAddress: 50,          // with IPv6, per network of 64 bits
  maxSubscriptions: 20,       // per connection
  messagesPerSecond: 5,
  messageBurst: 20,
  maxStrikes: 10,             // refused messages before the connection is closed
  shutdownMs: 5_000,
}
