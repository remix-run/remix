Added fetch mode (`browserHmrChannel: 'fetch'` or `{ mode: 'fetch', pathname?, publicUrl? }`) to `run()` and `fetch(request)` on the returned `NodeHmrRunner` so you can host the browser HMR event stream on your own HTTP server instead of letting `node-hmr` start one internally.

`runner.fetch(request)` is present in fetch mode (and `undefined` otherwise), returning a `Response` for requests owned by the runner and `null` for everything else. You can mount it on its own port (as in `remix new` apps, keeping HTTP/1.1 connection pools separate and catching `HMR_PORT` conflicts before starting the app server) or on your main proxy server before `createHmrReadyFetch()` for same-origin EventSource connections behind HTTPS/HTTP/2 proxies and strict Content Security Policies (`connect-src 'self'`, `upgrade-insecure-requests`).

```ts
import { createFetchProxy } from 'remix/fetch-proxy'
import { serve } from 'remix/node-fetch-server'
import { createHmrReadyFetch, run } from 'remix/node-hmr'

// Same-origin on your main proxy server
const runner = run('./server.ts', {
  env: { ...process.env, PORT: String(appPort) },
  browserHmrChannel: 'fetch',
})

const appFetch = createHmrReadyFetch(
  runner,
  createFetchProxy(`http://127.0.0.1:${appPort}`, { xForwardedHeaders: true }),
)

const server = await serve({
  port: hmrProxyPort,
  fetch: (request) => runner.fetch(request) ?? appFetch(request),
})
```

`browserHmrChannel: 'server'` is also accepted as shorthand for the default server mode.
