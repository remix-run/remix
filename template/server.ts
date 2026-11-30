import * as http from 'node:http'
import type { Socket } from 'node:net'
import { createRequestListener } from 'remix/node-fetch-server'

import { assets } from './app/assets.ts'
import { router } from './app/router.ts'

const port = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 44100
const hmrProxyPort = process.env.HMR_PROXY_PORT
  ? Number.parseInt(process.env.HMR_PROXY_PORT, 10)
  : null
const isHmr = process.env.REMIX_NODE_HMR === '1'

const server = http.createServer(createRequestListener(router.fetch, { trustProxy: isHmr }))
const sockets = new Set<Socket>()
let shuttingDown = false

server.on('connection', (socket) => {
  sockets.add(socket)
  socket.once('close', () => sockets.delete(socket))
})

server.on('request', (_request, response) => {
  response.once('finish', () => {
    // Connections active when shutdown started can now be idle.
    if (shuttingDown) server.closeIdleConnections()
  })
})

server.listen(port, () => {
  if (isHmr) {
    import('remix/node-hmr/runtime').then((nodeHmr) => nodeHmr.emitServerReady())
  }

  console.log(`Server listening on http://localhost:${hmrProxyPort ?? port}`)
})

function shutdown() {
  if (shuttingDown) {
    return
  }

  shuttingDown = true

  let timeout = setTimeout(() => {
    console.warn('Closing remaining server connections after 30 seconds')
    server.closeAllConnections()
  }, 30_000)

  server.close(async () => {
    clearTimeout(timeout)
    let exitCode = 0
    try {
      await assets.close()
    } catch (error) {
      console.error('Failed to close asset server:', error)
      exitCode = 1
    } finally {
      process.exit(exitCode)
    }
  })
  if (process.env.NODE_ENV === 'development') {
    server.closeAllConnections()
  } else {
    // Browsers can open speculative connections without sending an HTTP request.
    for (let socket of sockets) {
      if (socket.bytesRead === 0) socket.destroy()
    }
  }
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
