import * as http from 'node:http'
import * as https from 'node:https'
import type * as net from 'node:net'
import type * as tls from 'node:tls'

import type { FetchHandler } from './fetch-handler.ts'
import { FastIncomingMessage } from './node-request.ts'
import { isNodeResponseClosed } from './request-abort.ts'
import type { RequestListenerOptions } from './request-listener.ts'
import { createInternalRequestListener } from './request-listener.ts'

type RequestOnlyHandler = (request: Request) => Response | Promise<Response>

/**
 * Options for {@link serve}.
 */
export interface ServeOptions extends Omit<
  RequestListenerOptions,
  'host' | 'protocol' | 'trustProxy'
> {
  /**
   * The fetch handler called for each incoming request.
   */
  fetch: RequestOnlyHandler | FetchHandler
  /**
   * The port to listen on. Pass `0` to bind an available ephemeral port. (3000)
   */
  port?: number
  /**
   * The hostname or IP address to bind to, such as `'127.0.0.1'`, `'0.0.0.0'`, or `'::1'`.
   * When omitted or empty, Node.js listens on all available interfaces.
   */
  hostname?: string
  /**
   * Overrides the protocol of the incoming `request.url` (for example `'https'` or `'https:'`).
   * By default the request URL protocol is derived from the connection protocol (or trusted
   * proxy headers when `trustProxy` is enabled).
   */
  protocol?: string
  /**
   * Trusts reverse proxy headers. When enabled, `Forwarded`, `X-Forwarded-Host`, and
   * `X-Forwarded-Proto` can provide the incoming request URL host and protocol when `protocol`
   * is not set, and `Forwarded` and `X-Forwarded-For` can provide client address information.
   * Only enable this when your server is behind a trusted proxy that overwrites these headers.
   */
  trustProxy?: boolean
  /**
   * TLS configuration to serve over HTTPS using `node:https`. When provided, the
   * server uses `https.createServer()` and `server.protocol` is `'https'`.
   */
  tls?: tls.TlsOptions
  /**
   * Additional options passed to `http.createServer()` or `https.createServer()`.
   */
  serverOptions?: http.ServerOptions
}

type ServeOptionsFor<handler extends RequestOnlyHandler | FetchHandler> = Omit<
  ServeOptions,
  'fetch'
> & {
  fetch: handler
}

/**
 * A running HTTP or HTTPS server returned by {@link serve}.
 */
export interface FetchServer<
  server extends http.Server | https.Server = http.Server | https.Server,
> {
  /**
   * The port the server is listening on.
   */
  readonly port: number
  /**
   * The hostname the server is bound to, or `'localhost'` when no `hostname` was
   * specified and Node.js bound to a wildcard address (`'0.0.0.0'` or `'::'`).
   */
  readonly hostname: string
  /**
   * The base URL for the listening server.
   */
  readonly url: URL
  /**
   * The protocol served by this server (`'http'` or `'https'`).
   */
  readonly protocol: server extends https.Server ? 'https' : 'http'
  /**
   * The number of HTTP requests currently in flight.
   */
  readonly pendingRequests: number
  /**
   * The underlying Node.js HTTP or HTTPS server instance.
   */
  readonly server: server
  /**
   * Stops accepting new connections and waits for in-flight requests to finish.
   * Idle and speculative (zero-byte) connections are closed immediately, and active
   * connections are closed as their responses finish.
   *
   * Pass `true` to close all active connections immediately. Calling `stop(true)`
   * while a graceful `stop()` is already in progress escalates it to an immediate
   * close.
   *
   * @param closeActiveConnections Immediately close all active connections instead of waiting for in-flight requests to finish (false)
   * @returns A promise that resolves once the server and its connections have closed
   */
  stop(closeActiveConnections?: boolean): Promise<void>
  /**
   * Closes all connections that are not currently sending a request or waiting for a response.
   */
  closeIdleConnections(): void
  /**
   * Keeps the Node.js event loop active as long as the server is listening.
   */
  ref(): void
  /**
   * Allows the Node.js process to exit if this server is the only active handle.
   */
  unref(): void
  /**
   * Gracefully stops the server when disposed with `await using`.
   *
   * @returns A promise that resolves once the server has closed
   */
  [Symbol.asyncDispose](): Promise<void>
}

