import { createFetchProxy } from 'remix/fetch-proxy'
import { serve } from 'remix/node-fetch-server'
import type { FetchServer } from 'remix/node-fetch-server'

const hmrProxyPort = process.env.PORT ? parseInt(process.env.PORT, 10) : 44100
const hmrEventPort = process.env.HMR_PORT ? parseInt(process.env.HMR_PORT, 10) : hmrProxyPort + 1
const appPort = process.env.APP_PORT ? parseInt(process.env.APP_PORT, 10) : hmrEventPort + 1

const { createHmrReadyFetch, run } = process.versions.bun
  ? await import('remix/bun-hmr')
  : await import('remix/node-hmr')

let shuttingDown = false
let hmrProxyServer: FetchServer | undefined
let hmrEventServer: FetchServer | undefined
let hmrRunner: ReturnType<typeof run> | undefined

process.on('SIGINT', () => {
  void shutdown()
})
process.on('SIGTERM', () => {
  void shutdown()
})

try {
  let hmrProxyFetch: ((request: Request) => Promise<Response>) | undefined

  hmrProxyServer = await serve({
    port: hmrProxyPort,
    hostname: '127.0.0.1',
    fetch(request) {
      if (!hmrProxyFetch) return new Response(null, { status: 503 })
      return hmrProxyFetch(request)
    },
  })

  hmrEventServer = await serve({
    port: hmrEventPort,
    hostname: '127.0.0.1',
    fetch(request) {
      let response = hmrRunner?.fetch?.(request)
      if (!response) return new Response(null, { status: 404 })
      response.headers.set('Access-Control-Allow-Origin', '*')
      return response
    },
  })

  if (!shuttingDown) {
    hmrRunner = run('server.ts', {
      env: {
        ...process.env,
        PORT: String(appPort),
        HMR_PROXY_PORT: String(hmrProxyServer.port),
      },
      ...(process.versions.bun
        ? { transforms: ['./hmr-transform.ts'] }
        : { nodeArgs: ['--import', 'remix/node-tsx', '--import', 'remix/component-hmr/node'] }),
      browserHmrChannel: {
        mode: 'fetch',
        pathname: '/hmr',
        publicUrl: `http://127.0.0.1:${hmrEventServer.port}/hmr`,
      },
    })

    hmrProxyFetch = createHmrReadyFetch(
      hmrRunner,
      createFetchProxy(`http://127.0.0.1:${appPort}`, {
        xForwardedHeaders: true,
      }),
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
