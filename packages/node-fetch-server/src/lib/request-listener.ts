import type * as http from 'node:http'
import type * as http2 from 'node:http2'
import * as net from 'node:net'

import type { FastResponsePayload } from './fast-response.ts'
import {
  getFastDefaultContentType,
  getFastResponsePayload,
  isPlainHeadersRecord,
  markFastResponseBodyUsed,
} from './fast-response.ts'
import type { ClientAddress, ErrorHandler, FetchHandler } from './fetch-handler.ts'
import { createNodeRequest } from './node-request.ts'
import type { NodeServerRequest, NodeServerResponse } from './request-abort.ts'
import { isNodeResponseClosed, RequestLifecycle } from './request-abort.ts'

const nonAsciiRE = /[^\x00-\x7f]/

// RFC 9113 § 8.2.2 allows TE: trailers only on requests. Node also rejects legacy HTTP2-Settings.
const http2ConnectionSpecificHeaders = [
  'connection',
  'http2-settings',
  'keep-alive',
  'proxy-connection',
  'te',
  'transfer-encoding',
  'upgrade',
]

/**
 * Options for creating a Node.js request listener.
 */
export interface RequestListenerOptions {
  /**
   * Overrides the host portion of the incoming request URL. By default the request URL host is
   * derived from HTTP/2 `:authority`, falling back to the HTTP `Host` header.
   * The effective host must be a valid hostname or bracketed IPv6 address with an optional port.
   *
   * For example, if you have a `$HOST` environment variable that contains the hostname of your
   * server, you can use it to set the host of all incoming request URLs like so:
   *
   * ```ts
   * createRequestListener(handler, { host: process.env.HOST })
   * ```
   */
  host?: string
  /**
   * An error handler that determines the response when request construction or handling throws.
   * If no response is returned, literal path backslashes, invalid request authorities, and
   * conflicting HTTP/2 authorities receive a 400 Bad Request response. Other errors receive a
   * 500 Internal Server Error response.
   */
  onError?: ErrorHandler
  /**
   * Overrides the protocol of the incoming request URL. By default the request URL protocol is
   * derived from the connection protocol. So e.g. when serving over HTTPS (using
   * `https.createServer()`), the request URL will begin with `https:`.
   */
  protocol?: string
  /**
   * Trusts reverse proxy headers. When enabled, `Forwarded`, `X-Forwarded-Host`, and
   * `X-Forwarded-Proto` can provide the incoming request URL host and protocol when `host` and
   * `protocol` are not set. `Forwarded` and `X-Forwarded-For` can provide the client address for
   * request listeners that read client information. Only enable this when your server is behind a
   * trusted proxy that overwrites these headers.
   */
  trustProxy?: boolean
}

interface InternalRequestListenerHooks {
  onRequestStart?: () => void
  onRequestEnd?: (res: NodeServerResponse, closed: boolean) => void
}

/**
 * Wraps a fetch handler in a Node.js request listener that can be used with:
 *
 * - [`http.createServer()`](https://nodejs.org/api/http.html#httpcreateserveroptions-requestlistener)
 * - [`https.createServer()`](https://nodejs.org/api/https.html#httpscreateserveroptions-requestlistener)
 * - [`http2.createServer()`](https://nodejs.org/api/http2.html#http2createserveroptions-onrequesthandler)
 * - [`http2.createSecureServer()`](https://nodejs.org/api/http2.html#http2createsecureserveroptions-onrequesthandler)
 *
 * Literal backslashes in the request path, invalid URL hosts, and conflicting HTTP/2 `Host` and
 * `:authority` values are rejected before calling the handler. They produce a 400 response unless
 * `onError` returns a custom response. Backslashes in the query and percent-encoded backslashes
 * remain accepted.
 *
 * Example:
 *
 * ```ts
 * import * as http from 'node:http';
 * import { createRequestListener } from 'remix/node-fetch-server';
 *
 * async function handler(request) {
 *   return new Response('Hello, world!');
 * }
 *
 * let server = http.createServer(
 *   createRequestListener(handler)
 * );
 *
 * server.listen(3000);
 * ```
 *
 * @param handler The fetch handler to use for processing incoming requests
 * @param options Request listener options
 * @returns A Node.js request listener function
 */
export function createRequestListener(
  handler: (request: Request) => Response | Promise<Response>,
  options?: RequestListenerOptions,
): http.RequestListener
export function createRequestListener(
  handler: FetchHandler,
  options?: RequestListenerOptions,
): http.RequestListener
export function createRequestListener(
  handler: FetchHandler,
  options?: RequestListenerOptions,
): http.RequestListener {
  return createInternalRequestListener(handler, options)
}

