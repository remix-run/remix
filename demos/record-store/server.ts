import { serve } from 'remix/node-fetch-server'

import { createRecordStoreRouter } from './app/router.ts'
import { assets } from './app/utils/assets.ts'

const router = createRecordStoreRouter()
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

console.log(`Record Store is running on http://localhost:${hmrProxyPort ?? server.port}`)
console.log('')
console.log('Demo accounts:')
console.log('  Admin:    admin@recordstore.com / admin123')
console.log('  Customer: customer@example.com / password123')
console.log('')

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
      console.warn('Closing remaining server connections after 30 seconds')
      void server.stop(true)
    }, 30_000)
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