/**
 * Starts a Node.js HTTP or HTTPS server for a Fetch API handler with managed
 * socket lifecycle and graceful shutdown.
 *
 * Mirrors the ergonomics of `Bun.serve()`: pass `{ port, hostname, fetch }` for
 * HTTP or include `tls` for HTTPS, and call `await server.stop()` to drain active
 * requests or `await server.stop(true)` to close all connections immediately.
 *
 * @example
 * ```ts
 * import { serve } from 'remix/node-fetch-server'
 *
 * let server = await serve({
 *   port: 3000,
 *   fetch(request) {
 *     return new Response(`Hello from ${request.url}`)
 *   },
 * })
 *
 * console.log(`Listening on ${server.url.origin}`)
 * ```
 *
 * @param options Server configuration and fetch handler
 * @returns A promise that resolves to the running {@link FetchServer} once listening
 */
export function serve(
  options: ServeOptionsFor<FetchHandler> & { tls?: undefined },
): Promise<FetchServer<http.Server>>
export function serve(
  options: ServeOptionsFor<RequestOnlyHandler> & { tls?: undefined },
): Promise<FetchServer<http.Server>>
export function serve(
  options: ServeOptionsFor<FetchHandler> & { tls: tls.TlsOptions },
): Promise<FetchServer<https.Server>>
export function serve(
  options: ServeOptionsFor<RequestOnlyHandler> & { tls: tls.TlsOptions },
): Promise<FetchServer<https.Server>>
export function serve(options: ServeOptionsFor<FetchHandler>): Promise<FetchServer>
export function serve(options: ServeOptionsFor<RequestOnlyHandler>): Promise<FetchServer>
export function serve(options: ServeOptions): Promise<FetchServer>
export function serve(options: ServeOptions): Promise<FetchServer> {
  let sockets = new Set<net.Socket>()
  let pendingRequests = 0
  let stopPromise: Promise<void> | undefined
  let serverClosed = false
  let resolveStop: (() => void) | undefined
  let forceStopping = false
  let stopped = false

  function maybeResolveStop(): void {
    if (serverClosed && pendingRequests === 0 && resolveStop !== undefined) {
      stopped = true
      let resolve = resolveStop
      resolveStop = undefined
      resolve()
    }
  }

  function finishRequest(): void {
    pendingRequests--
    if (stopPromise !== undefined && !stopped) {
      server.closeIdleConnections()
      maybeResolveStop()
    }
  }

  let tlsOptions = options.tls
  let isHttps = tlsOptions !== undefined
  let server: http.Server | https.Server

  let requestListener = createInternalRequestListener(
    options.fetch as FetchHandler,
    {
      onError: options.onError,
      protocol:
        normalizeProtocol(options.protocol) ??
        (options.trustProxy ? undefined : isHttps ? 'https:' : 'http:'),
      trustProxy: options.trustProxy,
    },
    {
      onRequestStart() {
        pendingRequests++
      },
      onRequestEnd(res, closed) {
        if (closed || res.writableFinished || isNodeResponseClosed(res)) {
          finishRequest()
        } else {
          res.once('close', finishRequest)
        }
      },
    },
  )

  let httpOptions: http.ServerOptions = {
    IncomingMessage: FastIncomingMessage,
    ...options.serverOptions,
  }
  server =
    tlsOptions !== undefined
      ? https.createServer(mergeHttpsOptions(httpOptions, tlsOptions), requestListener)
      : http.createServer(httpOptions, requestListener)

  function trackSocket(socket: net.Socket): void {
    if (forceStopping || (stopPromise !== undefined && socket.bytesRead === 0)) {
      socket.destroy()
      return
    }

    sockets.add(socket)
    socket.once('close', () => {
      sockets.delete(socket)
    })
  }

  server.on('connection', trackSocket)
  if (isHttps) {
    // On HTTPS servers, raw TCP sockets read TLS handshake bytes before HTTP data arrives.
    // Tracking the decrypted TLS socket lets graceful shutdown identify speculative connections
    // that completed the TLS handshake without sending an HTTP request (`bytesRead === 0`).
    server.on('secureConnection', trackSocket)
  }

  let port = options.port ?? 3000
  let listenHostname = normalizeHostname(options.hostname)
  let protocol = isHttps ? ('https' as const) : ('http' as const)

  function forceCloseConnections(): void {
    forceStopping = true
    server.closeAllConnections()
    for (let socket of sockets) {
      socket.destroy()
    }
  }

  function stop(closeActiveConnections = false): Promise<void> {
    if (stopPromise !== undefined) {
      if (closeActiveConnections && !stopped) {
        forceCloseConnections()
      }
      return stopPromise
    }

    stopPromise = new Promise<void>((resolve, reject) => {
      resolveStop = resolve
      server.close((error) => {
        if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') {
          stopped = true
          resolveStop = undefined
          reject(error)
        } else {
          serverClosed = true
          maybeResolveStop()
        }
      })
    })

    if (closeActiveConnections) {
      forceCloseConnections()
    } else {
      server.closeIdleConnections()

      // Browsers can open speculative connections without sending an HTTP request.
      // Node's `closeIdleConnections()` does not close sockets that never carried a request.
      for (let socket of sockets) {
        if (socket.bytesRead === 0) {
          socket.destroy()
        }
      }
    }

    return stopPromise
  }

  return new Promise<FetchServer>((resolve, reject) => {
    function onStartupError(error: Error): void {
      server.removeListener('listening', onListening)
      reject(error)
    }

    function onListening(): void {
      server.removeListener('error', onStartupError)

      try {
        let address = server.address()
        if (address == null || typeof address === 'string') {
          throw new Error('Server did not bind to a TCP address')
        }

        let boundPort = address.port
        let boundHostname = getBoundHostname(listenHostname, address)
        let url = createServerUrl(protocol, boundHostname, boundPort)

        resolve({
          port: boundPort,
          hostname: boundHostname,
          url,
          protocol,
          get pendingRequests() {
            return pendingRequests
          },
          server,
          stop,
          closeIdleConnections() {
            server.closeIdleConnections()
          },
          ref() {
            server.ref()
          },
          unref() {
            server.unref()
          },
          [Symbol.asyncDispose]() {
            return stop()
          },
        })
      } catch (error) {
        forceCloseConnections()
        server.close()
        reject(error)
      }
    }

    server.once('error', onStartupError)
    server.once('listening', onListening)

    if (listenHostname !== undefined) {
      server.listen(port, listenHostname)
    } else {
      server.listen(port)
    }
  })
}

