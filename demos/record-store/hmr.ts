import { once } from 'node:events'
import * as http from 'node:http'

import { createFetchProxy } from 'remix/fetch-proxy'
import { createRequestListener } from 'remix/node-fetch-server'

const hmrProxyPort = process.env.PORT ? parseInt(process.env.PORT, 10) : 44100
const hmrEventPort = process.env.HMR_PORT ? parseInt(process.env.HMR_PORT, 10) : hmrProxyPort + 1
const appPort = process.env.APP_PORT ? parseInt(process.env.APP_PORT, 10) : hmrEventPort + 1

const { createHmrReadyFetch, run } = process.versions.bun
  ? await import('remix/bun-hmr')
  : await import('remix/node-hmr')

const server = http.createServer()

let shuttingDown = false
let hmrRunner: ReturnType<typeof run> | undefined

process.on('SIGINT', () => shutdown())
process.on('SIGTERM', () => shutdown())

try {
  server.listen(hmrProxyPort, '127.0.0.1')
  await once(server, 'listening')

  if (!shuttingDown) {
    hmrRunner = run('server.ts', {
      env: {
        ...process.env,
        PORT: String(appPort),
        HMR_PROXY_PORT: String(hmrProxyPort),
      },
      ...(process.versions.bun
        ? { transforms: ['./hmr-transform.ts'] }
        : { nodeArgs: ['--import', 'remix/node-tsx', '--import', 'remix/component-hmr/node'] }),
      browserHmrChannel: { port: hmrEventPort },
    })

    server.on(
      'request',
      createRequestListener(
        createHmrReadyFetch(
          hmrRunner,
          createFetchProxy(`http://127.0.0.1:${appPort}`, {
            xForwardedHeaders: true,
          }),
        ),
      ),
    )
  }
} catch (error) {
  console.error(`Failed to start HMR on http://127.0.0.1:${hmrProxyPort}:`, error)
  shutdown(1)
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return
  shuttingDown = true
  server.close(() => Promise.resolve(hmrRunner?.close()).finally(() => process.exit(exitCode)))
  server.closeAllConnections()
}
