# bun-hmr

Run Bun applications with Hot Module Reloading.

## Features

- **HMR Runtime**: Provides an `import.meta.hot` API for modules that can handle hot updates
- **Source Transforms**: Apply source transforms to automatically insert `import.meta.hot` usage
- **Restart Fallback**: Restarts the child Bun process when updates aren't accepted
- **Fetch Proxy Support**: Wrap fetch handlers so requests are delayed/retried during server updates/restarts
- **Browser HMR Integration**: Optionally hosts browser HMR coordination that survives child restarts

## Installation

```sh
npm i remix
```

## Usage

Create a development script that starts your app server with HMR enabled:

```ts
// hmr.ts
import { run } from 'remix/bun-hmr'

run('./server.ts')
```

Modules can accept updates through [`import.meta.hot`](#importmetahot). Changes that aren't accepted restart the app server.

Then run the script with Bun:

```json
{
  "scripts": {
    "hmr": "NODE_ENV=development bun hmr.ts"
  }
}
```

The runner manages updates and restarts. Run it without Bun's `--hot` or `--watch` flags.

## Source Transforms

Source transforms are optional functions that change module source code before it is loaded. They can add `import.meta.hot` calls automatically, so application modules can accept updates without handwritten HMR code.

Transforms run on the ES modules managed by `bun-hmr`, before its own HMR analysis and instrumentation. CommonJS modules use Bun's native loader and are not passed through these transforms.

For example, [Remix component HMR](https://github.com/remix-run/remix/tree/main/packages/component-hmr) provides a transform module (`remix/component-hmr/bun-hmr`) that lets components update while preserving their state:

```ts
// hmr.ts
import { run } from 'remix/bun-hmr'

run('./server.ts', {
  transforms: ['remix/component-hmr/bun-hmr'],
})
```

You can also write your own transform module and reference it by file path or package specifier. Each transform module default-exports a function that receives source code and the original module URL:

```ts
// hmr-transform.ts
import type { HmrTransform } from 'remix/bun-hmr'

const transform: HmrTransform = (source, { moduleUrl }) => {
  if (!moduleUrl.endsWith('.tsx')) return
  return { code: source }
}

export default transform
```

Relative paths and package specifiers resolve from the runner's `cwd`, which defaults to the current working directory. Modules are imported once per child process. Their functions run when the HMR loader loads an ES module, including accepted updates.

List multiple transforms in the order you want them to run:

```ts
// hmr.ts
import { run } from 'remix/bun-hmr'

run('./server.ts', {
  transforms: ['./hmr-instrument.ts', 'remix/component-hmr/bun-hmr'],
})
```

Each function receives the previous transform's output. It can return `{ code, map }`, return nothing to preserve the input, or return a promise for either result. HMR analysis runs after all transforms finish, so imports and acceptance code introduced by transforms are included.

Return a source map when your transform changes source locations. Each map should relate the returned code to that function's input, using the provided module URL as the source name. The runner composes these maps so stack traces point back to the original file. A transform that changes code without providing a map breaks the connection to earlier source locations.

Changes to the development script or its transform modules require restarting the runner. Application modules are tracked through the application module graph.

## Fetch Proxy Support

During development, server updates can briefly leave your app unable to handle requests. In a server-only context, requests may be rejected while the child server is restarting. In a browser context, the browser may refresh or revalidate at the same time as a server restart, which can result in failed requests or a broken page.

A stable proxy server can avoid this by continuing to listen on the public port while `bun-hmr` updates the child server behind it. `createHmrReadyFetch()` works with any fetch handler, so you can compose it with `createFetchProxy()` from [`remix/fetch-proxy`](https://github.com/remix-run/remix/tree/main/packages/fetch-proxy) to forward requests to the child server while delaying or retrying requests during updates.

```ts
// hmr.ts
import * as http from 'node:http'

import { createFetchProxy } from 'remix/fetch-proxy'
import { run, createHmrReadyFetch } from 'remix/bun-hmr'
import { createRequestListener } from 'remix/node-fetch-server'

const hmrProxyPort = 44100
const appPort = 44101

const hmrRunner = run('./server.ts', {
  env: {
    ...process.env,
    PORT: String(appPort),
  },
})

const proxyFetch = createFetchProxy(`http://127.0.0.1:${appPort}`, {
  xForwardedHeaders: true,
})

const server = http.createServer(createRequestListener(createHmrReadyFetch(hmrRunner, proxyFetch)))

server.listen(hmrProxyPort)
```

Because the proxy sets forwarded origin headers, the child app server should trust them while supervised by `bun-hmr`:

```ts
// server.ts
const isHmr = process.env.REMIX_BUN_HMR === '1'
const server = http.createServer(createRequestListener(handler, { trustProxy: isHmr }))
```

This lets `cop()` and `csrf()` recognize same-origin form submissions.

By default, `createHmrReadyFetch()` retries `GET` and `HEAD` requests when the wrapped fetch handler throws or returns a `502`, `503`, or `504` response, but only if the server updated or restarted while the request was in flight. You can customize this policy with `shouldRetry`:

```ts
let fetchWhenReady = createHmrReadyFetch(hmrRunner, proxyFetch, {
  shouldRetry({ request, response }) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return false

    return response === undefined || [502, 503, 504].includes(response.status)
  },
})
```

When the child exits unexpectedly, browser document navigations receive a `503` error page showing the captured server error and automatically reload once the server recovers (for `GET` requests with browser HMR enabled). Non-navigation requests such as assets and frame fetches continue waiting for a healthy server. Pass `errorPage: false` to disable the error page and wait for all requests instead:

```ts
let fetchWhenReady = createHmrReadyFetch(hmrRunner, proxyFetch, {
  errorPage: false,
})
```

## Browser HMR Integration

`bun-hmr` can coordinate browser-facing HMR alongside server HMR. The parent process hosts the browser event stream, tracks files reported by asset servers in the child process, sends matching file events back to the child runtime, and emits the resulting browser updates to connected clients.

This is co-ordinated through the use of a browser HMR channel which can be created within the app server when running in `bun-hmr` via the `remix/bun-hmr/runtime` import:

```ts
import { createBrowserHmrChannel } from 'remix/bun-hmr/runtime'