export function createInternalRequestListener(
  handler: FetchHandler,
  options?: RequestListenerOptions,
  hooks?: InternalRequestListenerHooks,
): http.RequestListener {
  let onError = options?.onError ?? defaultErrorHandler
  let hostOption = options?.host
  let protocolOption = options?.protocol
  let trustProxy = options?.trustProxy === true
  let expectsClient = handler.length >= 2
  let onRequestStart = hooks?.onRequestStart
  let onRequestEnd = hooks?.onRequestEnd

  return (req, res) => {
    if (onRequestStart !== undefined) {
      onRequestStart()
    }

    let lifecycle =
      onRequestEnd !== undefined ? new RequestLifecycle(onRequestEnd, res) : new RequestLifecycle()

    let request: Request
    try {
      request = createRequestWithLifecycle(req, hostOption, protocolOption, trustProxy, lifecycle)
    } catch (error) {
      lifecycle.observeResponse(res)
      return sendErrorResponse(res, onError, error, lifecycle)
    }

    if (isNodeResponseClosed(res)) {
      lifecycle.close()
    }

    let response: Response | Promise<Response>
    try {
      response = expectsClient
        ? handler(request, createClientAddress(req, trustProxy))
        : (handler as (request: Request) => Response | Promise<Response>)(request)
    } catch (error) {
      if (lifecycle.isAbortError(error)) {
        lifecycle.complete()
        return Promise.resolve()
      }
      lifecycle.observeResponse(res)
      return sendErrorResponse(res, onError, error, lifecycle)
    }

    if (isPromiseLike(response)) {
      lifecycle.observeResponse(res)
      return response.then(
        (resolved) => sendResponseForRequest(res, resolved, onError, lifecycle),
        (error) => {
          if (lifecycle.isAbortError(error)) {
            lifecycle.complete()
            return
          }
          return sendErrorResponse(res, onError, error, lifecycle)
        },
      )
    }

    return sendResponseForRequest(res, response, onError, lifecycle)
  }
}

function isResponseClosed(res: NodeServerResponse, lifecycle: RequestLifecycle): boolean {
  return lifecycle.closed || isNodeResponseClosed(res)
}

async function sendErrorResponse(
  res: NodeServerResponse,
  onError: ErrorHandler,
  error: unknown,
  lifecycle: RequestLifecycle,
): Promise<void> {
  let response = await createErrorResponse(onError, error)
  if (isResponseClosed(res, lifecycle) || lifecycle.aborted || hasResponseStarted(res)) {
    cancelUnconsumedResponseBody(response)
    lifecycle.complete()
    return
  }

  try {
    await writeResponse(res, response, lifecycle)
  } catch (error) {
    if (isResponseClosed(res, lifecycle) || lifecycle.isAbortError(error)) {
      lifecycle.complete()
      return
    }

    // Passing the write failure to destroy() can emit another error.
    res.destroy()
    lifecycle.complete()
    console.error('Failed to write the error response', error)
  }
}

function sendResponseForRequest(
  res: NodeServerResponse,
  response: Response,
  onError: ErrorHandler,
  lifecycle: RequestLifecycle,
): Promise<void> | void {
  if (isResponseClosed(res, lifecycle) || lifecycle.aborted) {
    cancelUnconsumedResponseBody(response)
    lifecycle.complete()
    return
  }

  let pending: PendingResponseWrite | undefined
  try {
    pending = startResponseWrite(res, response, lifecycle)
  } catch (error) {
    cancelUnconsumedResponseBody(response)
    lifecycle.observeResponse(res)
    return handleResponseSendError(res, onError, error, lifecycle)
  }

  if (pending === undefined) return

  lifecycle.observeResponse(res)
  let writePromise =
    pending.kind === 'drain'
      ? finishDrainedResponse(res, lifecycle)
      : writeResponseBody(res, pending.body, lifecycle, pending.contentLength)
  return writePromise.catch((error) => handleResponseSendError(res, onError, error, lifecycle))
}

function cancelUnconsumedResponseBody(response: Response): void {
  if (response == null) return
  let fastPayload = getFastResponsePayload(response)
  if (fastPayload !== undefined) {
    if (fastPayload.body instanceof ReadableStream) {
      markFastResponseBodyUsed(response)
      if (!fastPayload.body.locked) void fastPayload.body.cancel().catch(() => undefined)
    }
    return
  }
  if (
    response.body != null &&
    typeof response.body.cancel === 'function' &&
    !response.body.locked
  ) {
    void response.body.cancel().catch(() => undefined)
  }
}

async function handleResponseSendError(
  res: NodeServerResponse,
  onError: ErrorHandler,
  error: unknown,
  lifecycle: RequestLifecycle,
): Promise<void> {
  if (isResponseClosed(res, lifecycle) || lifecycle.isAbortError(error)) {
    lifecycle.complete()
    return
  }
  if (hasResponseStarted(res)) {
    destroyResponse(res, error)
    lifecycle.complete()
    void Promise.resolve()
      .then(() => onError(error))
      .then((response) => {
        if (response != null) cancelUnconsumedResponseBody(response)
      })
      .catch((errorHandlerError) => {
        console.error(`There was an error in the error handler: ${errorHandlerError}`)
      })
    return
  }
  await sendErrorResponse(res, onError, error, lifecycle)
}

async function createErrorResponse(onError: ErrorHandler, error: unknown): Promise<Response> {
  try {
    let response = await onError(error)
    if (response != null) return response
    return error instanceof RequestAuthorityError || error instanceof RequestTargetError
      ? new Response('Bad Request', { status: 400 })
      : internalServerError()
  } catch (error) {
    console.error(`There was an error in the error handler: ${error}`)
    return internalServerError()
  }
}

function defaultErrorHandler(error: unknown): void {
  console.error(error)
}

