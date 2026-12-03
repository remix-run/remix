import { serve } from 'remix/node-fetch-server'

import { router } from './app/router.ts'

const port = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 44100
const server = await serve({ port, fetch: router.fetch })

console.log(`Server-Sent Events demo is running on ${server.url.origin}`)

let shuttingDown = false

function shutdown() {
  if (shuttingDown) {
    void server.stop(true)
    return
  }

  shuttingDown = true

  if (process.env.NODE_ENV === 'development') {
    void server.stop(true)
    return
  }

  let timeout = setTimeout(() => {
    void server.stop(true)
  }, 30_000)
  timeout.unref()

  void server.stop().finally(() => clearTimeout(timeout))
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