let browserHmrChannel = await createBrowserHmrChannel()
```

The `remix/bun-hmr/runtime` API is only available inside a child process supervised by `bun-hmr`. Importing it outside `bun-hmr` throws. Supervised child processes automatically receive the `REMIX_BUN_HMR` environment variable which you can check before dynamically importing the runtime API:

```ts
if (process.env.REMIX_BUN_HMR) {
  let { createBrowserHmrChannel } = await import('remix/bun-hmr/runtime')
  let browserHmrChannel = await createBrowserHmrChannel()
}
```

A browser HMR channel is scoped to the current child process. It gives browser HMR tooling an EventSource URL, a way to report the files it wants watched, and a way to respond to file changes with browser HMR events.

Browser asset servers can use this API to co-ordinate browser HMR with the server, for example, [`remix/assets`](https://github.com/remix-run/remix/tree/main/packages/assets) via its `hmr` option to `createAssetServer`:

```ts
// app/assets.ts
import { createAssetServer } from 'remix/assets'

let isDevelopment = process.env.NODE_ENV === 'development'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  denyFiles: ['app/**/*.test.*'],
  hmr:
    isDevelopment && process.env.REMIX_BUN_HMR
      ? async () => (await import('remix/bun-hmr/runtime')).createBrowserHmrChannel()
      : undefined,
  watch: isDevelopment,
})
```

When `bun-hmr` hot updates or restarts server code in a way that should refresh server-rendered UI, it sends a `server:update` event to connected clients.

Call `emitServerReady()` when your app server is ready to receive requests. This lets the parent process delay browser `server:update` events until a restarted app server has finished listening:

```ts
// server.ts
server.listen(port, () => {
  if (process.env.REMIX_BUN_HMR) {
    import('remix/bun-hmr/runtime').then((bunHmr) => bunHmr.emitServerReady())
  }
})
```

### Serving the Browser HMR Event Stream

To host the browser HMR event stream on your own HTTP server, pass `browserHmrChannel: 'fetch'` (or `{ mode: 'fetch', ... }`) to `run()`. This exposes `runner.fetch(request)`, which returns a `Response` for requests owned by the runner and `null` for everything else.

For local HTTP/1.1 development, serve it on a separate port so persistent EventSource streams do not share the browser's per-origin HTTP/1.1 connection limit with your app's own requests:

```ts
// hmr.ts
import { serve } from 'remix/node-fetch-server'
import { run } from 'remix/bun-hmr'

let hmrRunner: ReturnType<typeof run> | undefined

