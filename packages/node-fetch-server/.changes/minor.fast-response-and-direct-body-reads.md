Add `FastResponse` for high-throughput Node.js responses without patching `globalThis.Response`, and read buffered request bodies (`text()`, `json()`, `arrayBuffer()`, `bytes()`, and `blob()`) directly from incoming Node.js requests while keeping native `Request` instances.

`FastResponse` inherits from `Response.prototype` (so `instanceof Response` is `true` and `new Response(response.body, response)` works natively), enforces native `Response` constructor validation, and lazily materializes a native `Response` if body inspection or cloning methods are called. When returned to `serve()`, `createRequestListener()`, or `sendResponse()`, it writes string and binary payloads directly with `Content-Length` instead of allocating a `ReadableStream`.

```ts
import { FastResponse, serve } from '@remix-run/node-fetch-server'

let server = await serve({
  port: 3000,
  async fetch(request) {
    let data = await request.json()
    return FastResponse.json(data)
  },
})
```

`serve()` also uses a custom `http.IncomingMessage` subclass to read buffered request bodies directly from Node's HTTP parser without routing chunks through a `ReadableStream`, and tracks `pendingRequests` in a single request listener without registering extra per-request `close` listeners on synchronous responses.
