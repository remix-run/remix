# node-fetch-server

Build Node.js servers with web-standard Fetch API primitives. `node-fetch-server` provides a `Bun.serve()`-aligned `serve()` helper with managed socket lifecycle and graceful shutdown, as well as lower-level adapters that convert Node's HTTP server interfaces into [`Request`](https://developer.mozilla.org/en-US/docs/Web/API/Request)/[`Response`](https://developer.mozilla.org/en-US/docs/Web/API/Response) flows.

## Features

- **Web Standards** - Standard [`Request`](https://developer.mozilla.org/en-US/docs/Web/API/Request) and [`Response`](https://developer.mozilla.org/en-US/docs/Web/API/Response) APIs
- **First-Class `serve()` Helper** - `Bun.serve()`-aligned API for HTTP and HTTPS (`tls`) with managed socket tracking and graceful shutdown via `stop()`
- **Node.js HTTP Integration** - Also works directly with existing `node:http`, `node:https`, and `node:http2` servers via `createRequestListener()`
- **Streaming Support** - Response support with `ReadableStream`
- **Opt-In `FastResponse`** - Drop-in `Response` subclass for high-throughput endpoints without patching `globalThis.Response`
- **Proxy Header Support** - Opt in to trusted `Forwarded`, `X-Forwarded-Host`, `X-Forwarded-Proto`, and `X-Forwarded-For` headers
- **Client Info** - Access to client connection info (IP address, port, and trusted proxy address)
- **TypeScript** - Full TypeScript support with type definitions

## Installation

```sh
npm i remix
```

## Usage

Use `serve()` to start a Node.js server for a fetch handler:

```ts
import { serve } from 'remix/node-fetch-server'

let server = await serve({
  port: 3000,
  async fetch(request) {
    let url = new URL(request.url)

    if (url.pathname === '/' && request.method === 'GET') {
      return new Response('Welcome to the User API! Try GET /api/users')
    }

    if (url.pathname === '/api/users' && request.method === 'GET') {
      return Response.json([
        { id: '1', name: 'Alice', email: 'alice@example.com' },
        { id: '2', name: 'Bob', email: 'bob@example.com' },
      ])
    }

    return new Response('Not Found', { status: 404 })
  },
})

console.log(`Server running at ${server.url.origin}`)
```

`serve()` accepts:

- `fetch` - A request handler `(request, client) => Response | Promise<Response>` (such as `router.fetch`)
- `port` - Port to listen on (defaults to `3000`; pass `0` for an ephemeral port)
- `hostname` - Network interface to bind to (for example `'127.0.0.1'` or `'0.0.0.0'`); when omitted, Node.js binds all available interfaces and `server.hostname` reports `'localhost'`
- `tls` - TLS options (`node:tls`) to serve over HTTPS using `node:https`
- `trustProxy` - Opt in to trusted reverse proxy headers
- `protocol` - Override the incoming `request.url` protocol (for example `'https'` or `'https:'`)
- `onError` - Custom error handler for request construction or handler errors
- `serverOptions` - Additional `node:http` server options (such as `keepAliveTimeout`)

The returned `FetchServer` exposes `port`, `hostname`, `url`, `protocol`, `pendingRequests`, `server`, `stop()`, `closeIdleConnections()`, `ref()`, `unref()`, and `Symbol.asyncDispose` (for `await using` cleanup).

### Graceful Shutdown

Call `server.stop()` to stop accepting new connections, immediately close idle and speculative (zero-byte) TCP/TLS connections, and wait for in-flight requests to finish. Pass `true` (`server.stop(true)`) to close all active connections immediately or escalate an in-progress graceful stop:

```ts
import { serve } from 'remix/node-fetch-server'

let server = await serve({
  port: 3000,
  fetch: handler,
})

let shuttingDown = false

async function shutdown() {
  if (shuttingDown) {
    await server.stop(true)
    return
  }

  shuttingDown = true

  let timeout = setTimeout(() => {
    void server.stop(true)
  }, 30_000)
  timeout.unref()

  await server.stop()
  clearTimeout(timeout)
}

process.on('SIGINT', () => {
  void shutdown()
})
process.on('SIGTERM', () => {
  void shutdown()
})
```

### Working with Request Data

Handle different types of request data using standard web APIs:

```ts
import { serve } from 'remix/node-fetch-server'

let server = await serve({
  port: 3000,
  async fetch(request) {
    let url = new URL(request.url)

    // Handle JSON data
    if (request.method === 'POST' && url.pathname === '/api/users') {
      try {
        let userData = await request.json()

        // Validate required fields
        if (!userData.name || !userData.email) {
          return Response.json({ error: 'Name and email are required' }, { status: 400 })
        }

        // Create user (your implementation)
        let newUser = {
          id: Date.now().toString(),
          ...userData,
        }

        return Response.json(newUser, { status: 201 })
      } catch {
        return Response.json({ error: 'Invalid JSON' }, { status: 400 })
      }
    }

    // Handle URL search params
    if (url.pathname === '/api/search') {
      let query = url.searchParams.get('q')
      let limit = Number.parseInt(url.searchParams.get('limit') || '10', 10)

      return Response.json({
        query,
        limit,
        results: [], // Your search results here
      })
    }

    return new Response('Not Found', { status: 404 })
  },
})
```

### Streaming Responses

Take advantage of web-standard streaming with `ReadableStream`:

```ts
import { serve } from 'remix/node-fetch-server'

let server = await serve({
  port: 3000,
  fetch(request) {
    if (new URL(request.url).pathname === '/stream') {
      let stream = new ReadableStream({
        async start(controller) {
          for (let i = 0; i < 5; i++) {
            controller.enqueue(new TextEncoder().encode(`Chunk ${i}\n`))
            await new Promise((resolve) => setTimeout(resolve, 1000))
          }
          controller.close()
        },
      })

      return new Response(stream, {
        headers: { 'Content-Type': 'text/plain' },
      })
    }

    return new Response('Not Found', { status: 404 })
  },
})
```

### Trusted Proxy Headers

If your app runs behind a trusted reverse proxy, Node.js sees the proxy connection instead of the original client connection. Enable `trustProxy` to use trusted proxy headers when constructing `request.url` and client information:

- `Forwarded: proto` and `X-Forwarded-Proto` can provide the original request protocol.
- `Forwarded: host` and `X-Forwarded-Host` can provide the original request host.
- `Forwarded: for` and `X-Forwarded-For` can provide the original client address.

Only enable this option when your server is reachable exclusively through a trusted proxy that overwrites these headers. Otherwise, clients can spoof the host, protocol, and client address.

```ts
import { serve } from 'remix/node-fetch-server'

let server = await serve({
  port: 3000,
  trustProxy: true,
  fetch: handler,
})
```

When `protocol` (or `createRequestListener()`'s `host`) is set, those fixed options take precedence over trusted proxy headers. For the host, `Forwarded` takes precedence over `X-Forwarded-Host`, followed by HTTP/2 `:authority`, `Host`, and finally `localhost`.

### Accessing Client Information

Get client connection details (IP address, family, port) via the second parameter of `fetch`. When `trustProxy` is enabled, `client.address` uses trusted `Forwarded` or `X-Forwarded-For` values when present:

```ts
import { serve } from 'remix/node-fetch-server'

let server = await serve({
  port: 3000,
  fetch(request, client) {
    console.log(`Request from ${client.address}:${client.port}`)

    if (isRateLimited(client.address)) {
      return new Response('Too Many Requests', { status: 429 })
    }

    return Response.json({
      message: 'Hello!',
      yourIp: client.address,
    })
  },
})
```

### HTTPS Support

Pass `tls` options to `serve()` to serve over HTTPS using `node:https`:

```ts
import * as fs from 'node:fs'
import { serve } from 'remix/node-fetch-server'

let server = await serve({
  port: 443,
  fetch: handler,
  tls: {
    key: fs.readFileSync('private-key.pem'),
    cert: fs.readFileSync('certificate.pem'),
  },
})

console.log(`HTTPS Server running at ${server.url.origin}`)
```

## Advanced Usage

### High-Throughput Responses (`FastResponse`)

For latency- or throughput-sensitive endpoints on Node.js, use `FastResponse` as a drop-in `Response` replacement without modifying `globalThis.Response`. When returned to `serve()`, `createRequestListener()`, or `sendResponse()`, `FastResponse` writes string and binary (`Uint8Array`, `ArrayBuffer`, `ArrayBufferView`) bodies directly with `Content-Length`, and streams `Blob` and `ReadableStream` bodies directly without allocating a native `Response` or `Headers`:

```ts
import { FastResponse, serve } from 'remix/node-fetch-server'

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

`FastResponse` inherits from `Response.prototype` (`instanceof Response` is `true`, `new Response(res.body, res)` works natively) and lazily materializes a native `Response` if body inspection or cloning methods (`.body`, `.clone()`, `.text()`, `.textStream()`, `.json()`, `.arrayBuffer()`, `.bytes()`, `.blob()`, `.formData()`) are accessed.

### Custom Node.js Servers (`createRequestListener`)

Use `createRequestListener()` when you want to attach a fetch handler to your own `node:http`, `node:https`, or `node:http2` server instance, or when you need to override the `host` portion of incoming `request.url` values:

```ts
import * as http from 'node:http'
import { createRequestListener } from 'remix/node-fetch-server'

let server = http.createServer(
  createRequestListener(handler, {
    host: process.env.HOST,
  }),
)

server.listen(3000, () => {
  console.log('Server running at http://localhost:3000')
})
```

Request URLs use HTTP/2 `:authority` when present, falling back to `Host`. If both are present, each must be valid and identify the same host, even when deployment options override the request URL. Hostnames and default ports are normalized before comparison.

Use a hostname with an optional port, such as `api.example.com:8080`, or a bracketed IPv6 address such as `[::1]:3000`. Invalid URL hosts make `createRequest()` throw; `createRequestListener()` calls `onError` and defaults to 400 when it returns no response. Note that `createRequestListener()`'s `host` option overrides `request.url`, whereas `serve()`'s `hostname` option controls the network interface the server binds to.

When sending HTTP/2 responses, `createRequestListener()` and `sendResponse()` omit connection-specific headers. A `Connection` value in the Fetch response applies to that response's headers. A `Connection` value queued by Node middleware applies to the headers queued by Node middleware.

### Low-level API

For more control over request/response handling, use `createRequest()` and `sendResponse()`:

```ts
import * as http from 'node:http'
import { createRequest, sendResponse } from 'remix/node-fetch-server'

let server = http.createServer(async (req, res) => {
  // Convert Node.js request to Fetch API Request
  let request = createRequest(req, res, { host: process.env.HOST })

  try {
    // Add custom headers or middleware logic
    let startTime = Date.now()

    // Process the request with your handler
    let response = await handler(request)
    // Make sure the response is mutable
    response = new Response(response.body, response)

    // Add response timing header
    let duration = Date.now() - startTime
    response.headers.set('X-Response-Time', `${duration}ms`)

    // Send the response
    await sendResponse(res, response)
  } catch (error) {
    console.error('Server error:', error)
    res.writeHead(500, { 'Content-Type': 'text/plain' })
    res.end('Internal Server Error')
  }
})

server.listen(3000)
```

The low-level API provides:

- `createRequest(req, res, options)` - Converts Node.js IncomingMessage to web Request
- `sendResponse(res, response)` - Sends web Response using Node.js ServerResponse

This is useful for:

- Building custom middleware systems
- Integrating with existing Node.js code
- Implementing custom error handling
- Performance-critical applications

## Migration from Express

Transitioning from Express? Here's a comparison of common patterns:

### Basic Routing

```ts
// Express
let app = express()

app.get('/users/:id', async (req, res) => {
  let user = await db.getUser(req.params.id)
  if (!user) {
    return res.status(404).json({ error: 'User not found' })
  }
  res.json(user)
})

app.listen(3000)

// node-fetch-server
import { serve } from 'remix/node-fetch-server'

let server = await serve({
  port: 3000,
  async fetch(request) {
    let url = new URL(request.url)
    let match = url.pathname.match(/^\/users\/(\w+)$/)

    if (match && request.method === 'GET') {
      let user = await db.getUser(match[1])
      if (!user) {
        return Response.json({ error: 'User not found' }, { status: 404 })
      }
      return Response.json(user)
    }

    return new Response('Not Found', { status: 404 })
  },
})
```

## Demos

The [`demos` directory](https://github.com/remix-run/remix/tree/main/packages/node-fetch-server/demos) contains working demos:

- [`demos/http2`](https://github.com/remix-run/remix/tree/main/packages/node-fetch-server/demos/http2) - HTTP/2 server with TLS certificates

## Related Packages

- [`fetch-proxy`](https://github.com/remix-run/remix/tree/main/packages/fetch-proxy) - Build HTTP proxy servers using the web fetch API

## Benchmarks

<!-- Update with `pnpm run bench:update-readme` -->
<!-- benchmarks:start -->

Last updated: 2026-11-25T20:38:11.507Z

Environment: Darwin 25.6.0, Apple M5 Pro, Node.js v24.18.0

Command: `wrk -t12 -c400 -d30s`

### Raw Throughput

Simple HTML response benchmarks.

| Server                    |   Version | Requests/sec | Avg latency | Transfer/sec |
| ------------------------- | --------: | -----------: | ----------: | -----------: |
| `node:http`               | `24.18.0` |     `46,574` |    `8.50ms` |     `9.55MB` |
| `express`                 |   `5.2.1` |     `44,543` |    `8.88ms` |    `10.75MB` |
| `remix/node-fetch-server` |   `1.0.1` |     `41,956` |   `10.96ms` |     `8.52MB` |

### Small Body

POST benchmarks that read the request method, headers, and a small body.

| Server                    |   Version | Requests/sec | Avg latency | Transfer/sec |
| ------------------------- | --------: | -----------: | ----------: | -----------: |
| `node:http`               | `24.18.0` |     `43,264` |    `9.14ms` |     `8.75MB` |
| `express`                 |   `5.2.1` |     `39,863` |    `9.93ms` |     `9.50MB` |
| `remix/node-fetch-server` |   `1.0.1` |     `35,262` |   `11.64ms` |     `7.06MB` |

### Large Body

POST benchmarks that read the request method, headers, and a 1 MB body.

| Server                    |   Version | Requests/sec | Avg latency | Transfer/sec |
| ------------------------- | --------: | -----------: | ----------: | -----------: |
| `express`                 |   `5.2.1` |      `1,516` |  `287.85ms` |   `377.61KB` |
| `node:http`               | `24.18.0` |      `1,310` |  `313.36ms` |   `277.65KB` |
| `remix/node-fetch-server` |   `1.0.1` |      `1,234` |  `314.62ms` |   `259.06KB` |

<!-- benchmarks:end -->

## License

See [LICENSE](https://github.com/remix-run/remix/blob/main/LICENSE)
