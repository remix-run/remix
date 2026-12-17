import * as net from 'node:net'

import { createFetchProxy } from 'remix/fetch-proxy'
import { createHmrReadyFetch, run } from 'remix/node-hmr'
import { serve } from 'remix/node-fetch-server'
import type { FetchServer } from 'remix/node-fetch-server'

// Runs the current site's `server.ts` under node-hmr behind a stable proxy on `PORT`.
const hmrProxyPort = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 44100

let shuttingDown = false
let hmrProxyServer: FetchServer | undefined
let hmrEventServer: FetchServer | undefined
let hmrRunner: ReturnType<typeof run> | undefined

process.once('SIGINT', () => {
  void shutdown()
})
process.once('SIGTERM', () => {
  void shutdown()
})

try {
  let hmrProxyFetch: ((request: Request) => Promise<Response>) | undefined

  hmrProxyServer = await serve({
    port: hmrProxyPort,
    fetch(request) {
      if (!hmrProxyFetch) return new Response(null, { status: 503 })
      return hmrProxyFetch(request)
    },
  })

  hmrEventServer = await serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      let response = hmrRunner?.fetch?.(request)
      if (!response) return new Response(null, { status: 404 })
      response.headers.set('Access-Control-Allow-Origin', '*')
      return response
    },
  })

  let appPort = await findAvailablePort()

  if (!shuttingDown) {
    hmrRunner = run('server.ts', {
      env: {
        ...process.env,
        HMR_PROXY_PORT: String(hmrProxyServer.port),
        PORT: String(appPort),
      },
      nodeArgs: ['--import', 'remix/node-tsx', '--import', 'remix/component-hmr/node'],
      browserHmrChannel: {
        mode: 'fetch',
        pathname: '/hmr',
        publicUrl: `http://127.0.0.1:${hmrEventServer.port}/hmr`,
      },
    })

    hmrProxyFetch = createHmrReadyFetch(
      hmrRunner,
      createFetchProxy(`http://127.0.0.1:${appPort}`, { xForwardedHeaders: true }),
      { errorPage: true },
    )
  }
} catch (error) {
  console.error('Failed to start HMR:', error)
  await shutdown(1)
}

async function shutdown(exitCode = 0) {
  if (shuttingDown) return
  shuttingDown = true

  try {
    await Promise.allSettled([hmrProxyServer?.stop(true), hmrEventServer?.stop(true)])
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
