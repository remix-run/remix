import { createFetchProxy } from 'remix/fetch-proxy'
import { createHmrReadyFetch, run } from 'remix/node-hmr'
import { serve } from 'remix/node-fetch-server'
import type { FetchServer } from 'remix/node-fetch-server'

const hmrProxyPort = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 44100
const hmrEventPort = process.env.HMR_PORT
  ? Number.parseInt(process.env.HMR_PORT, 10)
  : hmrProxyPort + 1
const appPort = process.env.APP_PORT ? Number.parseInt(process.env.APP_PORT, 10) : hmrEventPort + 1

let shuttingDown = false
let server: FetchServer | undefined
let hmrRunner: ReturnType<typeof run> | undefined

process.on('SIGINT', () => {
  void shutdown()
})
process.on('SIGTERM', () => {
  void shutdown()
})

try {
  let appFetch: ((request: Request) => Promise<Response>) | undefined

  server = await serve({
    port: hmrProxyPort,
    hostname: '127.0.0.1',
    fetch(request) {
      if (!appFetch) return new Response(null, { status: 503 })
      return appFetch(request)
    },
  })

  if (!shuttingDown) {
    hmrRunner = run('server.ts', {
      env: {
        ...process.env,
        PORT: String(appPort),
        HMR_PROXY_PORT: String(server.port),
      },
      nodeArgs: ['--import', 'remix/node-tsx', '--import', 'remix/component-hmr/node'],
      browserHmrChannel: { port: hmrEventPort },
    })

    appFetch = createHmrReadyFetch(
      hmrRunner,
      createFetchProxy(`http://127.0.0.1:${appPort}`, {
        xForwardedHeaders: true,
      }),
    )
  }
} catch (error) {
  console.error(`Failed to start HMR on http://127.0.0.1:${server?.port ?? hmrProxyPort}:`, error)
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