const hmrEventServer = await serve({
  port: 44101,
  hostname: '127.0.0.1',
  fetch(request) {
    let response = hmrRunner?.fetch?.(request)
    if (!response) return new Response(null, { status: 404 })
    response.headers.set('Access-Control-Allow-Origin', '*')
    return response
  },
})

hmrRunner = run('./server.ts', {
  transforms: ['remix/component-hmr/bun-hmr'],
  browserHmrChannel: {
    mode: 'fetch',
    pathname: '/hmr',
    publicUrl: `http://127.0.0.1:${hmrEventServer.port}/hmr`,
  },
})
```

You can also serve the event stream from your main proxy server on the same origin by passing `browserHmrChannel: 'fetch'`. This avoids allocating an extra port and works behind HTTPS/HTTP/2 proxies and strict Content Security Policies (`connect-src 'self'`, `upgrade-insecure-requests`). Mount `hmrRunner.fetch(request)` before `createHmrReadyFetch()` so EventSource connections attach immediately without waiting for child restarts:

```ts
// hmr.ts
const hmrRunner = run('./server.ts', {
  env: {
    ...process.env,
    PORT: String(appPort),
  },
  transforms: ['remix/component-hmr/bun-hmr'],
  browserHmrChannel: 'fetch',
})

const appFetch = createHmrReadyFetch(hmrRunner, proxyFetch)
const handler = (request: Request) => hmrRunner.fetch(request) ?? appFetch(request)
```

In fetch mode, the stream defaults to `'/__remix_hmr'` and can be customized with `pathname` and `publicUrl`.

When `browserHmrChannel` is omitted (or set to `'server'` / `{ mode: 'server' }`), `bun-hmr` starts its own `http://127.0.0.1:<port>/hmr` server automatically. If an external reverse proxy routes a same-origin path to that server, pass `publicUrl` to control the URL advertised to browser clients:

```ts
// hmr.ts
const hmrRunner = run('./server.ts', {
  browserHmrChannel: { port: 44101, publicUrl: '/hmr' },
})
```

## File Watching

The file system is watched automatically so server source changes can hot update or restart the child process.

You can optionally provide an array of glob patterns to the `watch.ignore` option.

```ts
import { run } from 'remix/bun-hmr'

run('./server.ts', {
  watch: {
    ignore: ['**/node_modules/**'],
  },
})
```

You can also configure polling behavior. Polling defaults to `true` on macOS and Windows, and `false` elsewhere:

```ts
import { run } from 'remix/bun-hmr'

run('./server.ts', {
  watch: {
    poll: true,
    pollInterval: 100,
  },
})
```

## `import.meta.hot`

