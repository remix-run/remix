import { serve } from 'remix/node-fetch-server'

import { createPasskeysRouter } from './app/router.ts'
import { getDemoOrigin } from './app/utils/passkeys.ts'

const router = createPasskeysRouter()
const port = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 44100
const server = await serve({ port, fetch: router.fetch })

console.log(`Passkeys demo is running on ${getDemoOrigin()}`)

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
