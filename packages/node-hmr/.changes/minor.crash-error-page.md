Added a `503` recovery page to `createHmrReadyFetch()`, enabled by default (`errorPage: true`). When the supervised child server exits unexpectedly, document navigations (`Sec-Fetch-Mode: navigate`) receive a `503` HTML page displaying the captured server error (or directing you to the terminal if the process exited without an uncaught exception) instead of hanging indefinitely. With browser HMR enabled, `GET` navigations reload automatically once a replacement server is ready, including after a failed first startup or when the fix finishes before the page connects. Non-`GET` navigations and runners with `browserHmrChannel: false` receive a static `503` error page. Asset requests, HTML frame fetches, normal starts and restarts, and responses from a living application keep their existing behavior. Pass `{ errorPage: false }` to disable the recovery page:

```ts
let fetchWhenReady = createHmrReadyFetch(hmrRunner, proxyFetch, {
  errorPage: false,
})
```

For custom crash handling, `runner.ready()` now accepts `{ rejectOnCrash?: boolean, signal?: AbortSignal }`, rejecting with the exported `HmrServerExitedError` (`exitCode`, `signal`, and `cause` when a fatal child error was captured) after an unexpected child exit. `runner.getBrowserHmrUrl()` returns the parent event stream URL without requiring a healthy child (synchronously in `'fetch'` mode or when browser HMR is disabled, and as a promise in `'server'` mode). Replacements after unexpected exits also advance `runner.generation` so interrupted safe requests can retry against the fixed server.
