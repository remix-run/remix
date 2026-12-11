Added `browserHmrChannel: 'fetch'` (or `{ mode: 'fetch', pathname?, publicUrl? }`) to `run()` and `fetch(request)` on the returned `NodeHmrRunner` to handle the browser HMR event stream as a Web Fetch handler without starting a separate HTTP server or allocating an extra port. Mount `runner.fetch(request)` before `createHmrReadyFetch()` to serve the EventSource stream on the same origin as your app so it stays connected across child restarts and works behind HTTPS dev proxies and strict Content Security Policies (`connect-src 'self'`, `upgrade-insecure-requests`).

```ts
const runner = run('./server.ts', {
  env: { ...process.env, PORT: String(appPort) },
  browserHmrChannel: 'fetch',
})

const appFetch = createHmrReadyFetch(
  runner,
  createFetchProxy(`http://127.0.0.1:${appPort}`, { xForwardedHeaders: true }),
)

const server = http.createServer(
  createRequestListener((request) => runner.fetch(request) ?? appFetch(request)),
)
```

`runner.fetch(request)` is present when `browserHmrChannel` is configured with `'fetch'` or `mode: 'fetch'` (and `undefined` otherwise), returning `null` for requests it does not handle. `browserHmrChannel: 'server'` is also accepted as shorthand for the default standalone server mode.
