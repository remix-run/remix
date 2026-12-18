import { serve } from './serve.ts'

/**
 * Result returned by {@link createTestServer}.
 */
export interface TestServer {
  /**
   * The base URL the server is listening on, e.g. `http://127.0.0.1:54321`.
   */
  baseUrl: string

  /**
   * Stops the server and closes all connections immediately.
   */
  close(): Promise<void>
}

/**
 * Starts an `http.Server` on a random localhost port that delegates to the
 * given fetch-style handler. Intended for integration tests — pair the
 * returned {@link TestServer} with `t.serve()` from `@remix-run/test` to
 * drive it from a Playwright `Page`.
 *
 * @param handler - A fetch-style `(request) => Response | Promise<Response>`
 *   (e.g. `router.fetch` from `@remix-run/fetch-router`)
 * @returns A promise that resolves to the running {@link TestServer}.
 */
export async function createTestServer(
  handler: (request: Request) => Response | Promise<Response>,
): Promise<TestServer> {
  let server = await serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: handler,
    serverOptions: {
      // Disable Node's 5s idle keep-alive timeout so the server does not close pooled
      // browser connections (e.g. WebKit/CFNetwork) mid-flight on non-idempotent POST
      // requests; close() tears down all sockets immediately via server.stop(true).
      keepAliveTimeout: 0,
    },
  })

  return {
    baseUrl: server.url.origin,
    close: () => server.stop(true),
  }
}
