Added `browserHmrChannel: 'fetch'` (or `{ mode: 'fetch', pathname?, publicUrl? }`) to `run()` and `fetch(request)` on the returned `NodeHmrRunner` to handle the browser HMR event stream as a Web Fetch handler without starting a separate HTTP server or allocating an extra port. `createHmrReadyFetch()` automatically serves `runner.fetch(request)` before waiting on child readiness, putting the EventSource stream on the same origin as your app so it works during child restarts, behind HTTPS dev proxies, and under strict Content Security Policies (`connect-src 'self'`, `upgrade-insecure-requests`).

```ts
const runner = run('./server.ts', {
  env: { ...process.env, PORT: String(appPort) },
  browserHmrChannel: 'fetch',
})

const server = http.createServer(
  createRequestListener(
    createHmrReadyFetch(
      runner,
      createFetchProxy(`http://127.0.0.1:${appPort}`, { xForwardedHeaders: true }),
    ),
  ),
)
```

`runner.fetch(request)` is present when `browserHmrChannel` is configured with `mode: 'fetch'`, and can also be called directly in custom parent servers without `createHmrReadyFetch()`, returning `null` for requests it does not handle.
