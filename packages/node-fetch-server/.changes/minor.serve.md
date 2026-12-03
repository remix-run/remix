Start Node.js HTTP and HTTPS servers with managed socket lifecycle and graceful shutdown using the new `serve()` helper, modeled after `Bun.serve()`. Calling `server.stop()` stops accepting new connections, closes idle and speculative zero-byte TCP/TLS sockets immediately, and waits for in-flight requests to finish; calling `server.stop(true)` closes all active connections immediately or escalates an in-progress graceful stop.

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