function internalServerError(): Response {
  return new Response('Internal Server Error', {
    status: 500,
    headers: {
      'Content-Type': 'text/plain',
    },
  })
}

function isPromiseLike<value>(value: value | PromiseLike<value>): value is PromiseLike<value> {
  return value != null && typeof (value as { then?: unknown }).then === 'function'
}

function hasResponseStarted(res: NodeServerResponse): boolean {
  return res.headersSent
}

function destroyResponse(res: NodeServerResponse, error: unknown): void {
  if (isNodeResponseClosed(res)) return
  if (error instanceof Error) {
    res.destroy(error)
  } else {
    res.destroy()
  }
}

/**
 * Options for creating a `Request` from a Node.js incoming message.
 */
export type RequestOptions = Omit<RequestListenerOptions, 'onError'>

/**
 * Creates a [`Request`](https://developer.mozilla.org/en-US/docs/Web/API/Request) object from
 *
 * - a [`http.IncomingMessage`](https://nodejs.org/api/http.html#class-httpincomingmessage)/[`http.ServerResponse`](https://nodejs.org/api/http.html#class-httpserverresponse) pair
 * - a [`http2.Http2ServerRequest`](https://nodejs.org/api/http2.html#class-http2http2serverrequest)/[`http2.Http2ServerResponse`](https://nodejs.org/api/http2.html#class-http2http2serverresponse) pair
 *
 * @param req The incoming request object
 * @param res The server response object
 * @param options Options for creating the request
 * @returns A `Request` object
 * @throws If the request path contains a literal backslash, the effective host is invalid, or
 * HTTP/2 `Host` and `:authority` values identify different hosts
 */
export function createRequest(
  req: NodeServerRequest,
  res: NodeServerResponse,
  options?: RequestOptions,
): Request {
  let lifecycle = new RequestLifecycle()
  let request = createRequestWithLifecycle(
    req,
    options?.host,
    options?.protocol,
    options?.trustProxy === true,
    lifecycle,
  )
  lifecycle.observeResponse(res)
  return request
}

let lastOriginProtocol: string | undefined
let lastOriginHost: string | undefined
let lastOrigin = ''

function createRequestWithLifecycle(
  req: NodeServerRequest,
  hostOption: string | undefined,
  protocolOption: string | undefined,
  trustProxy: boolean,
  lifecycle: RequestLifecycle,
): Request {
  validateRequestTarget(req)

  let method = req.method ?? 'GET'
  let protocol = getRequestProtocol(req, protocolOption, trustProxy)
  let host = getRequestHost(req, hostOption, trustProxy)
  if (host !== lastOriginHost || protocol !== lastOriginProtocol) {
    lastOriginProtocol = protocol
    lastOriginHost = host
    lastOrigin = `${protocol}//${host}`
  }

  return createNodeRequest(
    lastOrigin + (req.url ?? ''),
    method,
    createHeadersInit(req),
    req,
    lifecycle,
  )
}

class RequestTargetError extends Error {}

function validateRequestTarget(req: NodeServerRequest): void {
  // Validate the incoming path before Web URL parsing normalizes backslashes into forward slashes.
  let url = req.url
  if (url === undefined) return
  let backslashIndex = url.indexOf('\\')
  if (backslashIndex === -1) return
  let queryIndex = url.indexOf('?')
  if (queryIndex === -1 || backslashIndex < queryIndex) {
    throw new RequestTargetError('Invalid request target: backslash in path')
  }
}

function getRequestProtocol(
  req: NodeServerRequest,
  protocolOption: string | undefined,
  trustProxy: boolean,
): string {
  return (
    protocolOption ??
    (trustProxy ? getForwardedProtocol(req.headers) : undefined) ??
    ((req.socket as { encrypted?: boolean }).encrypted === true ? 'https:' : 'http:')
  )
}

function createClientAddress(req: NodeServerRequest, trustProxy: boolean): ClientAddress {
  let forwardedClient = trustProxy ? getForwardedClientAddress(req.headers) : undefined

  return {
    address: forwardedClient?.address ?? req.socket.remoteAddress ?? '',
    family: forwardedClient?.family ?? (req.socket.remoteFamily as ClientAddress['family']),
    port: forwardedClient?.port ?? req.socket.remotePort!,
  }
}

function getRequestHost(
  req: NodeServerRequest,
  hostOption: string | undefined,
  trustProxy: boolean,
): string {
  let hostHeader = req.headers.host
  let authority = getRequestAuthority(req, hostHeader)

  let host =
    hostOption ??
    (trustProxy ? getForwardedHost(req.headers) : undefined) ??
    authority ??
    (hostHeader != null
      ? Array.isArray(hostHeader)
        ? hostHeader.join(', ')
        : hostHeader
      : undefined) ??
    'localhost'

  validateRequestAuthority(host)
  return host
}

class RequestAuthorityError extends Error {}

let lastValidAuthority: string | undefined

function validateRequestAuthority(authority: string): void {
  if (authority === lastValidAuthority) return
  if (isValidSimpleAuthority(authority)) {
    lastValidAuthority = authority
    return
  }
  parseRequestAuthority(authority)
}