function normalizeHostname(hostname: string | undefined): string | undefined {
  if (hostname === undefined || hostname === '') return undefined
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    let unwrapped = hostname.slice(1, -1)
    return unwrapped === '' ? undefined : unwrapped
  }
  return hostname
}

function normalizeProtocol(protocol: string | undefined): string | undefined {
  if (protocol === undefined || protocol === '') return undefined
  return protocol.endsWith(':') ? protocol : `${protocol}:`
}

function mergeHttpsOptions(
  serverOptions: http.ServerOptions,
  tlsOptions: tls.TlsOptions,
): https.ServerOptions {
  let merged: https.ServerOptions = { ...serverOptions }
  for (let [key, value] of Object.entries(tlsOptions)) {
    if (value !== undefined) {
      ;(merged as Record<string, unknown>)[key] = value
    }
  }
  return merged
}

function getBoundHostname(requestedHostname: string | undefined, address: net.AddressInfo): string {
  if (requestedHostname !== undefined) {
    return requestedHostname
  }

  if (address.address === '::' || address.address === '0.0.0.0') {
    return 'localhost'
  }

  return address.address
}

function createServerUrl(protocol: 'http' | 'https', hostname: string, port: number): URL {
  let urlHost = hostname.includes(':') ? `[${hostname}]` : hostname
  return new URL(`${protocol}://${urlHost}:${port}/`)
}