The `import.meta.hot` API provided by `bun-hmr` is a small runtime contract for modules that can handle updates without restarting the process. It is primarily intended for transforms like [remix/component-hmr](https://github.com/remix-run/remix/tree/main/packages/component-hmr), but it can also be used directly.

To type `import.meta.hot`, add the HMR types to your TypeScript config:

```json
{
  "compilerOptions": {
    "types": ["remix/bun-hmr/types"]
  }
}
```

HMR accept calls are statically analyzed. Write them directly as `import.meta.hot.accept(...)`. Dependency accepts must use string literals or arrays of string literals. Do not alias `import.meta.hot` or pass dynamically constructed dependency lists.

```ts
if (import.meta.hot) {
  import.meta.hot.accept()
}
```

For consistency with browser HMR environments, `bun-hmr` also implements `import.meta.hot.on(...)`, but no events are fired in server modules.

### Accepting updates

Calling `accept()` makes the current module an HMR boundary. When the module changes, `bun-hmr` evaluates the updated module and calls your callback with its exports.

```ts
export let value = 1

if (import.meta.hot) {
  import.meta.hot.accept((module) => {
    if (typeof module.value !== 'number') {
      import.meta.hot?.invalidate('Updated module no longer exports value')
      return
    }

    value = module.value
  })
}
```

You can also accept updates from direct dependencies.

```ts
import { value } from './value.ts'

let currentValue = value

export function readValue() {
  return currentValue
}

if (import.meta.hot) {
  import.meta.hot.accept('./value.ts', (module) => {
    if (typeof module.value !== 'number') {
      import.meta.hot?.invalidate('Updated dependency no longer exports value')
      return
    }

    currentValue = module.value
  })
}
```

Multiple dependencies can be accepted at once. The callback receives an array where only the changed dependency is defined.

```ts
if (import.meta.hot) {
  import.meta.hot.accept(['./one.ts', './two.ts'], ([oneModule, twoModule]) => {
    // oneModule is defined when ./one.ts changed.
    // twoModule is defined when ./two.ts changed.
  })
}
```

Accept callbacks on the same module run one at a time. If a callback returns a promise, the next update handled by that module waits for it to finish. Callbacks on separate modules can run concurrently.

### Cleaning up

Register cleanup that should run before the module is replaced or disposed.

When an update replaces several modules, `bun-hmr` finishes their cleanup before evaluating the replacements. It awaits each cleanup callback and runs it once, even when several importers accept the same updated dependency.

```ts
let interval = setInterval(refreshCache, 30_000)

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    clearInterval(interval)
  })
}
```

The `data` object is preserved across updates for the same module. Use it for small pieces of state.

```ts
let count = Number(import.meta.hot?.data.count ?? 0)

export function increment() {
  count++
}

if (import.meta.hot) {
  import.meta.hot.dispose((data) => {
    data.count = count
  })
}
```

### Invalidating updates

Call `invalidate()` inside an accept callback when the update cannot be applied safely. `bun-hmr` falls back to a process restart.

```ts
if (import.meta.hot) {
  import.meta.hot.accept((module) => {
    if (typeof module.value !== 'number') {
      import.meta.hot?.invalidate('Updated module no longer exports value')
      return
    }
  })
}
```

## Bun Compatibility

### Source transforms and other plugins

`bun-hmr` installs a Bun runtime plugin internally. When an application module is updated, that plugin gives the new version a distinct module identifier and rewrites imports so Bun loads the updated code. This lets accepted updates replace individual modules while the rest of the application keeps running.

If you need to change application source before it runs, use the [`transforms` option](#source-transforms). These functions run before `bun-hmr` analyses the module's imports and `import.meta.hot` calls, so code they introduce is included when deciding how to handle an update. Node's module customisation hooks are not used by this package.

Other Bun plugins can have their own rules for resolving imports and loading source. `bun-hmr` does not coordinate those rules with its update handling, so imports loaded by another plugin are outside its HMR support. This also applies to virtual modules, where a plugin supplies module contents without a corresponding source file on disk.

### Bare-package `require()` calls

Bun skips runtime plugin hooks for bare-package imports made with `require()`, such as `require('some-package')`. This also affects `require` functions created with `createRequire()`. As a result, the package loaded by that call and its dependencies may be missing from the watched files. If you edit one of those files and the app keeps serving the old version, restart the development runner manually.

### Native file watching

On macOS, starting native file watchers with Bun for a large module graph can block the supervisor long enough for the app's browser HMR channel request to time out. This is a [known Bun issue](https://github.com/oven-sh/bun/issues/34160).

The runner defaults to polling on macOS to avoid this failure. Polling checks files periodically, so it can use more resources than native watching and adds some delay before an edit is detected. The polling interval defaults to 100 milliseconds and can be configured with `watch.pollInterval`.

You can opt into native filesystem events with `watch.poll: false`, for example when testing a Bun release that fixes the issue:

```ts
// hmr.ts
import { run } from 'remix/bun-hmr'

run('./server.ts', {
  watch: { poll: false },
})
```

## Errors and Stack Traces

`bun-hmr` maps error stack traces back to your source files, including errors thrown after a hot update. This accounts for the code changes it makes to support HMR and any source maps returned by your [source transforms](#source-transforms).

Bun's built-in error display may still show generated file names or line numbers when you log an error object or leave an error uncaught. If you see those locations, log the error's `stack` property explicitly to get the mapped stack trace:

```ts
console.error(error instanceof Error ? error.stack : error)
```

This mapping applies to the `error.stack` value. It does not change the source locations shown by Bun's debugger.

If you write a source transform, return a source map whenever it changes source locations. Without that map, the stack trace cannot reliably point back to the code you wrote before the transform ran.

## Related Packages

- [`assets`](https://github.com/remix-run/remix/tree/main/packages/assets) - Consumes browser HMR channels for coordinating server and browser HMR updates
- [`fetch-proxy`](https://github.com/remix-run/remix/tree/main/packages/fetch-proxy) - Creates fetch handlers for forwarding requests to another server
- [`component-hmr`](https://github.com/remix-run/remix/tree/main/packages/component-hmr) - Provides code transforms and runtime for HMR for Remix components

## License

See [LICENSE](https://github.com/remix-run/remix/blob/main/LICENSE)
