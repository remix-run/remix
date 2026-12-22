# `node-hmr` CHANGELOG

This is the changelog for [`node-hmr`](https://github.com/remix-run/remix/tree/main/packages/node-hmr). It follows [semantic versioning](https://semver.org/).

## v1.1.0

### Minor Changes

- Added fetch mode (`browserHmrChannel: 'fetch'` or `{ mode: 'fetch', pathname?, publicUrl? }`) to `run()` and `fetch(request)` on the returned `NodeHmrRunner` so you can host the browser HMR event stream on your own HTTP server instead of letting `node-hmr` start one internally. ([#12543](https://github.com/remix-run/remix/pull/12543))

  `runner.fetch(request)` is present in fetch mode (and `undefined` otherwise), returning a `Response` for requests owned by the runner and `null` for everything else. You can mount it on its own port (as in `remix new` apps, keeping HTTP/1.1 connection pools separate and catching `HMR_PORT` conflicts before starting the app server) or on your main proxy server before `createHmrReadyFetch()` for same-origin EventSource connections behind HTTPS/HTTP/2 proxies and strict Content Security Policies (`connect-src 'self'`, `upgrade-insecure-requests`).

  ```ts
  import { createFetchProxy } from 'remix/fetch-proxy'
  import { serve } from 'remix/node-fetch-server'
  import { createHmrReadyFetch, run } from 'remix/node-hmr'

  // Same-origin on your main proxy server
  const hmrRunner = run('./server.ts', {
    env: { ...process.env, PORT: String(appPort) },
    browserHmrChannel: 'fetch',
  })

  const hmrProxyFetch = createHmrReadyFetch(
    hmrRunner,
    createFetchProxy(`http://127.0.0.1:${appPort}`, { xForwardedHeaders: true }),
  )

  const hmrProxyServer = await serve({
    port: hmrProxyPort,
    fetch: (request) => hmrRunner.fetch(request) ?? hmrProxyFetch(request),
  })
  ```

- Added the `browserHmrChannel.publicUrl` option to `run()` to set the EventSource URL or path advertised to browser HMR clients. Apps running behind an external reverse proxy can advertise a same-origin path (such as `'/hmr'`) or a mounted path prefix without overriding `channel.url` in the child process. ([#12543](https://github.com/remix-run/remix/pull/12543))

  ```ts
  import { run } from 'remix/node-hmr'

  const hmrRunner = run('./server.ts', {
    browserHmrChannel: { port: 44101, publicUrl: '/hmr' },
  })
  ```

### Patch Changes

- Child servers that shut down on `SIGINT` or `SIGTERM` by closing their own handles without calling `process.exit()` now exit cleanly instead of hanging during HMR restarts or waiting for a forced kill on runner shutdown. Apps that register shutdown cleanup with `process.once()` also finish async cleanup before the child exits. ([#12559](https://github.com/remix-run/remix/pull/12559))

- Fixing a syntax error or other module load failure in a nested module during startup or restart now restarts the dev server automatically. Previously, edits to files outside the entry directory could be missed while waiting to recover from a load failure. ([#12571](https://github.com/remix-run/remix/pull/12571))

## v1.0.2

### Patch Changes

- Prevent idle browser HMR streams from timing out in HTTP clients and proxies by sending an SSE comment every 30 seconds. ([#12471](https://github.com/remix-run/remix/pull/12471))

## v1.0.1

### Patch Changes

- Fix cases where the dev server could stop responding to requests, miss file changes, or crash: ([#12198](https://github.com/remix-run/remix/pull/12198))
  - Requests waiting on `createHmrReadyFetch()` no longer hang forever when a restart is requested while a hot update is still being accepted, for example when an accept handler asks for a restart because a component module's client entries changed.
  - A file change made right after the server reports ready is no longer missed. `ready()` now also waits until newly watched directories are being watched.
  - Changes to the files a server module imports are no longer missed after that module is hot updated. Previously the runner stopped watching the module's unchanged imports once the update was accepted.
  - Changes to watched server files are no longer missed after the runner stops watching a directory that contains another watched directory.
  - A file watcher error is now logged instead of crashing the dev server.

- Changing files while the previous server process is still shutting down no longer starts an extra server process that keeps running in the background. The runner now spawns a single replacement once the previous process exits. ([#12199](https://github.com/remix-run/remix/pull/12199))

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`terminal@1.0.0`](https://github.com/remix-run/remix/releases/tag/terminal@1.0.0)

## v0.2.1

### Patch Changes

- Declare which package modules have side effects.

- Bumped `@remix-run/*` dependencies:
  - [`terminal@0.1.2`](https://github.com/remix-run/remix/releases/tag/terminal@0.1.2)

## v0.2.0

### Minor Changes

- BREAKING CHANGE: Custom browser HMR update events now carry JSON data in a `data` record instead of top-level `timestamp` and `updates` fields (see #11706).

  Apps using the standard asset server and `createBrowserHmrChannel()` integration need no changes to their event handling. Give each tool a separate key in the record, for example `{ type: 'update', data: { 'my-tool@1': { version: 1 } } }`. `node-hmr` forwards this data unchanged to browser clients in a `{ type: 'browser:update', data }` event.

  ```diff
   channel.onFileEvents(async () => [
     {
       type: 'update',
  -    timestamp,
  -    updates,
  +    data: { 'my-tool@1': { timestamp, updates } },
     },
   ])
  ```

## v0.1.0

### Minor Changes

- Added the initial `@remix-run/node-hmr` package for supervising Node.js applications in development with an `import.meta.hot` API and optional parent-owned browser HMR coordination through `browserHmrChannel`.
