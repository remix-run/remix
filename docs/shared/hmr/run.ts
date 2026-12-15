import * as net from 'node:net'

import { createFetchProxy } from 'remix/fetch-proxy'
import { createHmrReadyFetch, run } from 'remix/node-hmr'
import { serve } from 'remix/node-fetch-server'
import type { FetchServer } from 'remix/node-fetch-server'

// Runs the current site's `server.ts` under node-hmr behind a stable proxy on `PORT`.
const port = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 44100

let shuttingDown = false
let server: FetchServer | undefined
let hmrRunner: ReturnType<typeof run> | undefined

process.once('SIGINT', () => {
  void shutdown()
})
process.once('SIGTERM', () => {
  void shutdown()
})

try {
  let appFetch: ((request: Request) => Promise<Response>) | undefined

  server = await serve({
    port,
    fetch(request) {
      if (!appFetch) return new Response(null, { status: 503 })
      return appFetch(request)
    },
  })

  let appPort = await findAvailablePort()

  if (!shuttingDown) {
    hmrRunner = run('server.ts', {
      env: { ...process.env, HMR_PROXY_PORT: String(server.port), PORT: String(appPort) },
      nodeArgs: ['--import', 'remix/node-tsx', '--import', 'remix/component-hmr/node'],
    })

    appFetch = createHmrReadyFetch(
      hmrRunner,
      createFetchProxy(`http://127.0.0.1:${appPort}`, { xForwardedHeaders: true }),
    )
  }
} catch (error) {
  console.error(`Failed to start HMR on http://localhost:${server?.port ?? port}:`, error)
  await shutdown(1)
}

async function shutdown(exitCode = 0) {
  if (shuttingDown) return
  shuttingDown = true

  try {
    await server?.stop(true)
    await hmrRunner?.close()
  } finally {
    process.exit(exitCode)
  }
}

function findAvailablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    let server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      let { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })
}