// Fast path for standard ASCII hostnames and canonical dotted-quad IPv4 addresses with an optional
// port (up to 253 DNS chars + `:65535` = 259). Any non-trivial authority (IPv6, punycode, trailing
// dot, non-canonical numeric host, longer host, or invalid input) falls back to
// `parseRequestAuthority()` so WHATWG URL validation stays exact.
function isValidSimpleAuthority(authority: string): boolean {
  let len = authority.length
  if (len === 0 || len > 259) return false

  let hostEnd = len
  let colonIndex = authority.lastIndexOf(':')
  if (colonIndex !== -1) {
    if (authority.indexOf(':') !== colonIndex || colonIndex === 0 || colonIndex === len - 1) {
      return false
    }
    let port = 0
    for (let i = colonIndex + 1; i < len; i++) {
      let digit = authority.charCodeAt(i) - 48
      if (digit < 0 || digit > 9) return false
      port = port * 10 + digit
    }
    if (port > 65_535) return false
    hostEnd = colonIndex
  }

  let labelStart = 0
  let hasAlpha = false
  let lastLabelHasAlphaOrHyphen = false
  let dotCount = 0

  for (let i = 0; i < hostEnd; i++) {
    let code = authority.charCodeAt(i)
    if (code === 46) {
      if (i === labelStart) return false
      dotCount++
      labelStart = i + 1
      lastLabelHasAlphaOrHyphen = false
    } else if ((code >= 97 && code <= 122) || (code >= 65 && code <= 90)) {
      hasAlpha = true
      lastLabelHasAlphaOrHyphen = true
    } else if (code >= 48 && code <= 57) {
      // ASCII digit
    } else if (code === 45) {
      // Defer punycode labels (`xn--`) and leading/trailing hyphens to `URL.parse()`.
      if (i === labelStart || i + 1 === hostEnd || authority.charCodeAt(i + 1) === 46) {
        return false
      }
      if (i - labelStart === 2 && authority.charCodeAt(i + 1) === 45) {
        return false
      }
      lastLabelHasAlphaOrHyphen = true
    } else {
      return false
    }
  }

  if (labelStart === hostEnd) return false

  if (hasAlpha) {
    if (!lastLabelHasAlphaOrHyphen) return false
    // Defer hex-like last labels (`0x...`) so WHATWG's "ends in a number" rule is handled by
    // `URL.parse()`.
    if (authority.charCodeAt(labelStart) === 48 && labelStart + 1 < hostEnd) {
      let second = authority.charCodeAt(labelStart + 1)
      if (second === 120 || second === 88) return false
    }
    return true
  }

  // Canonical dotted-quad IPv4 (four decimal octets 0..255 with no leading zeros).
  if (dotCount !== 3) return false
  let octet = 0
  let octetLen = 0
  for (let i = 0; i <= hostEnd; i++) {
    if (i === hostEnd || authority.charCodeAt(i) === 46) {
      if (octetLen === 0 || octet > 255) return false
      octet = 0
      octetLen = 0
    } else {
      let digit = authority.charCodeAt(i) - 48
      if (digit < 0 || digit > 9) return false
      if (octetLen === 1 && octet === 0) return false
      octet = octet * 10 + digit
      octetLen++
    }
  }

  return true
}

