Return high-throughput Node.js responses without patching `globalThis.Response` using `FastResponse`, and get faster buffered request body reads (`text()`, `json()`, `arrayBuffer()`, `bytes()`, and `blob()`) across `serve()`, `createRequestListener()`, and `createRequest()` while keeping native `Request` instances.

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
