import { serve } from 'remix/node-fetch-server'

import { assetServer } from './app/actions/assets/controller.ts'
import { router } from './app/router.ts'

const port = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 44100
const server = await serve({ port, fetch: router.fetch })

console.log(`Timeboxer demo is running on ${server.url.origin}`)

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
    await assetServer.close()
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
