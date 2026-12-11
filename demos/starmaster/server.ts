import { serve } from 'remix/node-fetch-server'

import { ensureDatabaseReady } from './app/data/setup.ts'
import { createStarMasterRouter } from './app/router.ts'
import { assets } from './app/utils/assets.ts'

await ensureDatabaseReady()

const router = createStarMasterRouter()
const port = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 44100
const hmrProxyPort = process.env.HMR_PROXY_PORT
  ? Number.parseInt(process.env.HMR_PROXY_PORT, 10)
  : null
const isHmr = process.env.REMIX_NODE_HMR === '1'

const server = await serve({
  port,
  trustProxy: isHmr,
  fetch: router.fetch,
})

if (isHmr) {
  let nodeHmr = await import('remix/node-hmr/runtime')
  nodeHmr.emitServerReady()
}

console.log(`StarMaster (Remix 3) is running on http://localhost:${hmrProxyPort ?? server.port}`)
console.log('Demo account: demo / starmaster')

let shuttingDown = false

async function shutdown() {
  if (shuttingDown) {
    await server.stop(true)
    return
  }

  shuttingDown = true

  if (process.env.NODE_ENV === 'development') {
    await server.stop(true)
  } else {
    let timeout = setTimeout(() => {
      void server.stop(true)
    }, 10_000)
    timeout.unref()

    await server.stop()
    clearTimeout(timeout)
  }

  try {
    await assets.close()
  } catch (error) {
    console.error('Failed to close asset server:', error)
    process.exitCode = 1
  }
}

process.on('SIGINT', () => {
  void shutdown()
})
process.on('SIGTERM', () => {
  void shutdown()
})
