# `node-fetch-server` CHANGELOG

This is the changelog for [`node-fetch-server`](https://github.com/remix-run/remix/tree/main/packages/node-fetch-server). It follows [semantic versioning](https://semver.org/).

## v1.2.0

### Minor Changes

- Return high-throughput Node.js responses without patching `globalThis.Response` using `FastResponse`, and get faster buffered request body reads (`text()`, `json()`, `arrayBuffer()`, `bytes()`, and `blob()`) across `serve()`, `createRequestListener()`, and `createRequest()` while keeping native `Request` instances. ([#12510](https://github.com/remix-run/remix/pull/12510))

  `FastResponse` inherits from `Response.prototype` (`instanceof Response` is `true` and `new Response(response.body, response)` works natively), validates status, status text, null-body statuses, locked streams, iterable headers, and redirect arguments in the constructor (deferring plain-object header syntax validation until `.headers` is accessed or the response is sent), and lazily materializes a native `Response` when body inspection or cloning methods are called. When passed to `serve()`, `createRequestListener()`, or `sendResponse()`, string and binary payloads are written directly with `Content-Length`, and `Blob` and `ReadableStream` payloads stream directly without allocating a native `Response` or `Headers`.

  ```ts
  import { FastResponse, serve } from '@remix-run/node-fetch-server'

  let server = await serve({
    port: 3000,
    async fetch(request) {
      if (request.method === 'POST') {
        let data = await request.json()
        return FastResponse.json(data)
      }

      return new FastResponse('Hello, world!')
    },
  })
  ```

### Patch Changes

- Fix request/response stream lifecycle, HTTP/2 close detection, and shutdown edge cases in `createRequestListener()`, `sendResponse()`, `FastIncomingMessage`, and `serve()`: ([#12539](https://github.com/remix-run/remix/pull/12539))
  - Detect closed/destroyed HTTP/2 `Http2ServerResponse` streams via `res.stream.closed` / `res.stream.destroyed` (alongside HTTP/1 `res.closed` / `res.destroyed`) so `createRequestListener()`, `sendResponse()`, and `waitForDrainOrClose()` cancel streams and abort `request.signal` instead of hanging when an HTTP/2 stream is already closed.
  - Cancel unconsumed `ReadableStream` response bodies across `HEAD` requests with standard `Response`, `writeHead()` failures, `res.write()`/`res.end()` errors, `sendResponse()` calls on already-closed/destroyed responses, and dropped `onError()` responses (when the connection closes while `onError()` runs or headers were already sent).
  - Guard `RequestLifecycle.isAbortError()` with `this.#aborted` before checking the shared abort-reason set so another request's abort error cannot silently drop a healthy connection or stall graceful `serve().stop()`.
  - Settle pending `FastIncomingMessage` direct body reads (`request.text()`, `json()`, `bytes()`, `arrayBuffer()`, `blob()`) with an `AbortError` when Node dumps an unread request body (`_dump()`) or emits `'close'` prematurely, and skip direct mode when `_dumped` is already set.
  - Detach `onError` and attach a shared error-absorbing listener when cancelling an incomplete `request.body` stream or after an initial request error so late socket errors do not crash Node or retain buffered upload chunks, and avoid resuming `req` in `RequestBodySource.pull()` after a synchronous backpressure pause or abort.
  - Fix `serve()` `pendingRequests` tracking and `stop()` completion so `onRequestEnd()` decrements immediately when `res` has already closed without `res.destroyed === true`, and `server.stop()` waits for `pendingRequests` to reach `0` before resolving.

## v1.1.0

### Minor Changes

- Start Node.js HTTP and HTTPS servers with managed socket lifecycle and graceful shutdown using the new `serve()` helper, modeled after `Bun.serve()`. Calling `server.stop()` stops accepting new connections, closes idle and speculative zero-byte TCP/TLS sockets immediately, and waits for in-flight requests to finish; calling `server.stop(true)` closes all active connections immediately or escalates an in-progress graceful stop. ([#12491](https://github.com/remix-run/remix/pull/12491))

  ```ts
  import * as fs from 'node:fs'
  import { serve } from '@remix-run/node-fetch-server'

  let server = await serve({
    port: 3000,
    fetch(request) {
      return new Response(`Hello from ${new URL(request.url).pathname}`)
    },
  })

  // Graceful drain, or pass `true` to close active connections immediately
  await server.stop()

  // Pass `tls` options to serve over HTTPS using `node:https`
  let secureServer = await serve({
    port: 443,
    fetch(request) {
      return new Response(`Secure: ${request.url}`)
    },
    tls: {
      key: fs.readFileSync('private-key.pem'),
      cert: fs.readFileSync('certificate.pem'),
    },
  })
  ```

  `createTestServer()` in `@remix-run/node-fetch-server/test` now uses `serve()` under the hood so test servers close lingering connections immediately on teardown.

### Patch Changes

- HTTP/2 responses now omit connection-specific headers, including fields named by `Connection` within the same set of response headers. If the request listener cannot send an error response, it logs the write failure and closes the affected response. ([#12484](https://github.com/remix-run/remix/pull/12484))

- Improve request and response handling throughput in `createRequestListener()`, `createRequest()`, and `sendResponse()`. As part of this change, `sendResponse()` no longer releases its reader lock on the consumed `response.body` stream after writing, bodyless HTTP/1.x requests (with `Content-Length: 0` or neither `Content-Length` nor `Transfer-Encoding`) now leave `request.body` as `null` instead of wrapping an empty stream, and `createRequestListener()` now always constructs and passes a `Request` to handlers with `.length === 0` (such as rest-parameter handlers) and routes their errors through `onError` consistently with other handlers. ([#12450](https://github.com/remix-run/remix/pull/12450))

- Reject incoming requests with a literal backslash (`\`) in the URL path. `createRequestListener()` responds with `400 Bad Request` unless `onError` returns a custom response, and `createRequest()` throws. Percent-encoded backslashes (`%5C`) and backslashes in the query string are still accepted. ([#12368](https://github.com/remix-run/remix/pull/12368))

- Finish single-chunk responses that include a matching `Content-Length` header directly with `res.end(chunk)` instead of calling `res.write()` followed by a separate `res.end()`. ([#12463](https://github.com/remix-run/remix/pull/12463))

## v1.0.1

### Patch Changes

- `createRequest()` and `createRequestListener()` now validate the request host for every handler, including handlers that take no arguments. The effective host, whether it comes from the `host` option, a trusted `Forwarded` or `X-Forwarded-Host` header, HTTP/2 `:authority`, or `Host`, must be a hostname or bracketed IPv6 address with an optional port. Values with a path, query, fragment, userinfo, whitespace, or control characters, such as `example.com/../admin` or `user@example.com`, make `createRequest()` throw. `createRequestListener()` passes the error to `onError` and responds with `400 Bad Request` unless `onError` returns a response. An invalid trusted `X-Forwarded-Host` is rejected instead of falling back to `Host`. ([#12331](https://github.com/remix-run/remix/pull/12331))

## v1.0.0

### Major Changes

- First stable release.

## v0.14.2

### Patch Changes

- Use HTTP/2 `:authority` before `Host` when constructing request URLs. Requests whose `Host` and `:authority` identify different hosts now receive a 400 response by default from `createRequestListener()`, with custom responses supported through `onError`. Equivalent hostnames and default ports remain accepted.

- `createRequestListener()` now accepts request-only handlers separately from handlers that read client address information, so handlers such as `router.fetch` can be passed directly.

- Declare package modules as side-effect-free.

## v0.14.1

### Patch Changes

- Request handlers now receive native `Request` instances instead of lazy request objects that emulated native requests. This fixes compatibility with standard APIs like `new Request(request, init)` that rely on native `Request` internals.

## v0.14.0

### Minor Changes

- Added a `trustProxy` option to `createRequestListener()` and `createRequest()` so apps behind trusted reverse proxies can construct `request.url` from `Forwarded`, `X-Forwarded-Host`, and `X-Forwarded-Proto` headers. `createRequestListener()` also uses trusted `Forwarded` and `X-Forwarded-For` values for handler client address information (see #10874).

### Patch Changes

- Reject request body reads when clients abort uploads, and avoid writing fallback error responses after streaming response headers are already committed (see #11533 and #11534).

## v0.13.3

### Patch Changes

- Cancel unfinished streaming response bodies when the client connection closes before the response completes so user-provided `ReadableStream.cancel()` hooks run for aborted requests (see #11432).

- Drop handler responses when the client has already disconnected, and do not forward request abort errors from handlers or response streams to `onError` or write them to a closed socket (see #11431).

## v0.13.2

### Patch Changes

- Start writing the first response stream chunk immediately instead of waiting for another chunk. Streaming responses with a delayed second chunk now flush their initial data without unnecessary blocking.

## v0.13.1

### Patch Changes

- Improve request throughput so `node-fetch-server` is now on par with native `node:http` performance in the request-inspection benchmark, while preserving Fetch API request handlers. The main optimizations lazily materialize `Request` and `Headers` objects, specialize handlers by declared arity, avoid unnecessary client/request work on hot paths, and send single-chunk response bodies with less Web stream overhead. See the [`node-fetch-server` benchmarks](https://github.com/remix-run/remix/tree/main/packages/node-fetch-server#benchmarks) for current results.

## v0.13.0 (2025-12-18)

- Use the `:authority` header to set the URL of http/2 requests.

## v0.12.0 (2025-11-04)

- Use `tsc` directly instead of `esbuild` to build the package. This means modules in the `dist` directory now mirror the layout of modules in the `src` directory.

## v0.11.0 (2025-10-22)

- BREAKING CHANGE: Removed CommonJS build. This package is now ESM-only. If you need to use this package in a CommonJS project, you will need to use dynamic `import()`.

## v0.10.0 (2025-10-04)

- Fire `close` and `finish` listeners only once (#10757)

## v0.9.0 (2025-09-16)

- Support `statusText` in HTTP/1 responses (#10745)

## v0.8.1 (2025-09-11)

- Only abort `request.signal` when the connection closes before the response completes (see #10726)

## v0.8.0 (2025-07-24)

- Renamed package from `@mjackson/node-fetch-server` to `@remix-run/node-fetch-server`
- Handle backpressure correctly in response streaming

## v0.7.0 (2025-06-06)

- Add `/src` to npm package, so "go to definition" goes to the actual source
- Use one set of types for all built files, instead of separate types for ESM and CJS
- Build using esbuild directly instead of tsup

## v0.6.1 (2025-02-07)

- Update typings and docs for http2 support

## v0.6.0 (2025-02-06)

- Add http/2 support

```ts
import * as http2 from 'node:http2'
import { createRequestListener } from '@remix-run/node-fetch-server'

let server = http2.createSecureServer(options)

server.on(
  'request',
  createRequestListener((request) => {
    let url = new URL(request.url)

    if (url.pathname === '/') {
      return new Response('Hello HTTP/2!', {
        headers: {
          'Content-Type': 'text/plain',
        },
      })
    }

    return new Response('Not Found', { status: 404 })
  }),
)
```

## v0.5.1 (2025-01-25)

- Iterate manually over response bodies in `sendResponse` instead of using `for await...of`. This seems to avoid an issue where the iterator tries to read from a stream after the lock has been released.

## v0.5.0 (2024-12-09)

- Expose `createHeaders(req: http.IncomingMessage): Headers` API for creating headers from the headers of incoming request objects.
- Update `sendResponse` to use an object to add support for libraries such as express while maintaining `node:http` and `node:https` compatibility.

## v0.4.1 (2024-12-04)

- Fix low-level API example in the README

## v0.4.0 (2024-11-26)

- BREAKING: Change `createRequest` signature to `createRequest(req, res, options)` so the abort signal fires on the `res`'s "end" event instead of `req`

## v0.3.0 (2024-11-20)

- Added `createRequest(req: http.IncomingMessage, options): Request` and `sendResponse(res: http.ServerResponse, response: Response): Promise<void>` exports to assist with building custom fetch servers

## v0.2.0 (2024-11-14)

- Small perf improvement from avoiding accessing `req.headers` and reading `req.rawHeaders` instead
- Added CommonJS build

## v0.1.0 (2024-09-05)

- Initial release