function parseRequestAuthority(authority: string, protocol = 'http:'): URL {
  // Require an authority rather than a complete URL.
  if (/[/\\?#@\s\p{Cc}]/u.test(authority)) {
    throw new RequestAuthorityError('Invalid request authority')
  }

  let url = URL.parse(`${protocol}//${authority}`)
  if (url == null || url.hostname === '') {
    throw new RequestAuthorityError('Invalid request authority')
  }

  return url
}

function getRequestAuthority(
  req: NodeServerRequest,
  host: string | string[] | undefined,
): string | undefined {
  let value = req.headers[':authority']
  let authority = Array.isArray(value) ? value[0] : value

  if (authority != null && host != null) {
    let hostValue = Array.isArray(host) ? host.join(', ') : host
    // Compare using the incoming scheme, before deployment overrides are applied.
    let scheme = req.headers[':scheme']
    let protocol =
      (Array.isArray(scheme) ? scheme[0] : scheme) ??
      ((req.socket as { encrypted?: boolean }).encrypted === true ? 'https' : 'http')
    let authorityUrl = parseRequestAuthority(authority, `${protocol}:`)
    let hostUrl = parseRequestAuthority(hostValue, `${protocol}:`)

    if (authorityUrl.host !== hostUrl.host) {
      throw new RequestAuthorityError('Host header does not match :authority')
    }
  }

  return authority
}

function getHeaderValue(
  headers: http.IncomingHttpHeaders | http2.IncomingHttpHeaders,
  name: string,
): string | undefined {
  let value = headers[name]
  if (value == null) return undefined
  return Array.isArray(value) ? value.join(', ') : value
}

function getForwardedProtocol(
  headers: http.IncomingHttpHeaders | http2.IncomingHttpHeaders,
): string | undefined {
  return (
    normalizeForwardedProtocol(
      getForwardedHeaderParameter(getHeaderValue(headers, 'forwarded'), 'proto'),
    ) ?? getXForwardedProtoHeaderProtocol(getHeaderValue(headers, 'x-forwarded-proto'))
  )
}

function getForwardedHost(
  headers: http.IncomingHttpHeaders | http2.IncomingHttpHeaders,
): string | undefined {
  return (
    normalizeForwardedHost(
      getForwardedHeaderParameter(getHeaderValue(headers, 'forwarded'), 'host'),
    ) ?? normalizeForwardedHost(getFirstHeaderValue(getHeaderValue(headers, 'x-forwarded-host')))
  )
}

interface ForwardedClientAddress {
  address: string
  family: ClientAddress['family']
  port?: number
}

function getForwardedClientAddress(
  headers: http.IncomingHttpHeaders | http2.IncomingHttpHeaders,
): ForwardedClientAddress | undefined {
  return (
    normalizeForwardedClientAddress(
      getForwardedHeaderParameter(getHeaderValue(headers, 'forwarded'), 'for'),
    ) ??
    normalizeForwardedClientAddress(getFirstHeaderValue(getHeaderValue(headers, 'x-forwarded-for')))
  )
}

function getForwardedHeaderParameter(
  value: string | undefined,
  parameterName: string,
): string | undefined {
  if (value == null) return undefined

  for (let element of splitHeaderValue(value, ',')) {
    for (let parameter of splitHeaderValue(element, ';')) {
      let index = parameter.indexOf('=')
      if (index === -1) continue

      let name = parameter.slice(0, index).trim().toLowerCase()
      if (name !== parameterName) continue

      return unquoteHeaderValue(parameter.slice(index + 1).trim())
    }
  }

  return undefined
}

function getXForwardedProtoHeaderProtocol(value: string | undefined): string | undefined {
  return normalizeForwardedProtocol(getFirstHeaderValue(value))
}

function getFirstHeaderValue(value: string | undefined): string | undefined {
  if (value == null) return undefined

  let firstValue = splitHeaderValue(value, ',')[0]
  return firstValue == null ? undefined : unquoteHeaderValue(firstValue.trim())
}

function normalizeForwardedProtocol(value: string | undefined): string | undefined {
  if (value == null) return undefined

  let protocol = value.trim().toLowerCase()
  if (protocol.endsWith(':')) protocol = protocol.slice(0, -1)

  return protocol === 'http' || protocol === 'https' ? `${protocol}:` : undefined
}

function normalizeForwardedHost(value: string | undefined): string | undefined {
  if (value == null) return undefined

  let host = value.trim()
  return host === '' ? undefined : host
}

function normalizeForwardedClientAddress(
  value: string | undefined,
): ForwardedClientAddress | undefined {
  if (value == null) return undefined

  let input = value.trim()
  if (input === '' || input.toLowerCase() === 'unknown' || input.startsWith('_')) {
    return undefined
  }

  let address = input
  let port: number | undefined

  if (address.startsWith('[')) {
    let end = address.indexOf(']')
    if (end === -1) return undefined

    let portInput = address.slice(end + 1)
    address = address.slice(1, end)
    port = parseForwardedPort(portInput)
  } else {
    let colonIndex = address.lastIndexOf(':')
    if (colonIndex !== -1 && address.indexOf(':') === colonIndex) {
      port = parseForwardedPort(address.slice(colonIndex))
      if (port !== undefined) address = address.slice(0, colonIndex)
    }
  }

  let version = net.isIP(address)
  if (version === 4) return { address, family: 'IPv4', port }
  if (version === 6) return { address, family: 'IPv6', port }
  return undefined
}

function parseForwardedPort(value: string): number | undefined {
  if (!value.startsWith(':')) return undefined

  let port = Number(value.slice(1))
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined
}

function splitHeaderValue(value: string, delimiter: ',' | ';'): string[] {
  let parts: string[] = []
  let start = 0
  let quoted = false
  let escaped = false

  for (let index = 0; index < value.length; index++) {
    let char = value[index]

    if (escaped) {
      escaped = false
      continue
    }

    if (quoted && char === '\\') {
      escaped = true
      continue
    }

    if (char === '"') {
      quoted = !quoted
      continue
    }

    if (!quoted && char === delimiter) {
      parts.push(value.slice(start, index))
      start = index + 1
    }
  }

  parts.push(value.slice(start))
  return parts
}

function unquoteHeaderValue(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"')) return value

  let unquoted = ''
  for (let index = 1; index < value.length - 1; index++) {
    let char = value[index]

    if (char === '\\' && index + 1 < value.length - 1) {
      index++
      unquoted += value[index]
    } else {
      unquoted += char
    }
  }

  return unquoted
}

function createHeadersInit(req: NodeServerRequest): Record<string, string> {
  let raw = req.headers

  // On HTTP/1.x, `req.headers` has no pseudo-headers and usually only string values.
  if (req.httpVersionMajor === 1) {
    let canReuse = true
    for (let key in raw) {
      if (!Object.hasOwn(raw, key)) continue
      if (typeof raw[key] !== 'string' || key.charCodeAt(0) === 58) {
        canReuse = false
        break
      }
    }
    if (canReuse) return raw as Record<string, string>
  }

  let headers: Record<string, string> = Object.create(null)
  for (let key in raw) {
    if (!Object.hasOwn(raw, key) || key.charCodeAt(0) === 58) continue
    let value = raw[key]
    if (value == null) continue
    headers[key] = Array.isArray(value) ? value.join(', ') : value
  }
  return headers
}

/**
 * Creates a [`Headers`](https://developer.mozilla.org/en-US/docs/Web/API/Headers) object from the headers in a Node.js
 * [`http.IncomingMessage`](https://nodejs.org/api/http.html#class-httpincomingmessage)/[`http2.Http2ServerRequest`](https://nodejs.org/api/http2.html#class-http2http2serverrequest).
 *
 * @param req The incoming request object
 * @returns A `Headers` object
 */
export function createHeaders(req: NodeServerRequest): Headers {
  return new Headers(createHeadersInit(req))
}

/**
 * Sends a [`Response`](https://developer.mozilla.org/en-US/docs/Web/API/Response) to the client using a Node.js
 * [`http.ServerResponse`](https://nodejs.org/api/http.html#class-httpserverresponse)/[`http2.Http2ServerResponse`](https://nodejs.org/api/http2.html#class-http2http2serverresponse)
 * object.
 * Connection-specific response headers are omitted when sending over HTTP/2.
 *
 * @param res The server response object
 * @param response The response to send
 */
export async function sendResponse(res: NodeServerResponse, response: Response): Promise<void> {
  await writeResponse(res, response)
}

type PendingResponseWrite =
  | { kind: 'stream'; body: ReadableStream<Uint8Array>; contentLength: number | undefined }
  | { kind: 'drain' }

function fitsWithoutBackpressure(res: NodeServerResponse, byteLength: number): boolean {
  return (
    byteLength <= (res.writableHighWaterMark || 16_384) && (res.socket?.writableLength ?? 0) === 0
  )
}

async function finishDrainedResponse(
  res: NodeServerResponse,
  lifecycle?: RequestLifecycle,
): Promise<void> {
  await waitForDrainOrClose(res)
  if (!(lifecycle?.closed ?? false) && !isNodeResponseClosed(res)) {
    res.end()
    lifecycle?.complete()
  } else {
    lifecycle?.close()
  }
}

function startResponseWrite(
  res: NodeServerResponse,
  response: Response,
  lifecycle?: RequestLifecycle,
): PendingResponseWrite | undefined {
  let fastPayload = getFastResponsePayload(response)
  if (fastPayload !== undefined) {
    return startFastResponseWrite(res, fastPayload, response, lifecycle)
  }

  let contentLength = writeResponseHead(res, response)
  let body = response.body
  if (body == null || res.req.method === 'HEAD') {
    if (body != null && typeof body.cancel === 'function' && !body.locked) {
      void body.cancel().catch(() => undefined)
    }
    res.end()
    lifecycle?.complete()
    return undefined
  }
  return { kind: 'stream', body, contentLength }
}

async function writeResponse(
  res: NodeServerResponse,
  response: Response,
  lifecycle?: RequestLifecycle,
): Promise<void> {
  if (isNodeResponseClosed(res) || (lifecycle?.closed ?? false)) {
    cancelUnconsumedResponseBody(response)
    lifecycle?.close()
    return
  }
  let pending: PendingResponseWrite | undefined
  try {
    pending = startResponseWrite(res, response, lifecycle)
  } catch (error) {
    cancelUnconsumedResponseBody(response)
    throw error
  }
  if (pending === undefined) return
  if (pending.kind === 'drain') {
    await finishDrainedResponse(res, lifecycle)
  } else {
    await writeResponseBody(res, pending.body, lifecycle, pending.contentLength)
  }
}

function isHttp1Response(res: NodeServerResponse): res is http.ServerResponse {
  return res.req.httpVersionMajor === 1
}

function getFastBodyByteLength(body: FastResponsePayload['body']): number | undefined {
  if (typeof body === 'string') return Buffer.byteLength(body)
  if (body instanceof Uint8Array) return body.byteLength
  if (body instanceof Blob) return body.size
  return undefined
}

function headersToRecord(source: Headers): Record<string, string | string[]> {
  let headers: Record<string, string | string[]> = {}
  for (let [key, value] of source) {
    if (key === 'set-cookie') {
      let existing = headers['set-cookie']
      if (existing === undefined) {
        headers['set-cookie'] = value
      } else if (Array.isArray(existing)) {
        existing.push(value)
      } else {
        headers['set-cookie'] = [existing, value]
      }
    } else if (key === '__proto__') {
      Object.defineProperty(headers, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      })
    } else {
      headers[key] = value
    }
  }
  return headers
}

function writeHttp2Head(
  res: http2.Http2ServerResponse,
  status: number,
  headers: Record<string, string | string[]>,
): void {
  removeConnectionSpecificHeaders(headers.connection, (name) => {
    delete headers[name]
  })
  // Node merges headers from writeHead() with headers already set by middleware.
  removeConnectionSpecificHeaders(res.getHeader('connection'), (name) => res.removeHeader(name))

  // HTTP/2 doesn't support status messages (RFC 7540 §8.1.2.4) and passing statusText emits a warning.
  res.writeHead(status, headers)
}

function startFastResponseWrite(
  res: NodeServerResponse,
  payload: FastResponsePayload,
  response: Response,
  lifecycle?: RequestLifecycle,
): PendingResponseWrite | undefined {
  let { status, statusText, body, headers, headersInit } = payload
  let bodyByteLength = getFastBodyByteLength(body)
  let isHead = res.req.method === 'HEAD'
  let isStreamingBody =
    body !== null && !isHead && (body instanceof Blob || body instanceof ReadableStream)
  // If `headers` is already materialized, `FastResponse` already applied the default Content-Type;
  // its absence means the caller explicitly deleted it.
  let defaultContentType = headers === undefined ? getFastDefaultContentType(body) : undefined
  let allowAutoLength =
    bodyByteLength !== undefined &&
    status >= 200 &&
    status !== 204 &&
    status !== 304 &&
    !res.hasHeader('content-length') &&
    !res.hasHeader('transfer-encoding') &&
    !res.hasHeader('trailer')

  let contentLength: number | undefined
  let hasNonAsciiHead = false

  let usedPlainFastPath = false
  if (
    isHttp1Response(res) &&
    headers === undefined &&
    (headersInit === undefined || isPlainHeadersRecord(headersInit))
  ) {
    let hasContentType = false
    let explicitContentLength: string | undefined
    let plainValid = true
    let plainNonAscii = statusText.length > 0 && nonAsciiRE.test(statusText)
    let plainAutoLength = allowAutoLength

    if (headersInit !== undefined) {
      let firstKey: string | undefined
      let seenKeys: Set<string> | undefined

      for (let key in headersInit) {
        if (!Object.hasOwn(headersInit, key)) continue
        let value = headersInit[key]
        // Non-string values (arrays, numbers, undefined) or untrimmed whitespace fall back to
        // `new Headers()` for spec-compliant coercion, trimming, and validation.
        if (
          typeof value !== 'string' ||
          (value.length > 0 &&
            (value.charCodeAt(0) <= 32 || value.charCodeAt(value.length - 1) <= 32))
        ) {
          plainValid = false
          break
        }
        let lower = key.toLowerCase()
        if (firstKey === undefined) {
          firstKey = lower
        } else if (seenKeys === undefined) {
          if (lower === firstKey) {
            plainValid = false
            break
          }
          seenKeys = new Set([firstKey, lower])
        } else if (seenKeys.has(lower)) {
          plainValid = false
          break
        } else {
          seenKeys.add(lower)
        }

        if (!plainNonAscii && nonAsciiRE.test(value)) {
          plainNonAscii = true
        }
        if (lower === 'content-type') {
          hasContentType = true
        } else if (lower === 'content-length') {
          plainAutoLength = false
          explicitContentLength = value
        } else if (lower === 'transfer-encoding' || lower === 'trailer') {
          plainAutoLength = false
        }
      }
    }

    if (plainValid) {
      usedPlainFastPath = true
      hasNonAsciiHead = plainNonAscii
      let autoContentType =
        defaultContentType !== undefined && !hasContentType ? defaultContentType : undefined
      let outHeaders: Record<string, string> | undefined = headersInit
      if (autoContentType !== undefined || plainAutoLength) {
        outHeaders = headersInit !== undefined ? { ...headersInit } : {}
        if (autoContentType !== undefined) outHeaders['Content-Type'] = autoContentType
        if (plainAutoLength) outHeaders['Content-Length'] = String(bodyByteLength)
      }

      if (outHeaders !== undefined) {
        res.writeHead(status, statusText, outHeaders)
      } else {
        res.writeHead(status, statusText)
      }
      if (isStreamingBody) {
        contentLength =
          explicitContentLength !== undefined
            ? parseContentLength(explicitContentLength)
            : bodyByteLength
      }
    }
  }

  if (!usedPlainFastPath) {
    let headersObj = headersToRecord(headers ?? new Headers(headersInit))
    if (defaultContentType !== undefined && headersObj['content-type'] === undefined) {
      headersObj['content-type'] = defaultContentType
    }
    if (
      allowAutoLength &&
      headersObj['content-length'] === undefined &&
      headersObj['transfer-encoding'] === undefined &&
      headersObj.trailer === undefined
    ) {
      headersObj['content-length'] = String(bodyByteLength)
    }

    if (isHttp1Response(res)) {
      if (typeof body === 'string') {
        hasNonAsciiHead =
          (statusText.length > 0 && nonAsciiRE.test(statusText)) ||
          hasNonAsciiHeaderValue(headersObj)
      }
      res.writeHead(status, statusText, headersObj)
    } else {
      writeHttp2Head(res, status, headersObj)
    }

    if (isStreamingBody) {
      contentLength =
        headersObj['content-length'] !== undefined
          ? parseContentLength(headersObj['content-length'])
          : bodyByteLength
    }
  }

  if (body === null || isHead) {
    if (body instanceof ReadableStream) {
      markFastResponseBodyUsed(response)
      void body.cancel().catch(() => undefined)
    }
    res.end()
    lifecycle?.complete()
    return undefined
  }

  markFastResponseBodyUsed(response)

  if (typeof body === 'string' || body instanceof Uint8Array) {
    // Node concatenates HTTP/1 headers and a string `res.end(body)` argument as UTF-8, which
    // would corrupt `0x80–0xFF` (`obs-text`) bytes in headers or `statusText`. Passing a Buffer
    // keeps headers Latin-1 encoded while writing the body as UTF-8.
    let chunk: string | Uint8Array =
      typeof body === 'string' && hasNonAsciiHead ? Buffer.from(body) : body
    if (fitsWithoutBackpressure(res, bodyByteLength!)) {
      res.end(chunk)
      lifecycle?.complete()
      return undefined
    }
    // @ts-expect-error - Node typings for http2 require a 2nd parameter to write but it's optional
    if (res.write(chunk) === false) {
      return { kind: 'drain' }
    }
    res.end()
    lifecycle?.complete()
    return undefined
  }

  return {
    kind: 'stream',
    body: body instanceof Blob ? body.stream() : body,
    contentLength,
  }
}

function hasNonAsciiHeaderValue(headers: Record<string, string | string[]>): boolean {
  for (let key in headers) {
    if (!Object.hasOwn(headers, key)) continue
    let value = headers[key]
    if (Array.isArray(value)) {
      for (let item of value) {
        if (nonAsciiRE.test(item)) return true
      }
    } else if (nonAsciiRE.test(value)) {
      return true
    }
  }
  return false
}

function parseContentLength(value: string | string[] | undefined): number | undefined {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return undefined
  let parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

function writeResponseHead(res: NodeServerResponse, response: Response): number | undefined {
  let headers = headersToRecord(response.headers)

  if (isHttp1Response(res)) {
    res.writeHead(response.status, response.statusText, headers)
  } else {
    writeHttp2Head(res, response.status, headers)
  }

  return response.body != null && res.req.method !== 'HEAD'
    ? parseContentLength(headers['content-length'])
    : undefined
}

function removeConnectionSpecificHeaders(
  connection: string | string[] | number | undefined,
  removeHeader: (name: string) => void,
): void {
  if (Array.isArray(connection)) connection = connection.join(',')

  if (typeof connection === 'string') {
    for (let name of connection.split(',')) {
      let headerName = name.trim().toLowerCase()
      if (headerName !== '') removeHeader(headerName)
    }
  }

  for (let name of http2ConnectionSpecificHeaders) {
    removeHeader(name)
  }
}

async function writeResponseBody(
  res: NodeServerResponse,
  body: ReadableStream<Uint8Array>,
  lifecycle?: RequestLifecycle,
  contentLength?: number,
): Promise<void> {
  let reader = body.getReader()
  let responseClosed = (lifecycle?.closed ?? false) || isNodeResponseClosed(res)
  let cancelBody: (() => void) | undefined

  if (lifecycle !== undefined) {
    if (responseClosed) {
      lifecycle.close()
      void reader.cancel().catch(() => undefined)
      return
    }
    lifecycle.responseReader = reader
  } else {
    if (responseClosed) {
      void reader.cancel().catch(() => undefined)
      return
    }
    cancelBody = () => {
      responseClosed = true
      void reader.cancel().catch(() => undefined)
    }
    res.once('close', cancelBody)
  }

  let isClosed = () => (lifecycle?.closed ?? responseClosed) || isNodeResponseClosed(res)
  let streamDone = false
  let streamErrored = false

  // Don't call `reader.releaseLock()` after consuming the body: `sendResponse` is the terminal
  // consumer, and Node's WHATWG stream implementation allocates a `TypeError` with a stack trace
  // on every `releaseLock()` call.
  try {
    if (isClosed()) return
    let result: ReadableStreamReadResult<Uint8Array>
    try {
      result = await reader.read()
    } catch (error) {
      streamErrored = true
      throw error
    }
    if (result.done) {
      streamDone = true
      if (!isClosed()) {
        res.end()
        lifecycle?.complete()
      }
      return
    }

    if (
      contentLength !== undefined &&
      result.value.byteLength === contentLength &&
      fitsWithoutBackpressure(res, result.value.byteLength)
    ) {
      if (!isClosed()) {
        res.end(result.value)
        lifecycle?.complete()
      }
      return
    }

    while (!isClosed()) {
      // @ts-expect-error - Node typings for http2 require a 2nd parameter to write but it's optional
      if (res.write(result.value) === false) {
        await waitForDrainOrClose(res)
        if (isClosed()) return
      }

      if (isClosed()) return
      try {
        result = await reader.read()
      } catch (error) {
        streamErrored = true
        throw error
      }
      if (result.done) {
        streamDone = true
        break
      }
    }
  } finally {
    if (lifecycle !== undefined) {
      lifecycle.responseReader = undefined
      if (isNodeResponseClosed(res) && !lifecycle.closed) {
        lifecycle.close()
      }
    } else if (cancelBody !== undefined) {
      res.removeListener('close', cancelBody)
    }
    if (!streamDone && !streamErrored) {
      void reader.cancel().catch(() => undefined)
    }
  }

  if (isClosed()) return

  res.end()
  lifecycle?.complete()
}

async function waitForDrainOrClose(res: NodeServerResponse): Promise<void> {
  if (isNodeResponseClosed(res)) return

  await new Promise<void>((resolve) => {
    function cleanup(): void {
      res.removeListener('close', onClose)
      res.removeListener('drain', onDrain)
    }

    function onClose(): void {
      cleanup()
      resolve()
    }

    function onDrain(): void {
      cleanup()
      resolve()
    }

    res.once('close', onClose)
    res.once('drain', onDrain)
  })
}
