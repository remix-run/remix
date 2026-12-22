# `remix` CHANGELOG

This is the changelog for [`remix`](https://github.com/remix-run/remix/tree/main/packages/remix). It follows [semantic versioning](https://semver.org/).

## v3.6.0

### Minor Changes

- Render app-owned error pages when an action throws with the new `errorHandler` option of `createRouter()` from `remix/router`. It receives the error and the same context as an action, so it can call `context.render(...)` with a `500` status. ([#12330](https://github.com/remix-run/remix/pull/12330))

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`async-context-middleware@1.0.4`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@1.0.4)
  - [`auth@1.0.5`](https://github.com/remix-run/remix/releases/tag/auth@1.0.5)
  - [`auth-middleware@1.0.5`](https://github.com/remix-run/remix/releases/tag/auth-middleware@1.0.5)
  - [`component@1.5.1`](https://github.com/remix-run/remix/releases/tag/component@1.5.1)
  - [`compression-middleware@1.0.6`](https://github.com/remix-run/remix/releases/tag/compression-middleware@1.0.6)
  - [`cop-middleware@1.0.4`](https://github.com/remix-run/remix/releases/tag/cop-middleware@1.0.4)
  - [`cors-middleware@1.0.6`](https://github.com/remix-run/remix/releases/tag/cors-middleware@1.0.6)
  - [`csp-middleware@1.0.4`](https://github.com/remix-run/remix/releases/tag/csp-middleware@1.0.4)
  - [`csrf-middleware@1.0.5`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@1.0.5)
  - [`fetch-router@1.2.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.2.0)
  - [`form-data-middleware@1.1.5`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@1.1.5)
  - [`logger-middleware@1.0.4`](https://github.com/remix-run/remix/releases/tag/logger-middleware@1.0.4)
  - [`method-override-middleware@1.0.4`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@1.0.4)
  - [`render-middleware@1.1.4`](https://github.com/remix-run/remix/releases/tag/render-middleware@1.1.4)
  - [`session-middleware@1.0.6`](https://github.com/remix-run/remix/releases/tag/session-middleware@1.0.6)
  - [`session-storage-memcache@1.0.3`](https://github.com/remix-run/remix/releases/tag/session-storage-memcache@1.0.3)
  - [`spa@1.0.6`](https://github.com/remix-run/remix/releases/tag/spa@1.0.6)
  - [`static-middleware@1.0.6`](https://github.com/remix-run/remix/releases/tag/static-middleware@1.0.6)

## v3.5.0

### Minor Changes

- Exposed the `toMixin` protocol symbol and `Mixable` type from `remix/component`, allowing objects and class instances implementing `[toMixin]()` to be passed directly to host `mix` props and composed in custom mixins. ([#12567](https://github.com/remix-run/remix/pull/12567))

- Return high-throughput Node.js responses without patching `globalThis.Response` using `FastResponse` from `remix/node-fetch-server`, and get faster buffered request body reads across `serve()`, `createRequestListener()`, and `createRequest()` while keeping native `Request` instances. See the [`@remix-run/node-fetch-server` changelog](https://github.com/remix-run/remix/blob/main/packages/node-fetch-server/CHANGELOG.md) for details. ([#12510](https://github.com/remix-run/remix/pull/12510))

- `run()` from `remix/node-hmr` now supports fetch mode (`browserHmrChannel: 'fetch'` or `{ mode: 'fetch', ... }`) with `runner.fetch(request)` so you can host the browser HMR event stream on your own HTTP server (either on a separate port or on the same origin behind HTTPS proxies and strict `connect-src 'self'` policies), as well as `browserHmrChannel.publicUrl` for reverse-proxy setups. See the [`@remix-run/node-hmr` changelog](https://github.com/remix-run/remix/blob/main/packages/node-hmr/CHANGELOG.md) for details. ([#12543](https://github.com/remix-run/remix/pull/12543))

- Run Bun applications with module HMR using `remix/bun-hmr`, connect browser assets through `remix/bun-hmr/runtime`, import `import.meta.hot` types from `remix/bun-hmr/types`, and enable server component HMR with `remix/component-hmr/bun-hmr`. Configure source transforms as an ordered array of package specifiers or file paths with default function exports; the runner loads them in the application process and handles Bun plugin registration internally. See the [`@remix-run/bun-hmr`](https://github.com/remix-run/remix/blob/main/packages/bun-hmr/CHANGELOG.md) and [`@remix-run/component-hmr`](https://github.com/remix-run/remix/blob/main/packages/component-hmr/CHANGELOG.md) changelogs for details. ([#12502](https://github.com/remix-run/remix/pull/12502))

### Patch Changes

- Updates to apps created with `remix new`: ([#12574](https://github.com/remix-run/remix/pull/12574))
  - `hmr.ts` uses `browserHmrChannel: { mode: 'fetch' }` from `remix/node-hmr`, starts its HMR proxy with `serve()` from `remix/node-fetch-server` (forwarding `HMR_PROXY_PORT` when `PORT=0`), and reports `HMR_PORT` conflicts before starting the app server.
  - Starter apps resolve `scriptEntry` per request via middleware so `watch` and `hmr` pick up asset graph updates without a server restart.

  See the [`@remix-run/cli` changelog](https://github.com/remix-run/remix/blob/main/packages/cli/CHANGELOG.md) for details.

- Browser rendering, updates, hydration, `css()`, and custom `createMixin()` mixins in `remix/component` are faster and use less memory, with no changes to app code: ([#12574](https://github.com/remix-run/remix/pull/12574))
  - In 4x CPU-throttled Chromium benchmarks, trees using `css()`, `on()`, and `ref()` are 2.4x–5x faster, and list, dashboard, context, and hydration workloads are 15%–50% faster.
  - Client and server-rendered `css()` rules now share a single `@layer rmx` block instead of emitting a `@layer rmx.<className>` sublayer per class, keeping browser rule updates on incremental style invalidation.
  - `css()` now bounds cached rules in the browser (up to 2,000 recently used rules under 4 KB each) instead of retaining dynamic rules forever, reuses generated rules across server renders with `renderToString()` and `renderToStream()`, and reflects in-place mutations to nested rules inside shallowly frozen style objects.
  - Custom `createMixin()` mixins allocate less memory, batch commit callbacks, coalesce concurrent `handle.update()` calls, refresh context lookups when reclaimed under a new provider, and clean up reliably on setup failure or removal.
  - Fixed a memory leak that could retain unmounted components and their DOM nodes in cached abort errors.

  See the [`@remix-run/component` changelog](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) for details.

- Rendering, frame, navigation, and prefetch fixes in `remix/component`: ([#12574](https://github.com/remix-run/remix/pull/12574))
  - Calling `frame.reload()` on a disposed frame now returns an aborted `AbortSignal` without mutating `frame.src` or firing reload events, synchronous `reload()` or `dispose()` calls during lifecycle listeners no longer leave stale reload state behind, and switching a client `<Frame>` `src` settles superseded inherited reloads cleanly.
  - Client-side navigation interception in `run()` and `navigate()` preserves a non-aborted `event.finished` signal when a follow-up navigation starts immediately, handles server redirects to `#hash` destinations consistently (including `resetScroll: 'manual'`), returns immediately on `defaultPrevented` events and `downloadRequest` links, and avoids leaking unhandled `committed` rejections.
  - Link prefetching no longer prefetches `<script src>` elements from destination HTML (since frame navigations never load them; declare a `modulepreload` or `preload` link for scripts loaded another way). Prefetching also updates when an intent-prefetched link's destination mutates while hovered or focused, observes viewport links for late-mounting named `<Frame>` targets (and cancels on unmount), and avoids rejoining unrelated fetches for already-visited nested frames.
  - `<foreignObject>` is now created in the SVG namespace in the browser so its HTML children render inside the SVG, and hydrating server-rendered `<foreignObject>` markup adopts the existing element.

  See the [`@remix-run/component` changelog](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) for details.

- Predicate inputs in `remix/data-table` now require predicates created by the operator helpers from the same loaded copy of the package. Plain, copied, or deserialized objects are treated as column equality filters, non-plain-object `where` inputs are rejected, and `join()`/`leftJoin()`/`rightJoin()` reject non-predicate objects. See the [`@remix-run/data-table` changelog](https://github.com/remix-run/remix/blob/main/packages/data-table/CHANGELOG.md) for details and migration examples. ([#12508](https://github.com/remix-run/remix/pull/12508))

- Development and asset pipeline improvements in `remix/assets`, `remix/component-hmr`, `remix/node-hmr`, and `remix/node-tsx`: ([#12574](https://github.com/remix-run/remix/pull/12574))
  - `remix/assets` no longer rejects project files when the path to `rootDir` contains glob characters such as parentheses (for example `app (copy)`), and rewrites every occurrence when a stylesheet repeats the same `url()` or `@import` instead of leaving internal placeholders after the first match.
  - `remix/component-hmr` supports HMR for arrow-function components and `clientEntry()` setups, and leaves non-component PascalCase exports (such as `async` or generator functions, helpers returning non-render values, and `clientEntry()` functions without a top-level return) untouched while tracking them for boundary invalidation.
  - `remix/node-hmr` restarts and shuts down cleanly without hanging when child servers close handles on `SIGINT` or `SIGTERM` instead of calling `process.exit()`, and detects recovery edits in nested subdirectories after a startup or restart module load failure.
  - `remix/node-tsx` fixes CommonJS `.ts` files with type-only `import type` or `export type` declarations failing to load on Node.js 24.

  See the [`@remix-run/assets`](https://github.com/remix-run/remix/blob/main/packages/assets/CHANGELOG.md), [`@remix-run/component-hmr`](https://github.com/remix-run/remix/blob/main/packages/component-hmr/CHANGELOG.md), [`@remix-run/node-hmr`](https://github.com/remix-run/remix/blob/main/packages/node-hmr/CHANGELOG.md), and [`@remix-run/node-tsx`](https://github.com/remix-run/remix/blob/main/packages/node-tsx/CHANGELOG.md) changelogs for details.

- `remix/router` now exports the `ContextKey` type, so libraries that export context keys created with `createContextKey()` can emit portable declarations instead of failing with TypeScript error TS2883. ([#12518](https://github.com/remix-run/remix/pull/12518))

- Other fixes and improvements: ([#12574](https://github.com/remix-run/remix/pull/12574))
  - `remix/html-template` renders `html` and `html.raw` templates faster using a character scan for escaping and fewer intermediate array allocations, with identical output.
  - `remix/middleware/static` allows legitimate files and directories inside the root whose names start with `..` (such as `..foo.txt`) while continuing to block directory traversal and sibling-prefix escapes.
  - `remix/middleware/csrf` handles stateful `RegExp` origin matchers using the `g` or `y` flag consistently across repeated requests.
  - `remix/response/compress` quotes each supported encoding individually in `406 Not Acceptable` error responses.
  - `remix/assert` fixes `expect().toThrow(Error)` and `expect().rejects.toThrow(Error)` falsely passing on non-`Error` values, and makes `expect().toHaveProperty()` fail with an `AssertionError` on primitives instead of throwing `TypeError`.

- Server, routing, data, session, and file stream reliability fixes: ([#12574](https://github.com/remix-run/remix/pull/12574))
  - `remix/fs` fixes file descriptor leaks in `openLazyFile()` streams when downloads are aborted or discarded (such as `406 Not Acceptable` responses from `compression()`) by opening files on first read and closing them on cancel, and handles zero-length file slices such as `file.slice(0, 0)` as empty content instead of throwing `ERR_OUT_OF_RANGE`.
  - `remix/node-fetch-server` detects closed or destroyed HTTP/2 streams, cancels unconsumed `ReadableStream` response bodies on `HEAD` requests, write errors, and closed connections, settles pending direct body reads with `AbortError` when Node dumps or closes a request early, and ensures `serve().stop()` waits for all pending requests to complete.
  - `remix/router` cancels abandoned downstream `Response.body` streams when middleware throws after calling `next()` or returns a replacement response after request abort.
  - `remix/data-table` (along with `remix/data-table/mysql` and `remix/data-table/postgres`) serializes concurrent sibling nested `transaction()` calls so SQL savepoints execute in strict LIFO order, invalidates closed or exited transaction handles, and deregisters transaction tokens before awaiting `COMMIT` or `ROLLBACK`.
  - `remix/session` deletes the original session ID when `session.destroy()` follows `session.regenerateId(false)`, and serializes `createFsSessionStorage()` deletes alongside atomic replacements with Windows file-in-use retries.

  See the [`@remix-run/fs`](https://github.com/remix-run/remix/blob/main/packages/fs/CHANGELOG.md), [`@remix-run/node-fetch-server`](https://github.com/remix-run/remix/blob/main/packages/node-fetch-server/CHANGELOG.md), [`@remix-run/fetch-router`](https://github.com/remix-run/remix/blob/main/packages/fetch-router/CHANGELOG.md), [`@remix-run/data-table`](https://github.com/remix-run/remix/blob/main/packages/data-table/CHANGELOG.md), and [`@remix-run/session`](https://github.com/remix-run/remix/blob/main/packages/session/CHANGELOG.md) changelogs for details.

- Bumped `@remix-run/*` dependencies:
  - [`assert@1.0.1`](https://github.com/remix-run/remix/releases/tag/assert@1.0.1)
  - [`assets@1.0.5`](https://github.com/remix-run/remix/releases/tag/assets@1.0.5)
  - [`async-context-middleware@1.0.3`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@1.0.3)
  - [`auth@1.0.4`](https://github.com/remix-run/remix/releases/tag/auth@1.0.4)
  - [`auth-middleware@1.0.4`](https://github.com/remix-run/remix/releases/tag/auth-middleware@1.0.4)
  - [`bun-hmr@0.1.0`](https://github.com/remix-run/remix/releases/tag/bun-hmr@0.1.0)
  - [`cli@1.0.5`](https://github.com/remix-run/remix/releases/tag/cli@1.0.5)
  - [`component@1.5.0`](https://github.com/remix-run/remix/releases/tag/component@1.5.0)
  - [`component-hmr@1.1.0`](https://github.com/remix-run/remix/releases/tag/component-hmr@1.1.0)
  - [`compression-middleware@1.0.5`](https://github.com/remix-run/remix/releases/tag/compression-middleware@1.0.5)
  - [`cop-middleware@1.0.3`](https://github.com/remix-run/remix/releases/tag/cop-middleware@1.0.3)
  - [`cors-middleware@1.0.5`](https://github.com/remix-run/remix/releases/tag/cors-middleware@1.0.5)
  - [`csp-middleware@1.0.3`](https://github.com/remix-run/remix/releases/tag/csp-middleware@1.0.3)
  - [`csrf-middleware@1.0.4`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@1.0.4)
  - [`data-table@1.2.1`](https://github.com/remix-run/remix/releases/tag/data-table@1.2.1)
  - [`data-table-mysql@1.1.2`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@1.1.2)
  - [`data-table-postgres@1.0.3`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@1.0.3)
  - [`data-table-sqlite@1.1.2`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@1.1.2)
  - [`fetch-router@1.1.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.1.1)
  - [`file-storage@1.0.3`](https://github.com/remix-run/remix/releases/tag/file-storage@1.0.3)
  - [`file-storage-s3@1.1.3`](https://github.com/remix-run/remix/releases/tag/file-storage-s3@1.1.3)
  - [`form-data-middleware@1.1.4`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@1.1.4)
  - [`fs@1.0.2`](https://github.com/remix-run/remix/releases/tag/fs@1.0.2)
  - [`html-template@1.0.1`](https://github.com/remix-run/remix/releases/tag/html-template@1.0.1)
  - [`logger-middleware@1.0.3`](https://github.com/remix-run/remix/releases/tag/logger-middleware@1.0.3)
  - [`method-override-middleware@1.0.3`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@1.0.3)
  - [`node-fetch-server@1.2.0`](https://github.com/remix-run/remix/releases/tag/node-fetch-server@1.2.0)
  - [`node-hmr@1.1.0`](https://github.com/remix-run/remix/releases/tag/node-hmr@1.1.0)
  - [`node-tsx@1.0.2`](https://github.com/remix-run/remix/releases/tag/node-tsx@1.0.2)
  - [`render-middleware@1.1.3`](https://github.com/remix-run/remix/releases/tag/render-middleware@1.1.3)
  - [`response@1.0.5`](https://github.com/remix-run/remix/releases/tag/response@1.0.5)
  - [`session@1.0.2`](https://github.com/remix-run/remix/releases/tag/session@1.0.2)
  - [`session-middleware@1.0.5`](https://github.com/remix-run/remix/releases/tag/session-middleware@1.0.5)
  - [`session-storage-memcache@1.0.2`](https://github.com/remix-run/remix/releases/tag/session-storage-memcache@1.0.2)
  - [`session-storage-redis@1.0.2`](https://github.com/remix-run/remix/releases/tag/session-storage-redis@1.0.2)
  - [`spa@1.0.5`](https://github.com/remix-run/remix/releases/tag/spa@1.0.5)
  - [`static-middleware@1.0.5`](https://github.com/remix-run/remix/releases/tag/static-middleware@1.0.5)
  - [`test@1.2.2`](https://github.com/remix-run/remix/releases/tag/test@1.2.2)

## v3.4.0

### Minor Changes

- Render children into the document body or a custom container with the new `Portal` component from `remix/component`. In server-rendered apps, portals must be nested within a client entry to render their content. Standalone `createRoot()` apps that don't use `Portal` or `Frame` don't download its renderer. ([#12344](https://github.com/remix-run/remix/pull/12344))

- Deprecated `remix/data-table/sql-helpers`. Custom adapters can continue importing from this path until Data Table removes it in its next major release. The new `@remix-run/data-table/internal/sql-helpers` entry point is reserved for the built-in adapters. ([#12497](https://github.com/remix-run/remix/pull/12497))

- `remix/router` now treats `request.signal` cooperatively. When a request aborts, the router stops running middleware and handlers and rejects with the abort reason, but it waits for work already in progress instead of rejecting immediately. Pass `context.request.signal` to work that should stop when the client disconnects, such as `fetch()` calls and database queries. See the [`@remix-run/fetch-router` changelog](https://github.com/remix-run/remix/blob/main/packages/fetch-router/CHANGELOG.md) for details. ([#12446](https://github.com/remix-run/remix/pull/12446))

- Start Node.js HTTP and HTTPS servers with graceful shutdown and connection draining using `serve()` from `remix/node-fetch-server`, modeled after `Bun.serve()`. Call `server.stop()` to wait for in-flight requests to finish while closing idle and speculative connections, or `server.stop(true)` to close all active connections immediately. ([#12491](https://github.com/remix-run/remix/pull/12491))

- Deprecated `limits.maxMatchWork` in `MatcherOptions` (`MatcherLimits.maxMatchWork`) from `remix/route-pattern`. Rely on the built-in match work safeguard instead of configuring `maxMatchWork`; passing it continues to work in `3.x` and will be removed in a future major release. ([#12499](https://github.com/remix-run/remix/pull/12499))

### Patch Changes

- `remix` now declares Bun 1.4.3 as its minimum supported Bun version in `engines`. Upgrade Bun to 1.4.3 or later before updating if you run Remix on Bun. ([#12367](https://github.com/remix-run/remix/pull/12367))

- Updates to apps created with `remix new`: ([#12499](https://github.com/remix-run/remix/pull/12499))
  - `server.ts` now uses `serve()` from `remix/node-fetch-server`, closing idle and speculative connections immediately on `SIGINT` or `SIGTERM` and draining active production requests for up to 30 seconds before shutting down.
  - `hmr.ts` reports HMR port conflicts without starting the app server, avoiding secondary `EPIPE` errors.
  - The starter welcome page moves inline SVGs into `public/`, simplifies the starter CSS and `PromptButton` component, clarifies `AGENTS.md`, and updates the bundled Remix agent skill with modern browser UI guidance.

  See the [`@remix-run/cli` changelog](https://github.com/remix-run/remix/blob/main/packages/cli/CHANGELOG.md) for details and the `hmr.ts` diff to apply the port-conflict fix to an existing app.

- Rendering, hydration, and navigation fixes in `remix/component`: ([#12441](https://github.com/remix-run/remix/pull/12441))
  - Client navigations send the page being left as the `Referer`, so servers that redirect back after a form post return to the right page. Links with an explicit `referrerpolicy` and links or forms with `rel="noreferrer"` use native document navigation.
  - Frame form submissions keep the submit button's name and value when the button is disabled or removed during submission, including in Firefox.
  - Back and Forward restore scroll positions more reliably in Safari and Firefox when the destination takes time to load.
  - Reordering elements keeps focus, iframe documents, CSS animations, and open dialogs and popovers intact in browsers that support `moveBefore()`. Custom elements that define `connectedMoveCallback()` receive it for these moves, and frame reloads that reorder surviving client entries or nested frames preserve input focus and selection.
  - `clientEntry()` components passed as props or children to another `clientEntry()` now hydrate as independent client boundaries, keep their state and event handlers across outer updates and frame reloads, and load dynamically when rendered later on the client (such as inside closed dialogs or portals).
  - Components nested inside `clientEntry()` props can now read context from a provider in the same props or from `handle.context.set()` on the client entry itself during server rendering.
  - `css()` emits descriptor and definition at-rules (`@property`, `@font-face`, `@counter-style`, `@font-palette-values`, `@page`, `@position-try`) outside the generated class instead of dropping them, and renders object-valued nested selector keys that do not start with `&`, `@`, `:`, `.`, or `[` (such as `h2` or `'ul:hover &'`) as nested rules instead of `[object Object]`.
  - Controls disabled in server HTML with `disabled=""` stay disabled after hydration, and an element that replaces a hydrated empty string renders in the right position.
  - Inputs that render again with `value={undefined}` or `checked={undefined}` keep what the visitor typed or toggled.
  - Streamed child frames show their content as soon as it arrives, and a frame waiting for preloads no longer stays on its server HTML when a sibling finishes first.

  See the [`@remix-run/component` changelog](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) for the complete list.

- Client hydration and rendering in `remix/component` are faster, with no changes to app code. In our 4x CPU-throttled Chromium benchmarks, hydration is 2.1x–2.8x faster and client list and dashboard updates do 15%–30% less scripting work while preserving mismatch patching and DOM behavior. See the [`@remix-run/component` changelog](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) for details. ([#12465](https://github.com/remix-run/remix/pull/12465))

- The `remix/component` browser runtime is smaller, with no changes to app code. In our measurements, a minimal `createRoot()` app is about 40% smaller minified and gzipped, and an app that hydrates with `run()` is about 10% smaller. Standalone roots and navigation helpers such as `navigate()` only load the code for the features they import, apps served unbundled by `remix/assets` make fewer module requests, and list, frame, and hydration updates do less work. See the [`@remix-run/component` changelog](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) for details. ([#12441](https://github.com/remix-run/remix/pull/12441))

- Server rendering with `remix/component/server` (`renderToString()` and `renderToStream()`), `remix/middleware/render`, and `remix/response/html` is faster and uses less memory, with no changes to app code. In our benchmarks on Node 24, `renderToString()` throughput improves 2.4x–6.7x and `renderToStream()` improves 1.1x–5.4x while producing identical HTML output, and streamed HTML responses avoid extra wrapper streams and forward stream cancellation to the underlying reader. See the [`@remix-run/component`](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md), [`@remix-run/render-middleware`](https://github.com/remix-run/remix/blob/main/packages/render-middleware/CHANGELOG.md), and [`@remix-run/response`](https://github.com/remix-run/remix/blob/main/packages/response/CHANGELOG.md) changelogs for details. ([#12457](https://github.com/remix-run/remix/pull/12457))

- SVG `xlinkHref` and `xlink:href` props in `remix/component` now render as the SVG2 `href` attribute instead of the namespaced `xlink:href` attribute. Other xlink props, such as `xlinkTitle`, are unchanged. Update any CSS selectors, tests, or scripts that look for `xlink:href` in rendered SVG. ([#12441](https://github.com/remix-run/remix/pull/12441))

- Development and asset pipeline improvements in `remix/assets`, `remix/component-hmr`, and `remix/node-hmr`: ([#12441](https://github.com/remix-run/remix/pull/12441))
  - `remix/assets` compiles scripts and styles faster, bounds emitted script and style caches and releases intermediate state when `watch` is `false`, avoids spawning a duplicate file watcher under active browser HMR, and includes `Content-Length` on `200`/`HEAD` responses and `Cache-Control` on `304` responses.
  - Full-page HMR reloads in WebKit no longer render stale JavaScript after a module was preloaded, and idle browser HMR streams in `remix/node-hmr` send heartbeats every 30 seconds so HTTP clients and proxies do not time them out.
  - Component HMR handles default and destructured parameters, nested declarations, assignments during render, and components that share a variable declaration with other exports. Editing the setup of a component without retained setup bindings or parameters no longer runs its setup twice, and failed edits that throw or reject a top-level `await` keep the last working component implementation.
  - Source maps account for injected HMR setup code and component HMR transforms, and explicitly unmapped generated code no longer points at the preceding authored source after loader transforms or minification.

  See the [`@remix-run/assets`](https://github.com/remix-run/remix/blob/main/packages/assets/CHANGELOG.md), [`@remix-run/component-hmr`](https://github.com/remix-run/remix/blob/main/packages/component-hmr/CHANGELOG.md), and [`@remix-run/node-hmr`](https://github.com/remix-run/remix/blob/main/packages/node-hmr/CHANGELOG.md) changelogs for details.

- Other fixes and improvements: ([#12441](https://github.com/remix-run/remix/pull/12441))
  - `compressResponse()` from `remix/response/compress` and the `compression()` middleware from `remix/middleware/compression` no longer buffer the entire compressed response in memory when the client reads slowly.
  - `detectMimeType()` and `detectContentType()` from `remix/mime` no longer throw for extensions that match inherited object properties, such as `file.constructor`.
  - `object()` and `record()` from `remix/data-schema` no longer omit keys that passed validation from their results, and exporting `object()` schemas without an explicit type annotation no longer fails TypeScript declaration emit (`TS2883` / `TS4023`).
  - `LazyBlob` and `LazyFile` from `remix/lazy-file` can be read in supported browsers without native `ReadableStream` async iteration, including Chrome and Edge 123 and Safari 17.5.
  - `createFetchProxy()` from `remix/fetch-proxy` removes connection-specific headers (including fields named by `Connection`) from upstream responses, and `remix/node-fetch-server` omits connection-specific headers on HTTP/2 responses while logging write failures and closing affected responses when an error response cannot be sent.
  - `remix/multipart-parser` speeds up boundary search on Bun and runtimes without `Buffer`, reduces per-upload setup work, speeds up parsing when part headers span multiple chunks, and handles headers at `maxHeaderSize` consistently across chunk boundaries.

- `SuperHeaders` from `remix/headers` no longer wraps parsed header values in a `Proxy`, improving read and mutation throughput and returning real class instances for collection headers (`Accept`, `AcceptEncoding`, `AcceptLanguage`, `Cookie`, and `Vary`). Mutations that relied on `Proxy` traps—`delete` and `Object.defineProperty()` on typed fields, direct bracket-index assignment or `.length` truncation on list accessors (`setCookie`, `ifMatch.tags`, `ifNoneMatch.tags`, `range.ranges`), and own-property enumeration (`Object.keys()`, object spread, `JSON.stringify()`) on `SuperHeaders` property wrappers—are no longer intercepted. Assign `undefined` to clear typed fields and use standard array methods on list accessors: ([#12499](https://github.com/remix-run/remix/pull/12499))

  ```diff
  -delete headers.contentType.charset
  -headers.setCookie[1] = { name: 'lang', value: 'en' }
  +headers.contentType.charset = undefined
  +headers.setCookie.splice(1, 1, { name: 'lang', value: 'en' })
  ```

  See the [`@remix-run/headers` changelog](https://github.com/remix-run/remix/blob/main/packages/headers/CHANGELOG.md) for details.

- The installed `node_modules/remix/INDEX.md` guide table now lists each guide's `##` section headings with line ranges so readers and coding agents can jump directly to the relevant section of a guide. ([#12478](https://github.com/remix-run/remix/pull/12478))

- Stricter handling of untrusted input. Each of these rejects values that were previously accepted: ([#12441](https://github.com/remix-run/remix/pull/12441))
  - `remix/node-fetch-server` responds with `400 Bad Request` to requests with a literal backslash in the URL path. Percent-encoded backslashes are still accepted.
  - `createHref()` from `remix/route-pattern/href`, and the `href()` method of routes from `remix/routes`, throw a `CreateHrefError` when a pathname variable produces a standalone `.` or `..` segment, which could otherwise resolve to a different route.
  - `bigint()` from `remix/data-schema/coerce` fails validation for strings longer than 4,096 characters.

- Stop `loadModule()` from `remix/node-tsx/load-module` and `remix test --coverage` from printing a `module.register()` deprecation warning (`DEP0205`) on Node.js 26. Both now register synchronous in-thread hooks with `module.registerHooks()`. See the [`@remix-run/node-tsx`](https://github.com/remix-run/remix/blob/main/packages/node-tsx/CHANGELOG.md) and [`@remix-run/test`](https://github.com/remix-run/remix/blob/main/packages/test/CHANGELOG.md) changelogs for details. ([#12466](https://github.com/remix-run/remix/pull/12466))

- Request and response handling in `remix/node-fetch-server` (`createRequestListener()`, `createRequest()`, and `sendResponse()`) has higher throughput and lower per-request overhead. As part of this change, `sendResponse()` no longer releases its reader lock on the consumed `response.body` stream, bodyless HTTP/1.x requests (`Content-Length: 0` or neither `Content-Length` nor `Transfer-Encoding`) now leave `request.body` as `null` instead of an empty stream, and `createRequestListener()` always constructs and passes a `Request` to zero-argument or rest-parameter handlers while routing their errors through `onError`. See the [`@remix-run/node-fetch-server` changelog](https://github.com/remix-run/remix/blob/main/packages/node-fetch-server/CHANGELOG.md) for details. ([#12466](https://github.com/remix-run/remix/pull/12466))

- `remix/router` dispatches requests significantly faster, especially for static routes and middleware chains, and `remix/route-pattern` matches large route tables 20 to 60 times faster, builds matchers 5 to 9 times faster, and generates hrefs up to nearly twice as fast in our benchmarks. Routing behavior is unchanged. See the [`@remix-run/fetch-router`](https://github.com/remix-run/remix/blob/main/packages/fetch-router/CHANGELOG.md) and [`@remix-run/route-pattern`](https://github.com/remix-run/remix/blob/main/packages/route-pattern/CHANGELOG.md) changelogs for details. ([#12441](https://github.com/remix-run/remix/pull/12441))

- Browser tests in `remix/test` run faster by reusing compiled scripts across test files. Firefox runs each test file in a top-level window so Back and Forward navigations behave as they do in the browser, and WebKit runs recover from the browser's history quota instead of failing later test files. See the [`@remix-run/test` changelog](https://github.com/remix-run/remix/blob/main/packages/test/CHANGELOG.md) for details. ([#12441](https://github.com/remix-run/remix/pull/12441))

- Bumped `@remix-run/*` dependencies:
  - [`assets@1.0.4`](https://github.com/remix-run/remix/releases/tag/assets@1.0.4)
  - [`async-context-middleware@1.0.2`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@1.0.2)
  - [`auth@1.0.3`](https://github.com/remix-run/remix/releases/tag/auth@1.0.3)
  - [`auth-middleware@1.0.3`](https://github.com/remix-run/remix/releases/tag/auth-middleware@1.0.3)
  - [`cli@1.0.4`](https://github.com/remix-run/remix/releases/tag/cli@1.0.4)
  - [`component@1.4.0`](https://github.com/remix-run/remix/releases/tag/component@1.4.0)
  - [`component-hmr@1.0.3`](https://github.com/remix-run/remix/releases/tag/component-hmr@1.0.3)
  - [`compression-middleware@1.0.4`](https://github.com/remix-run/remix/releases/tag/compression-middleware@1.0.4)
  - [`cookie@1.0.4`](https://github.com/remix-run/remix/releases/tag/cookie@1.0.4)
  - [`cop-middleware@1.0.2`](https://github.com/remix-run/remix/releases/tag/cop-middleware@1.0.2)
  - [`cors-middleware@1.0.4`](https://github.com/remix-run/remix/releases/tag/cors-middleware@1.0.4)
  - [`csp-middleware@1.0.2`](https://github.com/remix-run/remix/releases/tag/csp-middleware@1.0.2)
  - [`csrf-middleware@1.0.3`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@1.0.3)
  - [`data-schema@1.0.2`](https://github.com/remix-run/remix/releases/tag/data-schema@1.0.2)
  - [`data-table@1.2.0`](https://github.com/remix-run/remix/releases/tag/data-table@1.2.0)
  - [`data-table-mysql@1.1.1`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@1.1.1)
  - [`data-table-postgres@1.0.2`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@1.0.2)
  - [`data-table-sqlite@1.1.1`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@1.1.1)
  - [`fetch-proxy@1.0.4`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@1.0.4)
  - [`fetch-router@1.1.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.1.0)
  - [`file-storage@1.0.2`](https://github.com/remix-run/remix/releases/tag/file-storage@1.0.2)
  - [`file-storage-s3@1.1.2`](https://github.com/remix-run/remix/releases/tag/file-storage-s3@1.1.2)
  - [`form-data-middleware@1.1.3`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@1.1.3)
  - [`form-data-parser@1.1.3`](https://github.com/remix-run/remix/releases/tag/form-data-parser@1.1.3)
  - [`fs@1.0.1`](https://github.com/remix-run/remix/releases/tag/fs@1.0.1)
  - [`headers@1.1.2`](https://github.com/remix-run/remix/releases/tag/headers@1.1.2)
  - [`lazy-file@5.0.9`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.9)
  - [`logger-middleware@1.0.2`](https://github.com/remix-run/remix/releases/tag/logger-middleware@1.0.2)
  - [`method-override-middleware@1.0.2`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@1.0.2)
  - [`mime@1.0.1`](https://github.com/remix-run/remix/releases/tag/mime@1.0.1)
  - [`multipart-parser@1.1.3`](https://github.com/remix-run/remix/releases/tag/multipart-parser@1.1.3)
  - [`node-fetch-server@1.1.0`](https://github.com/remix-run/remix/releases/tag/node-fetch-server@1.1.0)
  - [`node-hmr@1.0.2`](https://github.com/remix-run/remix/releases/tag/node-hmr@1.0.2)
  - [`node-tsx@1.0.1`](https://github.com/remix-run/remix/releases/tag/node-tsx@1.0.1)
  - [`render-middleware@1.1.2`](https://github.com/remix-run/remix/releases/tag/render-middleware@1.1.2)
  - [`response@1.0.4`](https://github.com/remix-run/remix/releases/tag/response@1.0.4)
  - [`route-pattern@1.1.0`](https://github.com/remix-run/remix/releases/tag/route-pattern@1.1.0)
  - [`session-middleware@1.0.4`](https://github.com/remix-run/remix/releases/tag/session-middleware@1.0.4)
  - [`spa@1.0.4`](https://github.com/remix-run/remix/releases/tag/spa@1.0.4)
  - [`static-middleware@1.0.4`](https://github.com/remix-run/remix/releases/tag/static-middleware@1.0.4)
  - [`test@1.2.1`](https://github.com/remix-run/remix/releases/tag/test@1.2.1)

## v3.3.0

### Minor Changes

- Customize frame fetching and rendering with `defaultResolveFrame` from `remix/component`. Its `{ fetch, commit }` overrides let apps manage cached responses and animate navigations, including followed redirects. Resolvers receive the original `navigationType` and `from` history entry; `commit` receives the resolved destination, and `commitFrame()` waits for rendering and navigation completion. See the record store demo for [traversal caching](https://github.com/remix-run/remix/tree/main/demos/record-store#frames) and [album cover transitions](https://github.com/remix-run/remix/tree/main/demos/record-store#ui). ([#12249](https://github.com/remix-run/remix/pull/12249))

- Follow frame navigations with `rmx:navigation` from `remix/component`: listen on a source link or form for contextual pending UI, or on `window` in capture mode for links, forms, programmatic navigation, and Back/Forward. The event exposes the initiating `element` (null without a source), optional submission details, initial browser destination `to`, requested `frameSrc`, and named `frameTarget`, and one completion promise through redirects, scroll, and focus. ([#12183](https://github.com/remix-run/remix/pull/12183))

- Load below-the-fold content as it approaches the viewport with `<Frame loading="lazy" fallback={<p>Loading…</p>} />` from `remix/component`. Lazy loading observes elements rendered by the fallback. Lazy frames render their fallback on the server and load in the browser, while eager loading remains the default. ([#12229](https://github.com/remix-run/remix/pull/12229))

- Follow frame reloads with `FrameReloadStartEvent` from `remix/component`, carrying request and origin details aligned with `frame.reload()`. Its `element` is an `HTMLAnchorElement`, `HTMLAreaElement`, `SVGAElement`, `HTMLFormElement`, or `null`. Its `finished` promise follows the `Promise<AbortSignal>` contract of `frame.reload()`, and descendant frames track their own completion. ([#12183](https://github.com/remix-run/remix/pull/12183))

- Multiple selects in `remix/component` accept arrays in `value` and `defaultValue`. Use `value={[]}` to clear the current selection, or `defaultValue={[]}` to start with nothing selected. ([#12338](https://github.com/remix-run/remix/pull/12338))

- Pass anchors to `prefetch()` from `remix/component` to use their navigation destinations and cancel stale prefetches when links change or disconnect. See [Prefetching](https://github.com/remix-run/remix/blob/main/packages/component/README.md#prefetching) for usage. ([#12277](https://github.com/remix-run/remix/pull/12277))

- Customize prefetching with `defaultPrefetch` from `remix/component`, including nested frame selection by loading mode. See [Prefetching](https://github.com/remix-run/remix/blob/main/packages/component/README.md#prefetching) for usage. ([#12277](https://github.com/remix-run/remix/pull/12277))

- Reflect locally rendered state in the URL with `updateUrl()` from `remix/component`, without fetching, rendering, or changing scroll and focus. Replace the current entry or push a new one. ([#12110](https://github.com/remix-run/remix/pull/12110))

- `remix/data-table` query builder rows now have the same JavaScript shape on every adapter: `json()` columns are serialized on write and parsed on read, `boolean()` columns read as `true` or `false`, and `timestamp()` columns read as `Date` objects. Arrays interpolated into `sql` expand into `in` lists. See the [`data-table` changelog](https://github.com/remix-run/remix/blob/main/packages/data-table/CHANGELOG.md) for details. ([#12337](https://github.com/remix-run/remix/pull/12337))

- `remix/data-table/sql-helpers` now includes shared SQL clause compilers, such as `compilePredicate()` and `compileWhereClause()`, for building custom `data-table` adapters. See the [`data-table` changelog](https://github.com/remix-run/remix/blob/main/packages/data-table/CHANGELOG.md) for details. ([#12276](https://github.com/remix-run/remix/pull/12276))

- `t.useFakeTimers()` from `remix/test` now also fakes `Date`, `performance.now()`, `setImmediate()`, and `AbortSignal.timeout()`, starting at the Unix epoch unless you pass a `now` option, so wall-clock code can be tested by advancing the fake clock. ([#12203](https://github.com/remix-run/remix/pull/12203))

- Added mocking support for data properties, getters, and setters in `remix/test` (`t.mock.property()`, `t.mock.getter()`, and `t.mock.setter()`), with automatic restoration after test cleanup. Exported `MockTracker` as the shared type for standalone and test-context mocks. ([#12225](https://github.com/remix-run/remix/pull/12225))

- Added `TestFn` and `TestMeta` exports from `remix/test` for reusable test callbacks and metadata. ([#12226](https://github.com/remix-run/remix/pull/12226))

- Add new `t.waitFor()` API to wait for asynchronous state in tests using `remix/test`. ([#12224](https://github.com/remix-run/remix/pull/12224))

### Patch Changes

- Fix `remix/assets` CSS `@import` resolution failing with a raw `ENOTDIR` error when an import path passes through a file, such as `@import "./theme.css/dark.css"`. These imports now report `IMPORT_RESOLUTION_FAILED`, matching script imports and other missing CSS imports. ([#12282](https://github.com/remix-run/remix/pull/12282))

- Apps created with `remix new` on Windows can run `npm run dev` and `npm start` again. The generated scripts used `cross-env-shell`, which failed with `ERR_INVALID_MODULE_SPECIFIER` on Windows. See the [`@remix-run/cli` changelog](https://github.com/remix-run/remix/blob/main/packages/cli/CHANGELOG.md) to update the scripts in an existing app. ([#12338](https://github.com/remix-run/remix/pull/12338))

- Fixes for frames and client navigation in `remix/component`: ([#12274](https://github.com/remix-run/remix/pull/12274))
  - A client-rendered `<Frame>` keeps showing its current content when its `src` changes while nested frames or client entries are still loading. Previously it could remount and flash its `fallback` before the new source resolved.
  - `reloadStart` and `reloadComplete` frame events fire as one pair per reload. Re-entering `frame.reload()`, or a reload that took over one inherited from an ancestor frame, previously dispatched unmatched or early events.
  - Safari restores the saved scroll position on back and forward navigations when the destination's frames render immediately, instead of keeping the position of the page being left.
  - Server-rendered frames keep multibyte characters intact when `resolveFrame` returns a stream that splits a UTF-8 character across chunks. Previously those characters were replaced with `U+FFFD`.

  See the [`@remix-run/component` changelog](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) for details.

- Form controls in `remix/component` keep what visitors do before they hydrate. Text typed and checkboxes or radios toggled before a control's client entry hydrates are no longer overwritten by the server-rendered `value` or `checked`. Instead, the edit is replayed as `input` and `change` events once the handlers attach. Replayed events have `event.isTrusted` set to `false` and run at hydration time, so a handler that submits a form, saves a draft, or starts a request does so as soon as the control hydrates. Values the browser restores into a form, such as on reload or a Back/Forward navigation not served from the back/forward cache, count as edits too. Add `autocomplete="off"` to a control to opt it out of browser form restoration. ([#12338](https://github.com/remix-run/remix/pull/12338))

  `<select>` initialization now follows the same precedence on the server, on client mount, and during hydration: `value`, then the initial `defaultValue`, then option `selected`.

  See the [`@remix-run/component` changelog](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) for details.

- Navigation, focus, and prefetching fixes in `remix/component`: ([#12338](https://github.com/remix-run/remix/pull/12338))
  - A link click, form submission, or `navigate()` call that interrupts a navigation before its page renders now replaces that navigation's history entry, so Back returns to the page the visitor saw. Links and GET forms with `data-rmx-history="replace"` also replace the entry before their navigation commits in browsers that support it.
  - Focus stays where it was when a frame navigation fails, such as a form submission whose response is a 5xx page. Previously focus moved to `<body>`.
  - Viewport prefetching waits 150ms after scrolling stops and pauses while the document is hidden. Links that are visible without a scroll, such as on page load, still prefetch right away. Default prefetching also waits for idle time before parsing downloaded HTML.

  See the [`@remix-run/component` changelog](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) for details.

- `createScheduler()` from `remix/component` no longer accepts its unused third `styles` argument. Passing it had no effect, so runtime behavior is unchanged, but TypeScript calls with three arguments now fail to type-check. Call `createScheduler(document, errorTarget)` instead. See the [`@remix-run/component` changelog](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) for details. ([#12310](https://github.com/remix-run/remix/pull/12310))

- Rendering fixes and improvements in `remix/component`: ([#12338](https://github.com/remix-run/remix/pull/12338))
  - List updates no longer put DOM in the wrong place, remove siblings, or throw `NotFoundError` when a keyed `<Fragment>` gains children, a component switches from `null` to DOM while siblings move, or a trailing `<Fragment>` loses its children. New keyed children are inserted once at their final position, so custom elements no longer run `connectedCallback` twice.
  - Mixins that listen for `beforeUpdate` or `commit`, such as `animateLayout()` from `@remix-run/ui`, now scale linearly with the number of mounted elements instead of quadratically.
  - The browser runtime loads fewer modules: pages that hydrate with `run()` load 23 component modules instead of 35, and `updateUrl()` and `spaResponse` load only in apps that import them.
  - `clientEntry()` no longer fails with "Type instantiation is excessively deep and possibly infinite" for props that mix `SerializableObject` with other serializable values, such as a `FormSubmission`.

  See the [`@remix-run/component` changelog](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) for details.

- Fix `remix/data-table/mysql` upserts with a separate `update` object writing values into the wrong columns. ([#12276](https://github.com/remix-run/remix/pull/12276))

- `remix/data-table/sqlite` binds `Date` parameters as UTC strings in SQLite's `current_timestamp` format. Previously, writing a `timestamp()` column, including the default `created_at` and `updated_at` values, could fail or shift the remaining parameters in Node.js. See the [`data-table-sqlite` changelog](https://github.com/remix-run/remix/blob/main/packages/data-table-sqlite/CHANGELOG.md) for details. ([#12338](https://github.com/remix-run/remix/pull/12338))

- Every `remix/data-table` adapter now binds each query parameter as exactly one value. In raw SQL, serialize JSON with `JSON.stringify()` and write one placeholder per `IN` list item; the query builder serializes `json()` column values for you. See the [`data-table`](https://github.com/remix-run/remix/blob/main/packages/data-table/CHANGELOG.md), [`data-table-mysql`](https://github.com/remix-run/remix/blob/main/packages/data-table-mysql/CHANGELOG.md), and [`data-table-sqlite`](https://github.com/remix-run/remix/blob/main/packages/data-table-sqlite/CHANGELOG.md) changelogs for adapter-specific changes. ([#12335](https://github.com/remix-run/remix/pull/12335))

- Nested `sql` composition in `remix/data-table` now requires fragments created by `sql` or `rawSql` from the same loaded copy of the package. Other statement objects are passed as parameter values. See the [`data-table` changelog](https://github.com/remix-run/remix/blob/main/packages/data-table/CHANGELOG.md) for migration examples. ([#12332](https://github.com/remix-run/remix/pull/12332))

- Development fixes: ([#12338](https://github.com/remix-run/remix/pull/12338))
  - Barrel file import optimization in `remix/assets` no longer downloads unused modules in nested import graphs.
  - HMR with `remix/component-hmr` no longer throws a `ReferenceError` when a component's setup creates a callback that uses a setup variable declared after it.
  - Under `t.useFakeTimers()` in `remix/test`, `clearTimeout()` and `clearInterval()` cancel real timers created before fake timers were enabled, timer callbacks receive extra arguments, timer handles in Node support `unref()` and `refresh()`, and test and hook timeouts no longer stall.

- Fix `remix/headers` `Accept`, `Accept-Encoding` and `Accept-Language` weights when several header entries match a value. `getWeight()`, `accepts()` and `getPreferred()` now prefer an exact entry, then the most specific matching range, as RFC 9110 requires. Previously the highest-weighted match won, so `Accept-Encoding: gzip;q=0, *` reported `gzip` as acceptable and `Accept-Language: en;q=0, en-US` reported `en` as acceptable. ([#12297](https://github.com/remix-run/remix/pull/12297))

  `Accept-Language` ranges now match by full subtag prefix, so `zh-Hant-TW` no longer matches `zh-Hant-CN`.

  `AcceptEncoding#accepts('identity')` now returns `false` when the header refuses `identity` with `identity;q=0`, or with `*;q=0` and no `identity` entry. It still returns `true` when `identity` is not mentioned.

- `Vary` from `remix/headers` keeps header names as they were first given, so `compression()` and `cors()` no longer rewrite `Vary: Cookie` to `Vary: cookie`. Safari only varies its cache on cookies when the name is spelled `Cookie`, so the lowercased value could let it reuse a private response for a different session. `Vary: *` is also preserved instead of becoming an invalid value like `Vary: *, Accept-Encoding`, and `CacheControl.from()` no longer drops directives whose names aren't lowercase, such as `No-Store`. ([#12338](https://github.com/remix-run/remix/pull/12338))

- The rendering, interactivity, and animation guides keep single-use `css()` styles beside their elements and explain when to name shared styles or variant maps. ([#12193](https://github.com/remix-run/remix/pull/12193))

- `remix/node-fetch-server` now validates the request host for every handler. Hosts with a path, query, fragment, userinfo, whitespace, or control characters, from the `host` option, a trusted forwarding header, HTTP/2 `:authority`, or `Host`, make `createRequest()` throw and make `createRequestListener()` respond with `400 Bad Request` unless `onError` returns a response. An invalid trusted `X-Forwarded-Host` is now rejected instead of falling back to `Host`. See the [`@remix-run/node-fetch-server` changelog](https://github.com/remix-run/remix/blob/main/packages/node-fetch-server/CHANGELOG.md) for details. ([#12338](https://github.com/remix-run/remix/pull/12338))

- Fixes for dev servers using `remix/node-hmr`: ([#12198](https://github.com/remix-run/remix/pull/12198))
  - Requests no longer hang and file changes are no longer missed after some hot updates and restarts, and file watcher errors are logged instead of crashing the server.
  - Changing files while the previous server process is still shutting down no longer starts an extra server process that keeps running in the background.

  See the [`@remix-run/node-hmr` changelog](https://github.com/remix-run/remix/blob/main/packages/node-hmr/CHANGELOG.md) for the specific cases.

- Validate native form submissions with `remix/data-schema/experimental/form`, including restorable values and grouped errors on failure while omitting sensitive values and files. Inspect schemas and reuse typed fields through `getSchemaMetadata()` from `remix/data-schema/experimental`. These experimental exports may change or be removed in patch releases. ([#12206](https://github.com/remix-run/remix/pull/12206))

- `context.render()` from `remix/middleware/render` no longer responds with `200` when a component throws while rendering the page shell. The middleware now waits for the first chunk of HTML, so shell errors reject `router.fetch()` for `GET` and `HEAD` requests and the server can respond with a `500`. ([#12338](https://github.com/remix-run/remix/pull/12338))

- Fix `remix/response/compress` `compressResponse()` returning `406 Not Acceptable` when the client lists only encodings the server does not support, such as `Accept-Encoding: gzip` with `encodings: ['br']`. An unlisted `identity` encoding is acceptable, so the response is now sent uncompressed. Responses are still rejected when the client refuses `identity` with `identity;q=0` or `*;q=0`. ([#12297](https://github.com/remix-run/remix/pull/12297))

- Fixes for `remix/router`: ([#12338](https://github.com/remix-run/remix/pull/12338))
  - Responses that resolve after their request was aborted have their bodies cancelled, so streaming work behind them, such as rendering a frame, stops.
  - Router middleware sees the full `GET` response when a `GET` route serves a `HEAD` request. The body is now stripped after middleware runs.
  - Inline `{ middleware, handler }` controller actions type their handler with their own action middleware.
  - `RouterContext` and `MiddlewareContext` keep the types of the other middleware when the array contains a conditional entry like `...(isDev ? [logger()] : [])`.

  See the [`@remix-run/fetch-router` changelog](https://github.com/remix-run/remix/blob/main/packages/fetch-router/CHANGELOG.md) for details.

- Bumped `@remix-run/*` dependencies:
  - [`assets@1.0.3`](https://github.com/remix-run/remix/releases/tag/assets@1.0.3)
  - [`async-context-middleware@1.0.1`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@1.0.1)
  - [`auth@1.0.2`](https://github.com/remix-run/remix/releases/tag/auth@1.0.2)
  - [`auth-middleware@1.0.2`](https://github.com/remix-run/remix/releases/tag/auth-middleware@1.0.2)
  - [`cli@1.0.3`](https://github.com/remix-run/remix/releases/tag/cli@1.0.3)
  - [`component@1.3.0`](https://github.com/remix-run/remix/releases/tag/component@1.3.0)
  - [`component-hmr@1.0.2`](https://github.com/remix-run/remix/releases/tag/component-hmr@1.0.2)
  - [`compression-middleware@1.0.3`](https://github.com/remix-run/remix/releases/tag/compression-middleware@1.0.3)
  - [`cookie@1.0.3`](https://github.com/remix-run/remix/releases/tag/cookie@1.0.3)
  - [`cop-middleware@1.0.1`](https://github.com/remix-run/remix/releases/tag/cop-middleware@1.0.1)
  - [`cors-middleware@1.0.3`](https://github.com/remix-run/remix/releases/tag/cors-middleware@1.0.3)
  - [`csp-middleware@1.0.1`](https://github.com/remix-run/remix/releases/tag/csp-middleware@1.0.1)
  - [`csrf-middleware@1.0.2`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@1.0.2)
  - [`data-schema@1.0.1`](https://github.com/remix-run/remix/releases/tag/data-schema@1.0.1)
  - [`data-table@1.1.0`](https://github.com/remix-run/remix/releases/tag/data-table@1.1.0)
  - [`data-table-mysql@1.1.0`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@1.1.0)
  - [`data-table-postgres@1.0.1`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@1.0.1)
  - [`data-table-sqlite@1.1.0`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@1.1.0)
  - [`fetch-proxy@1.0.3`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@1.0.3)
  - [`fetch-router@1.0.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.0.1)
  - [`form-data-middleware@1.1.2`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@1.1.2)
  - [`form-data-parser@1.1.2`](https://github.com/remix-run/remix/releases/tag/form-data-parser@1.1.2)
  - [`headers@1.1.1`](https://github.com/remix-run/remix/releases/tag/headers@1.1.1)
  - [`logger-middleware@1.0.1`](https://github.com/remix-run/remix/releases/tag/logger-middleware@1.0.1)
  - [`method-override-middleware@1.0.1`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@1.0.1)
  - [`multipart-parser@1.1.2`](https://github.com/remix-run/remix/releases/tag/multipart-parser@1.1.2)
  - [`multiple-import-maps-polyfill@1.0.2`](https://github.com/remix-run/remix/releases/tag/multiple-import-maps-polyfill@1.0.2)
  - [`node-fetch-server@1.0.1`](https://github.com/remix-run/remix/releases/tag/node-fetch-server@1.0.1)
  - [`node-hmr@1.0.1`](https://github.com/remix-run/remix/releases/tag/node-hmr@1.0.1)
  - [`render-middleware@1.1.1`](https://github.com/remix-run/remix/releases/tag/render-middleware@1.1.1)
  - [`response@1.0.3`](https://github.com/remix-run/remix/releases/tag/response@1.0.3)
  - [`session-middleware@1.0.3`](https://github.com/remix-run/remix/releases/tag/session-middleware@1.0.3)
  - [`spa@1.0.3`](https://github.com/remix-run/remix/releases/tag/spa@1.0.3)
  - [`static-middleware@1.0.3`](https://github.com/remix-run/remix/releases/tag/static-middleware@1.0.3)
  - [`test@1.2.0`](https://github.com/remix-run/remix/releases/tag/test@1.2.0)

## v3.2.0

### Minor Changes

- Protect apps with a nonce-based Content Security Policy using `csp()` from `remix/middleware/csp`. Add it before `render()` and it generates a nonce for each request along with a matching policy. Generated import maps, module preloads, and `css()` styles receive the nonce automatically, and authored tags can read it with `getCspNonce(context)`: ([#12098](https://github.com/remix-run/remix/pull/12098))

  ```ts
  import { createRouter } from 'remix/router'
  import { csp } from 'remix/middleware/csp'
  import { render } from 'remix/middleware/render'

  let router = createRouter({
    middleware: [
      csp({
        policy: ({ nonce }) => ({
          scriptSrc: [`'nonce-${nonce}'`],
          styleSrc: [`'nonce-${nonce}'`],
        }),
      }),
      render(),
    ],
  })
  ```

  Frames rendered on the server share the document's nonce, and client navigation keeps it across frame and island updates. HMR updates that add imports and `remix/multiple-import-maps-polyfill` also work under a strict policy, including one without `'unsafe-eval'`. The middleware supports report-only policies and reporting endpoints; see the [CSP middleware docs](https://github.com/remix-run/remix/tree/main/packages/csp-middleware#usage) for setup.

  Custom integrations can pass `nonce` to `renderToStream()` or `renderToString()` from `remix/component/server` and build policies with `ContentSecurityPolicy` from `remix/headers/content-security-policy`.

- Added `package.json` `exports`: ([#12098](https://github.com/remix-run/remix/pull/12098))
  - `remix/headers/content-security-policy` to re-export APIs from `@remix-run/headers/content-security-policy`
  - `remix/middleware/csp` to re-export APIs from `@remix-run/csp-middleware`

- Mocks and method spies in `remix/test` can now swap their implementation with `mockImplementation()` or `mockImplementationOnce()`, clear recorded calls with `resetCalls()`, report `callCount()`, and `restore()` the original function. Mocks created with `t.mock` are restored even when a test or its cleanup fails. ([#12097](https://github.com/remix-run/remix/pull/12097))

### Patch Changes

- Apps created with `remix new` now fingerprint assets in production, close the asset server on shutdown, and run their `package.json` scripts in Windows command shells. See the [`@remix-run/cli` changelog](https://github.com/remix-run/remix/blob/main/packages/cli/CHANGELOG.md) to apply the same setup to an existing app. ([#12192](https://github.com/remix-run/remix/pull/12192))

- Adding or removing `clientEntry` during HMR now restarts the app server, so fresh server responses no longer use stale hydration boundaries. ([#11982](https://github.com/remix-run/remix/pull/11982))

- `clientEntry` props in `remix/component` hydrate more reliably. JSX elements styled with `css()` in props no longer fail hydration with `Invalid mix prop`, and plain data that contains keys Remix uses for serialization, such as `$rmx`, now reaches the client entry unchanged. Only elements created with JSX or `createElement()` render; objects that merely look like elements, such as ones parsed from JSON, now throw `Invalid child node`, so data from a database or API can't inject markup. ([#12192](https://github.com/remix-run/remix/pull/12192))

- `css()` and the `style` prop in `remix/component` now serialize property names and numbers the way browsers expect, and `css()` rerenders take about half as long in our benchmarks. Some existing output changes: ([#12192](https://github.com/remix-run/remix/pull/12192))
  - Numbers stay unitless for properties that accept bare numbers. `flex: 2` is now a grow factor instead of `2px`, and `tabSize`, `animation`, and `borderImage` numbers take their unitless meaning. Use strings such as `'4px'` or `'200ms'` when you want units.
  - Custom properties keep their casing, so `'--gapSize'` no longer becomes `--gap-size`.
  - Vendor-prefixed keys get their leading dash, so `webkitLineClamp` renders as `-webkit-line-clamp`.
  - Styles that list the same properties in a different order no longer share a class, and generated `rmxc-*` class names change. Update tests or selectors that hard-code them.

  See the [`@remix-run/component` changelog](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) for migration examples.

- Fixes for client navigation and rendering in `remix/component`: ([#12192](https://github.com/remix-run/remix/pull/12192))
  - Navigations no longer flash unstyled content when page-specific `<head>` links are added or removed, because keyed stylesheets stay in place instead of being moved and reloaded.
  - Safari restores the full scroll position on back and forward navigation.
  - Boolean `aria-*` and `data-*` values render as `"true"` and `"false"` on the server, matching the browser. Previously `aria-current={true}` rendered as a bare attribute, which assistive technology reads as `"false"`. `data-rmx-document={false}` and `data-rmx-preserve-dom={false}` now omit the attribute in the browser instead of turning those features on.
  - Doctype-looking text inside scripts, styles, textareas, attributes, and comments is preserved when the browser parses frame HTML.

- The `remix/component` browser runtime is about 10% smaller when minified. Apps that render with `createRoot()` or `createRangeRoot()` and never use `<Frame>` no longer load the frame runtime at all, which roughly halves their component JavaScript. ([#12192](https://github.com/remix-run/remix/pull/12192))

- A failed upload stream no longer corrupts an existing file stored with `remix/file-storage/fs`. The API and disk format are unchanged; see the [filesystem storage documentation](https://github.com/remix-run/remix/tree/main/packages/file-storage#replacement-writes) for failure behavior and filesystem requirements. ([#11909](https://github.com/remix-run/remix/pull/11909))

- The guides installed with `remix` are revised as standalone chapters, including a complete Files and Assets chapter and expanded component coverage in Rendering UI. Their links now point to the consolidated docs site, and the Motion link in the animation examples is fixed. ([#12077](https://github.com/remix-run/remix/pull/12077))

- `remix/session-storage/fs` no longer corrupts a session file when overlapping requests save the same session. Session files that were already corrupted now start a fresh session instead of throwing on every request. ([#12192](https://github.com/remix-run/remix/pull/12192))

- Browser tests in `remix/test` no longer fail with syntax errors when they dynamically import modules, and WebKit runs no longer stall until the progress timeout. ([#12192](https://github.com/remix-run/remix/pull/12192))

- Bumped `@remix-run/*` dependencies:
  - [`assets@1.0.2`](https://github.com/remix-run/remix/releases/tag/assets@1.0.2)
  - [`auth@1.0.1`](https://github.com/remix-run/remix/releases/tag/auth@1.0.1)
  - [`auth-middleware@1.0.1`](https://github.com/remix-run/remix/releases/tag/auth-middleware@1.0.1)
  - [`cli@1.0.2`](https://github.com/remix-run/remix/releases/tag/cli@1.0.2)
  - [`component@1.2.0`](https://github.com/remix-run/remix/releases/tag/component@1.2.0)
  - [`component-hmr@1.0.1`](https://github.com/remix-run/remix/releases/tag/component-hmr@1.0.1)
  - [`compression-middleware@1.0.2`](https://github.com/remix-run/remix/releases/tag/compression-middleware@1.0.2)
  - [`cookie@1.0.2`](https://github.com/remix-run/remix/releases/tag/cookie@1.0.2)
  - [`cors-middleware@1.0.2`](https://github.com/remix-run/remix/releases/tag/cors-middleware@1.0.2)
  - [`csp-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/csp-middleware@1.0.0)
  - [`csrf-middleware@1.0.1`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@1.0.1)
  - [`fetch-proxy@1.0.2`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@1.0.2)
  - [`file-storage@1.0.1`](https://github.com/remix-run/remix/releases/tag/file-storage@1.0.1)
  - [`file-storage-s3@1.1.1`](https://github.com/remix-run/remix/releases/tag/file-storage-s3@1.1.1)
  - [`form-data-middleware@1.1.1`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@1.1.1)
  - [`form-data-parser@1.1.1`](https://github.com/remix-run/remix/releases/tag/form-data-parser@1.1.1)
  - [`headers@1.1.0`](https://github.com/remix-run/remix/releases/tag/headers@1.1.0)
  - [`multipart-parser@1.1.1`](https://github.com/remix-run/remix/releases/tag/multipart-parser@1.1.1)
  - [`multiple-import-maps-polyfill@1.0.1`](https://github.com/remix-run/remix/releases/tag/multiple-import-maps-polyfill@1.0.1)
  - [`render-middleware@1.1.0`](https://github.com/remix-run/remix/releases/tag/render-middleware@1.1.0)
  - [`response@1.0.2`](https://github.com/remix-run/remix/releases/tag/response@1.0.2)
  - [`session@1.0.1`](https://github.com/remix-run/remix/releases/tag/session@1.0.1)
  - [`session-middleware@1.0.2`](https://github.com/remix-run/remix/releases/tag/session-middleware@1.0.2)
  - [`session-storage-memcache@1.0.1`](https://github.com/remix-run/remix/releases/tag/session-storage-memcache@1.0.1)
  - [`session-storage-redis@1.0.1`](https://github.com/remix-run/remix/releases/tag/session-storage-redis@1.0.1)
  - [`spa@1.0.2`](https://github.com/remix-run/remix/releases/tag/spa@1.0.2)
  - [`static-middleware@1.0.2`](https://github.com/remix-run/remix/releases/tag/static-middleware@1.0.2)
  - [`test@1.1.0`](https://github.com/remix-run/remix/releases/tag/test@1.1.0)

## v3.1.0

### Minor Changes

- Mixins created through `remix/component` can use `createMixin(setup, { ssr: false })` to skip setup and render on the server while keeping browser behavior and hydration. Server rendering remains enabled by default. The option is intended for behavior that does not contribute to the server HTML. ([#12019](https://github.com/remix-run/remix/pull/12019))

- Server rendering with `remix/component` is about twice as fast as in 3.0 and uses less memory, with no code changes. Rendering a 48-product listing page with `renderToString()` takes 244 µs instead of 513 µs (Node.js 24.18 on an Apple M5 Pro, median of 5 fresh-process runs, identical HTML output). Under sustained HTTP load on a 24-product store page, assembling each response with a single join lowers the server's resident memory after load from 793 MiB to 527 MiB (see #12006, #12016, #12018, and #12020). ([#12074](https://github.com/remix-run/remix/pull/12074))

  Apps that render client entries also benefit from `getScriptEntry()` caching in `remix/assets`: a warm lookup takes about 3 µs instead of 210 µs (see #12005). See the [`@remix-run/component`](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) and [`@remix-run/assets`](https://github.com/remix-run/remix/blob/main/packages/assets/CHANGELOG.md) changelogs for details.

- Use `frame.reload({ src, method, encType, body })` from `remix/component` to reload another source or submit data and render the response without changing browser history. `FormData` follows GET query and POST encoding defaults, with multipart and plain-text encodings available. ([#11938](https://github.com/remix-run/remix/pull/11938))

- Prefetch frame HTML and assets with `data-rmx-prefetch="intent"`, `data-rmx-prefetch="viewport"`, or the imperative `prefetch()` API from `remix/component`. Both link modes support named frames and source overrides, respect Save-Data, and skip `slow-2g`/`2g` connections. See the [prefetching guide](https://github.com/remix-run/remix/blob/main/packages/component/docs/frames.md#prefetching) for usage, customization, and caching behavior. ([#12004](https://github.com/remix-run/remix/pull/12004))

- Opt out of automatic focus resets during intercepted navigation with `resetFocus: 'manual'` in `navigate()` and `link()`, or `data-rmx-reset-focus="manual"` on links, forms, and submit buttons. Scroll and focus controls in `remix/component` now accept the Navigation API values `"after-transition"` (the default) and `"manual"`; existing boolean values remain supported. ([#11939](https://github.com/remix-run/remix/pull/11939))

- `remix/file-storage/s3` now streams files to S3 with multipart uploads in `storage.set()`, so large files no longer need to fit in memory. A new `partSize` option controls the size of each part. See the [`@remix-run/file-storage-s3` changelog](https://github.com/remix-run/remix/blob/main/packages/file-storage-s3/CHANGELOG.md) for details. ([#12070](https://github.com/remix-run/remix/pull/12070))

- Add `remix/multipart-parser/future`, `remix/form-data-parser/future`, and `remix/middleware/form-data/future`, which stream multipart parts and file uploads instead of buffering them in memory. Future APIs are not stable and may change in any release, but they are a good indication of where these packages will land in Remix's next major release. ([#12030](https://github.com/remix-run/remix/pull/12030))

  In our benchmarks, parsing a request with a 100 MiB file upload takes 37 ms instead of 68 ms, the upload handler is called after 0.2 ms instead of 45 ms, and peak memory grows by 29 MiB instead of 396 MiB. Small forms perform the same as before. See the [`@remix-run/form-data-parser` changelog](https://github.com/remix-run/remix/blob/main/packages/form-data-parser/CHANGELOG.md) for the full comparison.

  To try it in an app, import `formData()` from the `/future` entrypoint. Its options are the same as the stable middleware:

  ```diff
  -import { formData } from 'remix/middleware/form-data'
  +import { formData } from 'remix/middleware/form-data/future'

   export const router = createRouter({
     middleware: [
       formData({
         async uploadHandler(upload) {
           let key = crypto.randomUUID()
           await storage.set(key, upload)
           return key
         },
       }),
     ],
   })
  ```

  Each upload streams from the request body, so read it inside `uploadHandler` (for example by passing it to `storage.set()`). It can be read only once, `upload.size` is not available until it has been read, and `upload.slice()` is not supported. Uploads the handler returns unread are read into a regular `File`. Paired with the new streaming `set()` in `remix/file-storage/s3`, large uploads go straight to S3 without being held in memory.

  If your app handles file uploads, please give these entrypoints a try and tell us how it goes in [GitHub Discussions](https://github.com/remix-run/remix/discussions). We'd especially like to hear about anything that breaks, behaves unexpectedly, or feels awkward, since that feedback will shape the next major release.

- The `remix/*` entrypoints now preserve default exports from their underlying packages, including the callable assertion helper from `remix/assert` and `SuperHeaders` from `remix/headers`. ([#12061](https://github.com/remix-run/remix/pull/12061))

  Added `package.json` `exports`:
  - `remix/form-data-parser/future` to re-export APIs from `@remix-run/form-data-parser/future`
  - `remix/middleware/form-data/future` to re-export APIs from `@remix-run/form-data-middleware/future`
  - `remix/multipart-parser/future` to re-export APIs from `@remix-run/multipart-parser/future`

### Patch Changes

- Ensure client entries requested after an HMR update use current cache-busting URLs. ([#11980](https://github.com/remix-run/remix/pull/11980))

- Include `unsafeHTML()` guidance in `remix/component` raw HTML prop errors (`innerHTML`, `srcDoc`, and `srcdoc`) and clarify that `outerHTML` is not supported on host elements. ([#11988](https://github.com/remix-run/remix/pull/11988))

- Bumped `@remix-run/*` dependencies:
  - [`assets@1.0.1`](https://github.com/remix-run/remix/releases/tag/assets@1.0.1)
  - [`cli@1.0.1`](https://github.com/remix-run/remix/releases/tag/cli@1.0.1)
  - [`component@1.1.0`](https://github.com/remix-run/remix/releases/tag/component@1.1.0)
  - [`compression-middleware@1.0.1`](https://github.com/remix-run/remix/releases/tag/compression-middleware@1.0.1)
  - [`cookie@1.0.1`](https://github.com/remix-run/remix/releases/tag/cookie@1.0.1)
  - [`cors-middleware@1.0.1`](https://github.com/remix-run/remix/releases/tag/cors-middleware@1.0.1)
  - [`fetch-proxy@1.0.1`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@1.0.1)
  - [`file-storage-s3@1.1.0`](https://github.com/remix-run/remix/releases/tag/file-storage-s3@1.1.0)
  - [`form-data-middleware@1.1.0`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@1.1.0)
  - [`form-data-parser@1.1.0`](https://github.com/remix-run/remix/releases/tag/form-data-parser@1.1.0)
  - [`headers@1.0.1`](https://github.com/remix-run/remix/releases/tag/headers@1.0.1)
  - [`multipart-parser@1.1.0`](https://github.com/remix-run/remix/releases/tag/multipart-parser@1.1.0)
  - [`render-middleware@1.0.1`](https://github.com/remix-run/remix/releases/tag/render-middleware@1.0.1)
  - [`response@1.0.1`](https://github.com/remix-run/remix/releases/tag/response@1.0.1)
  - [`session-middleware@1.0.1`](https://github.com/remix-run/remix/releases/tag/session-middleware@1.0.1)
  - [`spa@1.0.1`](https://github.com/remix-run/remix/releases/tag/spa@1.0.1)
  - [`static-middleware@1.0.1`](https://github.com/remix-run/remix/releases/tag/static-middleware@1.0.1)
  - [`tar-parser@1.0.1`](https://github.com/remix-run/remix/releases/tag/tar-parser@1.0.1)

## v3.0.0

### Major Changes

- BREAKING CHANGE: Most existing `remix/ui` usage now moves to `remix/component`. The component runtime, JSX runtimes, server rendering, testing helpers, styles, and general-purpose mixins are available from the renamed entrypoints:

  ```diff
  -import { createRoot, css, on } from 'remix/ui'
  +import { createRoot, css, on } from 'remix/component'
  ```

  Apply the same rename to runtime subpaths such as `remix/ui/server`, `remix/ui/test`, and `remix/ui/dev/refresh`.

  Applications that use the Remix JSX runtime must also update `jsxImportSource`:

  ```diff
   {
     "compilerOptions": {
       "jsx": "react-jsx",
  -    "jsxImportSource": "remix/ui"
  +    "jsxImportSource": "remix/component"
     }
   }
  ```

  Component HMR entrypoints similarly move from `remix/ui-hmr` to `remix/component-hmr`. Rename the asset loader to `componentHmr()`:

  ```diff
  -import { uiHmr } from 'remix/ui-hmr/assets'
  +import { componentHmr } from 'remix/component-hmr/assets'

   let assetServer = createAssetServer({
     scripts: {
  -    loaders: [uiHmr()],
  +    loaders: [componentHmr()],
     },
   })
  ```

  If the development server uses the component HMR Node hook, rename that entrypoint too:

  ```diff
  -node --import remix/ui-hmr/node server.ts
  +node --import remix/component-hmr/node server.ts
  ```

  The `remix` package no longer exports UI components, primitives, or animation utilities. Headless, accessible UI primitives and animation utilities remain in `@remix-run/ui`. This package is currently unstable, versioned independently in the v0.x range, and not part of the Remix 3.0 release candidate. Applications using these APIs must install the package separately:

  ```sh
  npm i @remix-run/ui
  ```

  Move animation imports to the standalone package:

  ```diff
  -import { animateEntrance, spring } from 'remix/ui/animation'
  +import { animateEntrance, spring } from '@remix-run/ui/animation'
  ```

  Move headless UI primitive imports to its flat subpaths:

  ```diff
  -import * as accordion from 'remix/ui/accordion/primitives'
  +import * as accordion from '@remix-run/ui/accordion'
  ```

  This applies to all remaining primitives: `accordion`, `anchor`, `combobox`, `listbox`, `menu`, `popover`, `select`, `tabs`, and `toggle`. The visually styled components and style mixins have been removed, including the previous `breadcrumbs`, `button`, `checkbox`, `input`, and `radio` modules.

  If the asset server restricts imports with `allowPackages`, add `@remix-run/ui` for both the primitive and animation imports:

  ```diff
   {
     "assets": {
  -    "allowPackages": ["remix"]
  +    "allowPackages": ["@remix-run/ui", "remix"]
     }
   }
  ```

- First stable release of Remix 3.

### Patch Changes

- Installation and new-app examples now use the stable Remix release.

- Bumped `@remix-run/*` dependencies:
  - [`assert@1.0.0`](https://github.com/remix-run/remix/releases/tag/assert@1.0.0)
  - [`assets@1.0.0`](https://github.com/remix-run/remix/releases/tag/assets@1.0.0)
  - [`async-context-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@1.0.0)
  - [`auth@1.0.0`](https://github.com/remix-run/remix/releases/tag/auth@1.0.0)
  - [`auth-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/auth-middleware@1.0.0)
  - [`cli@1.0.0`](https://github.com/remix-run/remix/releases/tag/cli@1.0.0)
  - [`component@1.0.0`](https://github.com/remix-run/remix/releases/tag/component@1.0.0)
  - [`component-hmr@1.0.0`](https://github.com/remix-run/remix/releases/tag/component-hmr@1.0.0)
  - [`compression-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/compression-middleware@1.0.0)
  - [`cookie@1.0.0`](https://github.com/remix-run/remix/releases/tag/cookie@1.0.0)
  - [`cop-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/cop-middleware@1.0.0)
  - [`cors-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/cors-middleware@1.0.0)
  - [`csrf-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@1.0.0)
  - [`data-schema@1.0.0`](https://github.com/remix-run/remix/releases/tag/data-schema@1.0.0)
  - [`data-table@1.0.0`](https://github.com/remix-run/remix/releases/tag/data-table@1.0.0)
  - [`data-table-mysql@1.0.0`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@1.0.0)
  - [`data-table-postgres@1.0.0`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@1.0.0)
  - [`data-table-sqlite@1.0.0`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@1.0.0)
  - [`fetch-proxy@1.0.0`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@1.0.0)
  - [`fetch-router@1.0.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.0.0)
  - [`file-storage@1.0.0`](https://github.com/remix-run/remix/releases/tag/file-storage@1.0.0)
  - [`file-storage-s3@1.0.0`](https://github.com/remix-run/remix/releases/tag/file-storage-s3@1.0.0)
  - [`form-data-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@1.0.0)
  - [`form-data-parser@1.0.0`](https://github.com/remix-run/remix/releases/tag/form-data-parser@1.0.0)
  - [`fs@1.0.0`](https://github.com/remix-run/remix/releases/tag/fs@1.0.0)
  - [`headers@1.0.0`](https://github.com/remix-run/remix/releases/tag/headers@1.0.0)
  - [`html-template@1.0.0`](https://github.com/remix-run/remix/releases/tag/html-template@1.0.0)
  - [`lazy-file@5.0.8`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.8)
  - [`logger-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/logger-middleware@1.0.0)
  - [`method-override-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@1.0.0)
  - [`mime@1.0.0`](https://github.com/remix-run/remix/releases/tag/mime@1.0.0)
  - [`multipart-parser@1.0.0`](https://github.com/remix-run/remix/releases/tag/multipart-parser@1.0.0)
  - [`multiple-import-maps-polyfill@1.0.0`](https://github.com/remix-run/remix/releases/tag/multiple-import-maps-polyfill@1.0.0)
  - [`node-fetch-server@1.0.0`](https://github.com/remix-run/remix/releases/tag/node-fetch-server@1.0.0)
  - [`node-hmr@1.0.0`](https://github.com/remix-run/remix/releases/tag/node-hmr@1.0.0)
  - [`node-tsx@1.0.0`](https://github.com/remix-run/remix/releases/tag/node-tsx@1.0.0)
  - [`render-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/render-middleware@1.0.0)
  - [`response@1.0.0`](https://github.com/remix-run/remix/releases/tag/response@1.0.0)
  - [`route-pattern@1.0.0`](https://github.com/remix-run/remix/releases/tag/route-pattern@1.0.0)
  - [`session@1.0.0`](https://github.com/remix-run/remix/releases/tag/session@1.0.0)
  - [`session-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/session-middleware@1.0.0)
  - [`session-storage-memcache@1.0.0`](https://github.com/remix-run/remix/releases/tag/session-storage-memcache@1.0.0)
  - [`session-storage-redis@1.0.0`](https://github.com/remix-run/remix/releases/tag/session-storage-redis@1.0.0)
  - [`spa@1.0.0`](https://github.com/remix-run/remix/releases/tag/spa@1.0.0)
  - [`static-middleware@1.0.0`](https://github.com/remix-run/remix/releases/tag/static-middleware@1.0.0)
  - [`tar-parser@1.0.0`](https://github.com/remix-run/remix/releases/tag/tar-parser@1.0.0)
  - [`terminal@1.0.0`](https://github.com/remix-run/remix/releases/tag/terminal@1.0.0)
  - [`test@1.0.0`](https://github.com/remix-run/remix/releases/tag/test@1.0.0)

## v3.0.0-rc.5

### Pre-release Changes

- BREAKING CHANGE: Most existing `remix/ui` usage now moves to `remix/component`. The component runtime, JSX runtimes, server rendering, testing helpers, styles, and general-purpose mixins are available from the renamed entrypoints:

  ```diff
  -import { createRoot, css, on } from 'remix/ui'
  +import { createRoot, css, on } from 'remix/component'
  ```

  Apply the same rename to runtime subpaths such as `remix/ui/server`, `remix/ui/test`, and `remix/ui/dev/refresh`.

  Applications that use the Remix JSX runtime must also update `jsxImportSource`:

  ```diff
   {
     "compilerOptions": {
       "jsx": "react-jsx",
  -    "jsxImportSource": "remix/ui"
  +    "jsxImportSource": "remix/component"
     }
   }
  ```

  Component HMR entrypoints similarly move from `remix/ui-hmr` to `remix/component-hmr`. Rename the asset loader to `componentHmr()`:

  ```diff
  -import { uiHmr } from 'remix/ui-hmr/assets'
  +import { componentHmr } from 'remix/component-hmr/assets'

   let assetServer = createAssetServer({
     scripts: {
  -    loaders: [uiHmr()],
  +    loaders: [componentHmr()],
     },
   })
  ```

  If the development server uses the component HMR Node hook, rename that entrypoint too:

  ```diff
  -node --import remix/ui-hmr/node server.ts
  +node --import remix/component-hmr/node server.ts
  ```

  The `remix` package no longer exports UI components, primitives, or animation utilities. Headless, accessible UI primitives and animation utilities remain in `@remix-run/ui`. This package is currently unstable, versioned independently in the v0.x range, and not part of the Remix 3.0 release candidate. Applications using these APIs must install the package separately:

  ```sh
  npm i @remix-run/ui
  ```

  Move animation imports to the standalone package:

  ```diff
  -import { animateEntrance, spring } from 'remix/ui/animation'
  +import { animateEntrance, spring } from '@remix-run/ui/animation'
  ```

  Move headless UI primitive imports to its flat subpaths:

  ```diff
  -import * as accordion from 'remix/ui/accordion/primitives'
  +import * as accordion from '@remix-run/ui/accordion'
  ```

  This applies to all remaining primitives: `accordion`, `anchor`, `combobox`, `listbox`, `menu`, `popover`, `select`, `tabs`, and `toggle`. The visually styled components and style mixins have been removed, including the previous `breadcrumbs`, `button`, `checkbox`, `input`, and `radio` modules.

  If the asset server restricts imports with `allowPackages`, add `@remix-run/ui` for both the primitive and animation imports:

  ```diff
   {
     "assets": {
  -    "allowPackages": ["remix"]
  +    "allowPackages": ["@remix-run/ui", "remix"]
     }
   }
  ```

- SQL migrations loaded through `remix/data-table/migrations/node` or `remix db` accept prefixes of 1 to 64 digits, such as `0001` or `20260228090000` (`YYYYMMDDHHmmss`). All prefixes in a migration directory must contain the same number of digits to preserve numeric ordering.

- Bumped `@remix-run/*` dependencies:
  - [`cli@0.8.1`](https://github.com/remix-run/remix/releases/tag/cli@0.8.1)
  - [`component@0.8.0`](https://github.com/remix-run/remix/releases/tag/component@0.8.0)
  - [`component-hmr@0.1.0`](https://github.com/remix-run/remix/releases/tag/component-hmr@0.1.0)
  - [`data-table@0.7.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.7.0)
  - [`data-table-mysql@0.5.4`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.5.4)
  - [`data-table-postgres@0.5.4`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.5.4)
  - [`data-table-sqlite@0.6.4`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.6.4)
  - [`render-middleware@0.3.3`](https://github.com/remix-run/remix/releases/tag/render-middleware@0.3.3)
  - [`spa@0.1.4`](https://github.com/remix-run/remix/releases/tag/spa@0.1.4)

## v3.0.0-rc.4

### Pre-release Changes

- BREAKING CHANGE: Configure the application-wide router context by augmenting the new type-only `remix` root module. Runtime APIs remain available through `remix/*` subpath imports. Apps that use `@remix-run/fetch-router` directly should continue to augment that module.

  ```diff
  -declare module 'remix/router' {
  +declare module 'remix' {
     interface RouterTypes {
       context: AppContext
     }
   }
  ```

- BREAKING CHANGE: `remix/fetch-proxy` now returns upstream redirects by default so stable development proxies preserve redirect responses and session cookies at the browser boundary. Pass `redirect: 'follow'` to preserve the previous behavior.

- Customize transformed-file caching in `remix/assets` with a `FileCache` or the configurable `createFsFileCache()` filesystem LRU. Existing `FileStorage` configurations remain compatible, and caching stays disabled unless configured (see #11859).

- Optimize named imports through eligible side-effect-free barrel files in `remix/assets`.

- `remix/ui` now supports `data-rmx-preserve-attrs` to keep named client-owned attributes, such as a root theme attribute, across frame reloads while updating the rest of the element (see #11809).

- Generated import maps now include dependencies used by the configured HMR module importer, so its bare imports resolve even when they are not also used by the app's browser entry.

- Improve browser HMR for transitive dependency updates

- Cookie options exposed through `remix/cookie` now accept lowercase `sameSite` values such as `'lax'`, matching the authentication and session examples.

- Remix server entrypoints can pass `router.fetch` directly to `createRequestListener()` without client metadata being treated as `RequestInit`.

- Publish the in-progress guide chapters with an unfinished notice and links to relevant package READMEs. Installed guides and READMEs link to bundled README mirrors instead of hosted documentation (see #11920).

- Declare which `remix` entry points have side effects based on their owning packages.

- `remix/ui-hmr` now preserves hoisted function declarations written after a component's render return, so valid closures continue to work in browser development builds.

- Align frame identification and named targeting in the default browser resolver with server-side rendering, including top-frame navigation and reloads. Browser frame requests also report server rendering errors through `render()`'s configured error handler or default reporter (see #11941).

- Allow client entry props to use ordinary interfaces, including nested objects whose properties are all optional (see #11918).

- Bumped `@remix-run/*` dependencies:
  - [`assert@0.3.1`](https://github.com/remix-run/remix/releases/tag/assert@0.3.1)
  - [`assets@0.8.0`](https://github.com/remix-run/remix/releases/tag/assets@0.8.0)
  - [`async-context-middleware@0.3.8`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.3.8)
  - [`auth@0.3.3`](https://github.com/remix-run/remix/releases/tag/auth@0.3.3)
  - [`auth-middleware@0.2.8`](https://github.com/remix-run/remix/releases/tag/auth-middleware@0.2.8)
  - [`cli@0.8.0`](https://github.com/remix-run/remix/releases/tag/cli@0.8.0)
  - [`compression-middleware@0.1.16`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.16)
  - [`cookie@0.7.1`](https://github.com/remix-run/remix/releases/tag/cookie@0.7.1)
  - [`cop-middleware@0.1.11`](https://github.com/remix-run/remix/releases/tag/cop-middleware@0.1.11)
  - [`cors-middleware@0.2.1`](https://github.com/remix-run/remix/releases/tag/cors-middleware@0.2.1)
  - [`csrf-middleware@0.2.0`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@0.2.0)
  - [`fetch-proxy@0.9.0`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@0.9.0)
  - [`fetch-router@0.22.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.2)
  - [`file-storage@0.13.8`](https://github.com/remix-run/remix/releases/tag/file-storage@0.13.8)
  - [`file-storage-s3@0.1.6`](https://github.com/remix-run/remix/releases/tag/file-storage-s3@0.1.6)
  - [`form-data-middleware@0.3.8`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.3.8)
  - [`form-data-parser@0.17.7`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.7)
  - [`fs@0.4.7`](https://github.com/remix-run/remix/releases/tag/fs@0.4.7)
  - [`headers@0.21.3`](https://github.com/remix-run/remix/releases/tag/headers@0.21.3)
  - [`html-template@0.3.2`](https://github.com/remix-run/remix/releases/tag/html-template@0.3.2)
  - [`lazy-file@5.0.7`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.7)
  - [`logger-middleware@0.3.8`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.3.8)
  - [`method-override-middleware@0.1.16`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.16)
  - [`mime@0.4.3`](https://github.com/remix-run/remix/releases/tag/mime@0.4.3)
  - [`multipart-parser@0.16.6`](https://github.com/remix-run/remix/releases/tag/multipart-parser@0.16.6)
  - [`multiple-import-maps-polyfill@0.1.1`](https://github.com/remix-run/remix/releases/tag/multiple-import-maps-polyfill@0.1.1)
  - [`node-fetch-server@0.14.2`](https://github.com/remix-run/remix/releases/tag/node-fetch-server@0.14.2)
  - [`node-hmr@0.2.1`](https://github.com/remix-run/remix/releases/tag/node-hmr@0.2.1)
  - [`node-tsx@0.1.2`](https://github.com/remix-run/remix/releases/tag/node-tsx@0.1.2)
  - [`render-middleware@0.3.2`](https://github.com/remix-run/remix/releases/tag/render-middleware@0.3.2)
  - [`response@0.3.10`](https://github.com/remix-run/remix/releases/tag/response@0.3.10)
  - [`route-pattern@0.25.0`](https://github.com/remix-run/remix/releases/tag/route-pattern@0.25.0)
  - [`session@0.4.3`](https://github.com/remix-run/remix/releases/tag/session@0.4.3)
  - [`session-middleware@0.5.1`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.5.1)
  - [`session-storage-memcache@0.1.3`](https://github.com/remix-run/remix/releases/tag/session-storage-memcache@0.1.3)
  - [`session-storage-redis@0.1.2`](https://github.com/remix-run/remix/releases/tag/session-storage-redis@0.1.2)
  - [`spa@0.1.3`](https://github.com/remix-run/remix/releases/tag/spa@0.1.3)
  - [`static-middleware@0.4.17`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.17)
  - [`tar-parser@0.8.1`](https://github.com/remix-run/remix/releases/tag/tar-parser@0.8.1)
  - [`terminal@0.1.2`](https://github.com/remix-run/remix/releases/tag/terminal@0.1.2)
  - [`test@0.6.2`](https://github.com/remix-run/remix/releases/tag/test@0.6.2)
  - [`ui@0.11.0`](https://github.com/remix-run/remix/releases/tag/ui@0.11.0)
  - [`ui-hmr@0.1.1`](https://github.com/remix-run/remix/releases/tag/ui-hmr@0.1.1)

## v3.0.0-rc.3

### Pre-release Changes

- BREAKING CHANGE: `remix/data-table` now treats dotted strings passed as comparison values as scalar values. Use table column references for column-to-column comparisons.

- BREAKING CHANGE: Raw HTML rendered through `remix/ui` must now be explicitly authorized with `unsafeHTML()`. This applies to `innerHTML` and both iframe `srcDoc` spellings (`srcDoc` and `srcdoc`). `outerHTML` is not supported because it would replace a reconciler-owned element. The helper preserves its input exactly and does not sanitize it.

  ```diff
  -import type { Handle } from 'remix/ui'
  +import { unsafeHTML } from 'remix/ui'
  +import type { Handle } from 'remix/ui'

   function Content(handle: Handle<{ html: string }>) {
  -  return () => <div innerHTML={handle.props.html} />
  +  return () => <div innerHTML={unsafeHTML(handle.props.html)} />
   }
  ```

- BREAKING CHANGE: `Cookie.secure` from `remix/cookie` returns `undefined` when unconfigured. Use `cookie.secure ?? false` when a boolean is required. Session middleware now defaults to `Secure` on HTTPS requests while preserving explicit cookie settings.

- BREAKING CHANGE: `remix/middleware/session` now enforces configured cookie lifetimes before loading session data. Existing cookies without expiration metadata start a new session when `maxAge` or `expires` is configured. Sessions without a configured lifetime retain their existing behavior.

- BREAKING CHANGE: `remix/tar-parser` now defaults to `pathPolicy: 'relative'`, rejecting invalid entry names and link targets with `TarParseError`. Entry names must be relative without parent components; symlink and hard-link targets must stay within the archive when resolved from the link's parent and archive root, respectively. Set `pathPolicy: 'preserve'` to process unrestricted decoded paths while retaining archive limits and header structure validation:

  ```diff
  -await parseTar(archive, handleEntry)
  +await parseTar(archive, { pathPolicy: 'preserve' }, handleEntry)
  ```

  See the [tar-parser changelog](https://github.com/remix-run/remix/blob/main/packages/tar-parser/CHANGELOG.md) for details.

- BREAKING CHANGE: `remix/tar-parser` now limits entry bodies to 2 MiB, total archive input to 20 MiB, and entry counts to 5,000 by default. These limits are configurable through `maxEntrySize`, `maxTotalSize`, and `maxEntries`, with an `Infinity` opt-out and named limit errors. See the [tar-parser changelog](https://github.com/remix-run/remix/blob/main/packages/tar-parser/CHANGELOG.md) for migration details.

- Expose `compileOrderByDirection()` through `remix/data-table/sql-helpers`.

- Ship a generated `INDEX.md` that maps app workflows to installed guides and `remix/*` imports to the most specific installed README available.

- Compressed HTML from `remix/middleware/compression` now streams incrementally by default, so initial UI and Frame fallbacks can reach the browser before deferred Frames resolve. Explicit zlib and Brotli `flush` options continue to override the streaming-safe defaults.

- Bumped `@remix-run/*` dependencies:
  - [`assets@0.7.1`](https://github.com/remix-run/remix/releases/tag/assets@0.7.1)
  - [`async-context-middleware@0.3.7`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.3.7)
  - [`auth@0.3.2`](https://github.com/remix-run/remix/releases/tag/auth@0.3.2)
  - [`auth-middleware@0.2.7`](https://github.com/remix-run/remix/releases/tag/auth-middleware@0.2.7)
  - [`cli@0.7.1`](https://github.com/remix-run/remix/releases/tag/cli@0.7.1)
  - [`compression-middleware@0.1.15`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.15)
  - [`cookie@0.7.0`](https://github.com/remix-run/remix/releases/tag/cookie@0.7.0)
  - [`cop-middleware@0.1.10`](https://github.com/remix-run/remix/releases/tag/cop-middleware@0.1.10)
  - [`cors-middleware@0.2.0`](https://github.com/remix-run/remix/releases/tag/cors-middleware@0.2.0)
  - [`csrf-middleware@0.1.10`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@0.1.10)
  - [`data-schema@0.3.1`](https://github.com/remix-run/remix/releases/tag/data-schema@0.3.1)
  - [`data-table@0.6.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.6.0)
  - [`data-table-mysql@0.5.3`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.5.3)
  - [`data-table-postgres@0.5.3`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.5.3)
  - [`data-table-sqlite@0.6.3`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.6.3)
  - [`fetch-proxy@0.8.6`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@0.8.6)
  - [`fetch-router@0.22.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.1)
  - [`file-storage-s3@0.1.5`](https://github.com/remix-run/remix/releases/tag/file-storage-s3@0.1.5)
  - [`form-data-middleware@0.3.7`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.3.7)
  - [`form-data-parser@0.17.6`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.6)
  - [`headers@0.21.2`](https://github.com/remix-run/remix/releases/tag/headers@0.21.2)
  - [`logger-middleware@0.3.7`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.3.7)
  - [`method-override-middleware@0.1.15`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.15)
  - [`multipart-parser@0.16.5`](https://github.com/remix-run/remix/releases/tag/multipart-parser@0.16.5)
  - [`render-middleware@0.3.1`](https://github.com/remix-run/remix/releases/tag/render-middleware@0.3.1)
  - [`response@0.3.9`](https://github.com/remix-run/remix/releases/tag/response@0.3.9)
  - [`route-pattern@0.24.1`](https://github.com/remix-run/remix/releases/tag/route-pattern@0.24.1)
  - [`session-middleware@0.5.0`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.5.0)
  - [`spa@0.1.2`](https://github.com/remix-run/remix/releases/tag/spa@0.1.2)
  - [`static-middleware@0.4.16`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.16)
  - [`tar-parser@0.8.0`](https://github.com/remix-run/remix/releases/tag/tar-parser@0.8.0)
  - [`test@0.6.1`](https://github.com/remix-run/remix/releases/tag/test@0.6.1)
  - [`ui@0.10.0`](https://github.com/remix-run/remix/releases/tag/ui@0.10.0)

## v3.0.0-rc.2

### Pre-release Changes

- BREAKING CHANGE: Asset fingerprints from `remix/assets` now use hashes of the final file contents. Replace `fingerprint: { buildId }` with `fingerprint: true`. If you use a persistent `files.cache`, move the build identifier to `files.cacheKey` to keep reusing cached files across server restarts. See the [asset server migration steps](https://github.com/remix-run/remix/blob/main/packages/assets/CHANGELOG.md#v070) (see #11706).

- BREAKING CHANGE: Browser scripts served by `remix/assets` now use import maps to resolve imports. Replace separate `getHref()` and `getPreloads()` calls with `getScriptEntry()`, and render `<ImportMap value={importMap} />` from `remix/ui/server` before the entry's preloads and module script.

  Apps with client entries or HMR should also configure `remix/multiple-import-maps-polyfill` for browsers that need support for import maps added at runtime. New apps include this setup. Existing apps should follow the [asset server migration steps](https://github.com/remix-run/remix/blob/main/packages/assets/CHANGELOG.md#v070), including changes to custom rendering integrations (see #11706).

- BREAKING CHANGE: `remix/router` now returns `405 Method Not Allowed` with an `Allow` header when a URL matches a route but the request method does not. These requests previously reached `defaultHandler`, which returned 404 by default. Register an `ANY` route if you need a custom handler for every method at that URL.

  `GET` routes now also serve `HEAD` requests with the same status and headers and an empty body. Explicit `HEAD` routes still take precedence. See the [router release notes](https://github.com/remix-run/remix/blob/main/packages/fetch-router/CHANGELOG.md#v0220) (see #11767).

- BREAKING CHANGE: Custom browser HMR events from `remix/assets` and `remix/node-hmr` now carry update data in a `data` record. Replace top-level `timestamp` and `updates` fields with a named entry such as `data: { 'my-tool@1': { timestamp, updates } }`.

  Apps using the standard asset server and `createBrowserHmrChannel()` integration need no changes to their event handling. See the [HMR migration example](https://github.com/remix-run/remix/blob/main/packages/node-hmr/CHANGELOG.md#v020) (see #11706).

- Added `remix/multiple-import-maps-polyfill` to load and preload JavaScript modules that depend on import maps added at runtime. `importModule()` uses native imports in browsers with support and the polyfill in other browsers. See the [usage guide](https://github.com/remix-run/remix/tree/main/packages/multiple-import-maps-polyfill#usage) (see #11706).

- Fixed scroll timing during frame navigation and history restoration in `remix/ui`. Frames now show HTML validation and error responses with `3xx` or `4xx` status codes, and browsers without `NavigateEvent.sourceElement` support fall back to full document navigation. See the [UI release notes](https://github.com/remix-run/remix/blob/main/packages/ui/CHANGELOG.md#v090).

- Bumped `@remix-run/*` dependencies:
  - [`assets@0.7.0`](https://github.com/remix-run/remix/releases/tag/assets@0.7.0)
  - [`async-context-middleware@0.3.6`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.3.6)
  - [`auth@0.3.1`](https://github.com/remix-run/remix/releases/tag/auth@0.3.1)
  - [`auth-middleware@0.2.6`](https://github.com/remix-run/remix/releases/tag/auth-middleware@0.2.6)
  - [`cli@0.7.0`](https://github.com/remix-run/remix/releases/tag/cli@0.7.0)
  - [`compression-middleware@0.1.14`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.14)
  - [`cop-middleware@0.1.9`](https://github.com/remix-run/remix/releases/tag/cop-middleware@0.1.9)
  - [`cors-middleware@0.1.9`](https://github.com/remix-run/remix/releases/tag/cors-middleware@0.1.9)
  - [`csrf-middleware@0.1.9`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@0.1.9)
  - [`data-table@0.5.1`](https://github.com/remix-run/remix/releases/tag/data-table@0.5.1)
  - [`data-table-mysql@0.5.2`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.5.2)
  - [`data-table-postgres@0.5.2`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.5.2)
  - [`data-table-sqlite@0.6.2`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.6.2)
  - [`fetch-router@0.22.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.0)
  - [`form-data-middleware@0.3.6`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.3.6)
  - [`logger-middleware@0.3.6`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.3.6)
  - [`method-override-middleware@0.1.14`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.14)
  - [`multiple-import-maps-polyfill@0.1.0`](https://github.com/remix-run/remix/releases/tag/multiple-import-maps-polyfill@0.1.0)
  - [`node-hmr@0.2.0`](https://github.com/remix-run/remix/releases/tag/node-hmr@0.2.0)
  - [`render-middleware@0.3.0`](https://github.com/remix-run/remix/releases/tag/render-middleware@0.3.0)
  - [`session-middleware@0.4.1`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.4.1)
  - [`spa@0.1.1`](https://github.com/remix-run/remix/releases/tag/spa@0.1.1)
  - [`static-middleware@0.4.15`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.15)
  - [`ui@0.9.0`](https://github.com/remix-run/remix/releases/tag/ui@0.9.0)

## v3.0.0-rc.1

### Pre-release Changes

- BREAKING CHANGE: In `createAssetServer()` from `remix/assets`, replace the `fileMap` option with optional directory-based `mounts`. Mounts recursively preserve the path beneath each public and filesystem root, keeping module URLs aligned with the filesystem hierarchy used for package resolution.

  When `mounts` is omitted, the asset server uses `{ app: 'app', npm: 'node_modules' }`.

  To migrate an app whose `fileMap` is equivalent to the new defaults, remove the `fileMap` option entirely:

  ```ts
  // before
  createAssetServer({
    basePath: '/assets',
    fileMap: {
      '/app/*path': 'app/*path',
      '/npm/*path': 'node_modules/*path',
    },
    // ...
  })

  // after
  createAssetServer({
    basePath: '/assets',
    // ...
  })
  ```

  To migrate custom `fileMap` rules that preserve directory hierarchy, remove the trailing wildcard from both sides and rename `fileMap` to `mounts`:

  ```ts
  // before
  createAssetServer({
    basePath: '/assets',
    fileMap: {
      '/source/*path': 'app/*path',
      '/vendor/*path': 'node_modules/*path',
    },
    // ...
  })

  // after
  createAssetServer({
    basePath: '/assets',
    mounts: {
      source: 'app',
      vendor: 'node_modules',
    },
    // ...
  })
  ```

- BREAKING CHANGE: Remove the built-in Atmosphere auth provider and its DPoP-specific types from `remix/auth`. Use `OAuthTokens` in place of `OAuthStandardTokens`. Custom provider packages can use `createOAuthProvider()` and extend `OAuthTokens` with protocol-specific data. Applications using the Atmosphere provider must remove it or move their atproto authentication to a separate package.

- BREAKING CHANGE: Remove `addEventListeners()` from `remix/ui`. Use native `target.addEventListener(type, listener, { signal })` instead. If a listener used the helper's second callback argument, create an `AbortController` and abort it when the listener runs again or its lifetime signal aborts.

- BREAKING CHANGE: Remix UI framework-owned DOM attributes now consistently use the `data-rmx-*` namespace. Update navigation, DOM preservation, and reconciliation key attributes to their new `data-rmx-*` names.

- BREAKING CHANGE: During server rendering through `remix/ui`, script elements with non-string children previously serialized those children as escaped HTML text. They now render empty and report an error. Pass a single string child to preserve script content without HTML entity escaping; script-tag sequences that could terminate the element remain escaped.

- Add `remix db rollback` for reverting applied migrations with step, target, and dry-run bounds (see #11723).

- Add shared asset configuration and inspection through `remix/cli` and `remix/assets`, including `loadConfig()`, `remix assets`, `remix assets inspect <url-or-file>`, `assetServer.getAssets()`, and `assetServer.getAssetDetails()` (see #11726).

- Add the `runRemixDb()` rollback command through `remix/data-table/cli` (see #11723).

- Add a `package.json` export:
  - `remix/spa` to expose SPA render middleware and the client runtime from `@remix-run/spa`

- Add the conventional Remix UI `render()` middleware to `remix/middleware/render`, including built-in frame and client-entry asset integration (see #11607).

- Ship the `remix.json` JSON Schema at `remix/schema/remix.json` so projects can use version-matched editor validation without a network connection.

- Move Remix 3 from beta to its first release candidate, `3.0.0-rc.1`.

- Bumped `@remix-run/*` dependencies:
  - [`assets@0.6.0`](https://github.com/remix-run/remix/releases/tag/assets@0.6.0)
  - [`auth@0.3.0`](https://github.com/remix-run/remix/releases/tag/auth@0.3.0)
  - [`cli@0.6.0`](https://github.com/remix-run/remix/releases/tag/cli@0.6.0)
  - [`data-table@0.5.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.5.0)
  - [`data-table-mysql@0.5.1`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.5.1)
  - [`data-table-postgres@0.5.1`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.5.1)
  - [`data-table-sqlite@0.6.1`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.6.1)
  - [`render-middleware@0.2.0`](https://github.com/remix-run/remix/releases/tag/render-middleware@0.2.0)
  - [`spa@0.1.0`](https://github.com/remix-run/remix/releases/tag/spa@0.1.0)
  - [`ui@0.8.0`](https://github.com/remix-run/remix/releases/tag/ui@0.8.0)

## v3.0.0-beta.10

### Pre-release Changes

- BREAKING CHANGE: Beta.10 supersedes beta.6 through beta.9 and consolidates their changes into one supported prerelease. Legacy package-aligned `remix/*` aliases have been removed in favor of canonical entrypoints that group related APIs together. Update imports when moving from beta.5 to beta.10:

  ```diff
  - import { requireAuth } from 'remix/auth-middleware'
  - import { createPostgresDatabase } from 'remix/data-table-postgres'
  - import { createRouter } from 'remix/fetch-router'
  + import { requireAuth } from 'remix/middleware/auth'
  + import { createPostgresDatabase } from 'remix/data-table/postgres'
  + import { createRouter } from 'remix/router'
  ```

  The same canonical structure applies to the other entrypoints: middleware lives under `remix/middleware/*`, database dialects under `remix/data-table/*`, storage adapters under `remix/file-storage/*` and `remix/session-storage/*`, and route definitions move from `remix/fetch-router/routes` to `remix/routes`.

- BREAKING CHANGE: `createAssetServer()` from `remix/assets` now uses `allowFiles` and `denyFiles` instead of `allow` and `deny` for file path access rules:

  ```diff
   import { createAssetServer } from 'remix/assets'

   export const assetServer = createAssetServer({
  -  allow: ['app/routes.ts', 'app/**/public/**'],
  -  deny: ['app/**/*.test.*'],
  +  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  +  denyFiles: ['app/**/*.test.*'],
   })
  ```

- BREAKING CHANGE: `remix/cookie` now treats custom `encode` and `decode` functions as the complete cookie value codec. Custom encoded values are signed and serialized as-is instead of being wrapped in Remix's default base64 encoding. The default codec keeps the existing base64-safe representation.

- BREAKING CHANGE: Route patterns now use delimiter-bounded params. Params stop at raw `/` and `.`, but not `-`, so a pattern such as `/:year-:month` must become one inseparable param such as `/:date`, or place the captures in separate path segments. Ambiguous adjacent captures are now rejected, and matching work is bounded to prevent pathological patterns (see #11651).

- BREAKING CHANGE: Href helpers from `remix/route-pattern/href` and `remix/routes` now take search parameters in a `searchParams` options property:

  ```diff
  - const href = userRoute.href({ id: '123' }, { tab: 'settings' })
  + const href = userRoute.href(
  +   { id: '123' },
  +   { searchParams: { tab: 'settings' } },
  + )
  ```

  The options object also accepts a `baseURL` for generating path-relative same-origin hrefs. Route matching accepts the same option for relative URL strings, and `searchParams` accepts both typed objects and `URLSearchParams`.

- BREAKING CHANGE: `remix/middleware/session` now makes session cookies HTTP-only when `httpOnly` is omitted. Set `httpOnly: false` explicitly if client-side JavaScript must read the cookie. `Cookie.httpOnly` from `remix/cookie` now returns `boolean | undefined` so omitted and explicitly disabled settings can be distinguished.

- BREAKING CHANGE: Run tests with `remix test` instead of the removed `remix-test` executable, and move settings from `remix-test.config.ts` or `.js` into the `test` property of `remix.json`:

  ```diff
  - remix-test --type server --concurrency 1
  + remix test --type server --concurrency 1
  ```

  ```jsonc
  {
    "$schema": "./node_modules/remix/schema/remix.json",
    "test": {
      "type": ["server"],
      "concurrency": 1,
      "quiet": true,
    },
  }
  ```

  The programmatic `runRemixTest()` API from `remix/test/cli` now accepts typed runner options instead of raw command-line arguments. The test runner also adds `--only` for matching suite or test names, `--quiet` for omitting skipped tests, and defaults `NODE_ENV` to `test` when it is not already set (see #11623, #11628).

- BREAKING CHANGE: Browser frame resolvers now receive one options object instead of positional `signal` and `target` arguments:

  ```diff
  - async function resolveFrame(src, signal, target) {
  + async function resolveFrame(src, options) {
  +   const { signal, target } = options ?? {}
      // ...
    }
  ```

- Add an `allowPackages` option to `createAssetServer()` from `remix/assets`. This allows a package and its dependencies to be served without listing every file the package may load:

  ```ts
  import { createAssetServer } from 'remix/assets'

  export const assetServer = createAssetServer({
    allowFiles: ['app/routes.ts', 'app/**/public/**'],
    allowPackages: ['remix'],
  })
  ```

- Added a new `remix db` workflow for inspecting migration status, migrating, seeding, wiping, and resetting the current app database. Configure a built-in SQLite, PostgreSQL, or MySQL database in `remix.json`; for example:

  ```jsonc
  {
    "$schema": "./node_modules/remix/schema/remix.json",
    "db": {
      "adapter": {
        "type": "sqlite",
        "filename": "./db/app.sqlite",
      },
      "migrations": {
        "directory": "./db/migrations",
      },
      "seed": "./db/seed.sql",
    },
  }
  ```

  The same configuration then powers the complete local database lifecycle:

  ```sh
  remix db status
  remix db migrate
  remix db seed
  remix db reset --force
  ```

  Command flags override configured values, database commands work from project subdirectories by finding the nearest `remix.json`, and destructive `wipe` and `reset` commands require `--force` (see #11608, #11639).

- Added an optional JSONC `remix.json` file for shared `remix db`, `remix test`, and `remix doctor` settings. Relative paths and globs resolve from the configuration file, command-line options take precedence, and the global `remix --config <path>` option selects a different file (see #11628, #11638, #11639).

- Added complete `createPostgresDatabase()`, `createMysqlDatabase()`, and `createSqliteDatabase()` factories through `remix/data-table/postgres`, `remix/data-table/mysql`, and `remix/data-table/sqlite`. These return the `Database` used for queries and lifecycle operations such as `migrate()`, `migrationStatus()`, `reset()`, `wipe()`, and `close()` (see #11608, #11639).

  BREAKING CHANGE: Replace the removed adapter and migration-runner APIs with a concrete database and its lifecycle methods:

  ```diff
  - import { createDatabase } from 'remix/data-table'
  - import { createPostgresDatabaseAdapter } from 'remix/data-table/postgres'
  + import { createPostgresDatabase } from 'remix/data-table/postgres'
  - const db = createDatabase(
  -   createPostgresDatabaseAdapter({ connectionString: process.env.DATABASE_URL }),
  - )
  + const db = createPostgresDatabase({
  +   connectionString: process.env.DATABASE_URL,
  + })
  - await migrationRunner.migrate()
  + await db.migrate(migrations)
  ```

  Applications should use a dialect factory; database integration packages can extend `Database` with a composed `DatabaseDriver` from `remix/data-table`.

- Beta.10 includes an integrated full-stack hot module replacement workflow. Run `npm run hmr` in a newly generated project to reload server modules and update compatible UI components in place while preserving their state.

  New projects include the script and a complete `hmr.ts` runner. The core setup looks like this:

  ```json
  {
    "scripts": {
      "hmr": "NODE_ENV=development node hmr.ts"
    }
  }
  ```

  ```ts
  // hmr.ts (excerpt)
  import { run } from 'remix/node-hmr'

  const hmrRunner = run('server.ts', {
    nodeArgs: ['--import', 'remix/node-tsx', '--import', 'remix/ui-hmr/node'],
    browserHmrChannel: { port: 44101 },
  })
  ```

  `remix/node-hmr`, `remix/ui-hmr`, and `remix/assets` coordinate server and browser updates through the standard `import.meta.hot` API. Browser-reachable source is scaffolded in colocated `public/` directories so the server/browser boundary remains explicit.

- Remix UI navigation now progressively enhances same-origin forms into frame navigations. Forms support `rmx-target`, `rmx-document`, and `rmx-history="push|replace"`; resolvers receive native submission data and may return a `Response`, including redirected responses whose final URL becomes the top frame's canonical location. The new `rmx-preserve-dom` attribute protects client-owned subtrees such as custom elements during reloads, and `run()` exposes `app.frames` for inspecting the current frame collection.

- `run()` from `remix/ui` now fetches frame HTML by default, so apps no longer need a custom `resolveFrame` just to enable frame reloads and same-origin link and form navigation:

  ```diff
   let app = run({
     loadModule,
  -  resolveFrame: (src, options) => fetch(src, { signal: options?.signal }),
   })
  ```

  Keep a custom resolver when the app needs custom request headers, body encoding, response handling, or error UI. Add `rmx-document` to a link or form to leave that navigation to the browser (see #11693).

- Allow `resolveClientEntry()` in `remix/ui` to return module preload hrefs so client entries can preload their browser module graphs.

- This beta also improves runtime reliability across the stack. UI hydration, document navigation, and frame reloads no longer stall, lose newly rendered siblings, retain stale server-rendered content, or reload the wrong top-frame URL in the fixed edge cases. Styled components adapt to dark color schemes, and server-rendered CSS safely escapes values that could close a `<style>` element. Node handlers now receive native `Request` instances, response compression varies caches correctly by `Accept-Encoding`, proxied responses discard stale encoding and framing headers, and multipart parsing rejects overlong boundaries without stalling non-Node runtimes.

- Fixed fresh Remix projects failing type checking when `staticFiles()` and other router middleware are used together. `remix/middleware/static` continues to use `@remix-run/static-middleware`, now with the same `@remix-run/fetch-router` dependency as `remix/router`, so package managers do not install incompatible `RequestContext` types.

- Bumped `@remix-run/*` dependencies:
  - [`static-middleware@0.4.14`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.14)

## v3.0.0-beta.9

### Pre-release Changes

- `run()` from `remix/ui` now fetches frame HTML by default, so apps no longer need a custom `resolveFrame` just to enable frame reloads and same-origin link and form navigation:

  ```diff
   let app = run({
     loadModule,
  -  resolveFrame: (src, options) => fetch(src, { signal: options?.signal }),
   })
  ```

  Keep a custom resolver when the app needs custom request headers, body encoding, response handling, or error UI. Add `rmx-document` to a link or form to leave that navigation to the browser (see #11693).

- Bumped `@remix-run/*` dependencies:
  - [`ui@0.7.0`](https://github.com/remix-run/remix/releases/tag/ui@0.7.0)

## v3.0.0-beta.8

### Pre-release Changes

- Fixed fresh Remix projects failing type checking when `staticFiles()` and other router middleware were used together. `remix/middleware/static` now uses the same router dependency as `remix/router`, preventing incompatible `RequestContext` types from being installed.

- Bumped `@remix-run/*` dependencies:
  - [`static-files-middleware@0.1.0`](https://github.com/remix-run/remix/releases/tag/static-files-middleware@0.1.0)

## v3.0.0-beta.7

### Pre-release Changes

- Allow `resolveClientEntry()` in `remix/ui` to return module preload hrefs so client entries can preload their browser module graphs

- Bumped `@remix-run/*` dependencies:
  - [`cli@0.5.0`](https://github.com/remix-run/remix/releases/tag/cli@0.5.0)
  - [`ui@0.6.0`](https://github.com/remix-run/remix/releases/tag/ui@0.6.0)

## v3.0.0-beta.6

### Pre-release Changes

- BREAKING CHANGE: Legacy package-aligned `remix/*` aliases have been removed in favor of canonical entrypoints that group related APIs together. Update imports when moving from beta.5 to beta.6:

  ```diff
  - import { requireAuth } from 'remix/auth-middleware'
  - import { createPostgresDatabase } from 'remix/data-table-postgres'
  - import { createRouter } from 'remix/fetch-router'
  + import { requireAuth } from 'remix/middleware/auth'
  + import { createPostgresDatabase } from 'remix/data-table/postgres'
  + import { createRouter } from 'remix/router'
  ```

  The same canonical structure applies to the other entrypoints: middleware lives under `remix/middleware/*`, database dialects under `remix/data-table/*`, storage adapters under `remix/file-storage/*` and `remix/session-storage/*`, and route definitions move from `remix/fetch-router/routes` to `remix/routes`.

- BREAKING CHANGE: `createAssetServer()` from `remix/assets` now uses `allowFiles` and `denyFiles` instead of `allow` and `deny` for file path access rules:

  ```diff
   import { createAssetServer } from 'remix/assets'

   export const assetServer = createAssetServer({
  -  allow: ['app/routes.ts', 'app/**/public/**'],
  -  deny: ['app/**/*.test.*'],
  +  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  +  denyFiles: ['app/**/*.test.*'],
   })
  ```

- BREAKING CHANGE: `remix/cookie` now treats custom `encode` and `decode` functions as the complete cookie value codec. Custom encoded values are signed and serialized as-is instead of being wrapped in Remix's default base64 encoding. The default codec keeps the existing base64-safe representation.

- BREAKING CHANGE: Route patterns now use delimiter-bounded params. Params stop at raw `/` and `.`, but not `-`, so a pattern such as `/:year-:month` must become one inseparable param such as `/:date`, or place the captures in separate path segments. Ambiguous adjacent captures are now rejected, and matching work is bounded to prevent pathological patterns (see #11651).

- BREAKING CHANGE: Href helpers from `remix/route-pattern/href` and `remix/routes` now take search parameters in a `searchParams` options property:

  ```diff
  - const href = userRoute.href({ id: '123' }, { tab: 'settings' })
  + const href = userRoute.href(
  +   { id: '123' },
  +   { searchParams: { tab: 'settings' } },
  + )
  ```

  The options object also accepts a `baseURL` for generating path-relative same-origin hrefs. Route matching accepts the same option for relative URL strings, and `searchParams` accepts both typed objects and `URLSearchParams`.

- BREAKING CHANGE: `remix/middleware/session` now makes session cookies HTTP-only when `httpOnly` is omitted. Set `httpOnly: false` explicitly if client-side JavaScript must read the cookie. `Cookie.httpOnly` from `remix/cookie` now returns `boolean | undefined` so omitted and explicitly disabled settings can be distinguished.

- BREAKING CHANGE: Run tests with `remix test` instead of the removed `remix-test` executable, and move settings from `remix-test.config.ts` or `.js` into the `test` property of `remix.json`:

  ```diff
  - remix-test --type server --concurrency 1
  + remix test --type server --concurrency 1
  ```

  ```jsonc
  {
    "$schema": "./node_modules/remix/schema/remix.json",
    "test": {
      "type": ["server"],
      "concurrency": 1,
      "quiet": true,
    },
  }
  ```

  The programmatic `runRemixTest()` API from `remix/test/cli` now accepts typed runner options instead of raw command-line arguments. The test runner also adds `--only` for matching suite or test names, `--quiet` for omitting skipped tests, and defaults `NODE_ENV` to `test` when it is not already set (see #11623, #11628).

- BREAKING CHANGE: Browser frame resolvers now receive one options object instead of positional `signal` and `target` arguments:

  ```diff
  - async function resolveFrame(src, signal, target) {
  + async function resolveFrame(src, options) {
  +   const { signal, target } = options ?? {}
      // ...
    }
  ```

- Add an `allowPackages` option to `createAssetServer()` from `remix/assets`. This allows a package and its dependencies to be served without listing every file the package may load:

  ```ts
  import { createAssetServer } from 'remix/assets'

  export const assetServer = createAssetServer({
    allowFiles: ['app/routes.ts', 'app/**/public/**'],
    allowPackages: ['remix'],
  })
  ```

- Added a new `remix db` workflow for inspecting migration status, migrating, seeding, wiping, and resetting the current app database. Configure a built-in SQLite, PostgreSQL, or MySQL database in `remix.json`; for example:

  ```jsonc
  {
    "$schema": "./node_modules/remix/schema/remix.json",
    "db": {
      "adapter": {
        "type": "sqlite",
        "filename": "./db/app.sqlite",
      },
      "migrations": {
        "directory": "./db/migrations",
      },
      "seed": "./db/seed.sql",
    },
  }
  ```

  The same configuration then powers the complete local database lifecycle:

  ```sh
  remix db status
  remix db migrate
  remix db seed
  remix db reset --force
  ```

  Command flags override configured values, database commands work from project subdirectories by finding the nearest `remix.json`, and destructive `wipe` and `reset` commands require `--force` (see #11608, #11639).

- Added an optional JSONC `remix.json` file for shared `remix db`, `remix test`, and `remix doctor` settings. Relative paths and globs resolve from the configuration file, command-line options take precedence, and the global `remix --config <path>` option selects a different file (see #11628, #11638, #11639).

- Added complete `createPostgresDatabase()`, `createMysqlDatabase()`, and `createSqliteDatabase()` factories through `remix/data-table/postgres`, `remix/data-table/mysql`, and `remix/data-table/sqlite`. These return the `Database` used for queries and lifecycle operations such as `migrate()`, `migrationStatus()`, `reset()`, `wipe()`, and `close()` (see #11608, #11639).

  BREAKING CHANGE: Replace the removed adapter and migration-runner APIs with a concrete database and its lifecycle methods:

  ```diff
  - import { createDatabase } from 'remix/data-table'
  - import { createPostgresDatabaseAdapter } from 'remix/data-table/postgres'
  + import { createPostgresDatabase } from 'remix/data-table/postgres'
  - const db = createDatabase(
  -   createPostgresDatabaseAdapter({ connectionString: process.env.DATABASE_URL }),
  - )
  + const db = createPostgresDatabase({
  +   connectionString: process.env.DATABASE_URL,
  + })
  - await migrationRunner.migrate()
  + await db.migrate(migrations)
  ```

  Applications should use a dialect factory; database integration packages can extend `Database` with a composed `DatabaseDriver` from `remix/data-table`.

- Beta.6 adds an integrated full-stack hot module replacement workflow. Run `npm run hmr` in a newly generated project to reload server modules and update compatible UI components in place while preserving their state.

  New projects include the script and a complete `hmr.ts` runner. The core setup looks like this:

  ```json
  {
    "scripts": {
      "hmr": "NODE_ENV=development node hmr.ts"
    }
  }
  ```

  ```ts
  // hmr.ts (excerpt)
  import { run } from 'remix/node-hmr'

  const hmrRunner = run('server.ts', {
    nodeArgs: ['--import', 'remix/node-tsx', '--import', 'remix/ui-hmr/node'],
    browserHmrChannel: { port: 44101 },
  })
  ```

  `remix/node-hmr`, `remix/ui-hmr`, and `remix/assets` coordinate server and browser updates through the standard `import.meta.hot` API. Browser-reachable source is scaffolded in colocated `public/` directories so the server/browser boundary remains explicit.

- Remix UI navigation now progressively enhances same-origin forms into frame navigations. Forms support `rmx-target`, `rmx-document`, and `rmx-history="push|replace"`; resolvers receive native submission data and may return a `Response`, including redirected responses whose final URL becomes the top frame's canonical location. The new `rmx-preserve-dom` attribute protects client-owned subtrees such as custom elements during reloads, and `run()` exposes `app.frames` for inspecting the current frame collection.

- This beta also improves runtime reliability across the stack. UI hydration, document navigation, and frame reloads no longer stall, lose newly rendered siblings, retain stale server-rendered content, or reload the wrong top-frame URL in the fixed edge cases. Styled components adapt to dark color schemes, and server-rendered CSS safely escapes values that could close a `<style>` element. Node handlers now receive native `Request` instances, response compression varies caches correctly by `Accept-Encoding`, proxied responses discard stale encoding and framing headers, and multipart parsing rejects overlong boundaries without stalling non-Node runtimes.

- Bumped `@remix-run/*` dependencies:
  - [`assets@0.5.0`](https://github.com/remix-run/remix/releases/tag/assets@0.5.0)
  - [`async-context-middleware@0.3.5`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.3.5)
  - [`auth@0.2.7`](https://github.com/remix-run/remix/releases/tag/auth@0.2.7)
  - [`auth-middleware@0.2.5`](https://github.com/remix-run/remix/releases/tag/auth-middleware@0.2.5)
  - [`cli@0.4.0`](https://github.com/remix-run/remix/releases/tag/cli@0.4.0)
  - [`compression-middleware@0.1.13`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.13)
  - [`cookie@0.6.0`](https://github.com/remix-run/remix/releases/tag/cookie@0.6.0)
  - [`cop-middleware@0.1.8`](https://github.com/remix-run/remix/releases/tag/cop-middleware@0.1.8)
  - [`cors-middleware@0.1.8`](https://github.com/remix-run/remix/releases/tag/cors-middleware@0.1.8)
  - [`csrf-middleware@0.1.8`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@0.1.8)
  - [`data-table@0.4.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.4.0)
  - [`data-table-mysql@0.5.0`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.5.0)
  - [`data-table-postgres@0.5.0`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.5.0)
  - [`data-table-sqlite@0.6.0`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.6.0)
  - [`fetch-proxy@0.8.5`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@0.8.5)
  - [`fetch-router@0.21.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.21.0)
  - [`form-data-middleware@0.3.5`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.3.5)
  - [`form-data-parser@0.17.5`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.5)
  - [`logger-middleware@0.3.5`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.3.5)
  - [`method-override-middleware@0.1.13`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.13)
  - [`multipart-parser@0.16.4`](https://github.com/remix-run/remix/releases/tag/multipart-parser@0.16.4)
  - [`node-fetch-server@0.14.1`](https://github.com/remix-run/remix/releases/tag/node-fetch-server@0.14.1)
  - [`node-hmr@0.1.0`](https://github.com/remix-run/remix/releases/tag/node-hmr@0.1.0)
  - [`render-middleware@0.1.5`](https://github.com/remix-run/remix/releases/tag/render-middleware@0.1.5)
  - [`response@0.3.8`](https://github.com/remix-run/remix/releases/tag/response@0.3.8)
  - [`route-pattern@0.24.0`](https://github.com/remix-run/remix/releases/tag/route-pattern@0.24.0)
  - [`session-middleware@0.4.0`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.4.0)
  - [`static-middleware@0.4.13`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.13)
  - [`test@0.6.0`](https://github.com/remix-run/remix/releases/tag/test@0.6.0)
  - [`ui@0.5.0`](https://github.com/remix-run/remix/releases/tag/ui@0.5.0)
  - [`ui-hmr@0.1.0`](https://github.com/remix-run/remix/releases/tag/ui-hmr@0.1.0)

## v3.0.0-beta.5

### Pre-release Changes

- Added `package.json` `exports`:
  - `remix/ui/accordion` to re-export APIs from `@remix-run/ui/accordion`
  - `remix/ui/accordion/primitives` to re-export APIs from `@remix-run/ui/accordion/primitives`
  - `remix/ui/anchor` to re-export APIs from `@remix-run/ui/anchor`
  - `remix/ui/breadcrumbs` to re-export APIs from `@remix-run/ui/breadcrumbs`
  - `remix/ui/button` to re-export APIs from `@remix-run/ui/button`
  - `remix/ui/checkbox` to re-export APIs from `@remix-run/ui/checkbox`
  - `remix/ui/combobox` to re-export APIs from `@remix-run/ui/combobox`
  - `remix/ui/combobox/primitives` to re-export APIs from `@remix-run/ui/combobox/primitives`
  - `remix/ui/input` to re-export APIs from `@remix-run/ui/input`
  - `remix/ui/listbox` to re-export APIs from `@remix-run/ui/listbox`
  - `remix/ui/menu` to re-export APIs from `@remix-run/ui/menu`
  - `remix/ui/menu/primitives` to re-export APIs from `@remix-run/ui/menu/primitives`
  - `remix/ui/popover` to re-export APIs from `@remix-run/ui/popover`
  - `remix/ui/radio` to re-export APIs from `@remix-run/ui/radio`
  - `remix/ui/select` to re-export APIs from `@remix-run/ui/select`
  - `remix/ui/select/primitives` to re-export APIs from `@remix-run/ui/select/primitives`
  - `remix/ui/tabs` to re-export APIs from `@remix-run/ui/tabs`
  - `remix/ui/tabs/primitives` to re-export APIs from `@remix-run/ui/tabs/primitives`
  - `remix/ui/toggle` to re-export APIs from `@remix-run/ui/toggle`
  - `remix/ui/toggle/primitives` to re-export APIs from `@remix-run/ui/toggle/primitives`

  Removed helper re-exports from `remix/ui`:
  - `flashAttribute`
  - `hiddenTypeahead`
  - `matchNextItemBySearchText`
  - `onKeyDown`
  - `SearchValue`
  - `wait`
  - `waitForCssTransition`

  Updated `remix/route-pattern` exports for the `RoutePattern` API:
  - Added `getRoutePatternCaptures`, `RoutePatternCapture`, and `RoutePatternJSON` to `remix/route-pattern`
  - Added `CreateHrefErrorDetails` to `remix/route-pattern/href`
  - Added `MatchParamMeta` to `remix/route-pattern/match`

  Removed `package.json` `exports`:
  - `remix/components/accordion`
  - `remix/components/accordion/primitives`
  - `remix/components/anchor`
  - `remix/components/breadcrumbs`
  - `remix/components/button`
  - `remix/components/checkbox`
  - `remix/components/checkbox/primitives`
  - `remix/components/combobox`
  - `remix/components/combobox/primitives`
  - `remix/components/input`
  - `remix/components/listbox`
  - `remix/components/menu`
  - `remix/components/menu/primitives`
  - `remix/components/popover`
  - `remix/components/select`
  - `remix/components/select/primitives`
  - `remix/ui/glyph`
  - `remix/ui/scroll-lock`
  - `remix/ui/separator`
  - `remix/ui/theme`

- Added the `trustProxy` option to `remix/node-fetch-server` for apps behind trusted reverse proxies that need `request.url` and handler client address information to reflect trusted `Forwarded` and `X-Forwarded-*` headers.

- Bumped `@remix-run/*` dependencies:
  - [`assets@0.4.4`](https://github.com/remix-run/remix/releases/tag/assets@0.4.4)
  - [`async-context-middleware@0.3.4`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.3.4)
  - [`auth@0.2.6`](https://github.com/remix-run/remix/releases/tag/auth@0.2.6)
  - [`auth-middleware@0.2.4`](https://github.com/remix-run/remix/releases/tag/auth-middleware@0.2.4)
  - [`cli@0.3.4`](https://github.com/remix-run/remix/releases/tag/cli@0.3.4)
  - [`compression-middleware@0.1.12`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.12)
  - [`cop-middleware@0.1.7`](https://github.com/remix-run/remix/releases/tag/cop-middleware@0.1.7)
  - [`cors-middleware@0.1.7`](https://github.com/remix-run/remix/releases/tag/cors-middleware@0.1.7)
  - [`csrf-middleware@0.1.7`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@0.1.7)
  - [`fetch-proxy@0.8.4`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@0.8.4)
  - [`fetch-router@0.20.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.20.1)
  - [`file-storage@0.13.7`](https://github.com/remix-run/remix/releases/tag/file-storage@0.13.7)
  - [`file-storage-s3@0.1.4`](https://github.com/remix-run/remix/releases/tag/file-storage-s3@0.1.4)
  - [`form-data-middleware@0.3.4`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.3.4)
  - [`form-data-parser@0.17.4`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.4)
  - [`fs@0.4.6`](https://github.com/remix-run/remix/releases/tag/fs@0.4.6)
  - [`lazy-file@5.0.6`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.6)
  - [`logger-middleware@0.3.4`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.3.4)
  - [`method-override-middleware@0.1.12`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.12)
  - [`mime@0.4.2`](https://github.com/remix-run/remix/releases/tag/mime@0.4.2)
  - [`node-fetch-server@0.14.0`](https://github.com/remix-run/remix/releases/tag/node-fetch-server@0.14.0)
  - [`render-middleware@0.1.4`](https://github.com/remix-run/remix/releases/tag/render-middleware@0.1.4)
  - [`response@0.3.7`](https://github.com/remix-run/remix/releases/tag/response@0.3.7)
  - [`route-pattern@0.23.0`](https://github.com/remix-run/remix/releases/tag/route-pattern@0.23.0)
  - [`session-middleware@0.3.4`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.3.4)
  - [`static-middleware@0.4.13`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.13)
  - [`ui@0.4.0`](https://github.com/remix-run/remix/releases/tag/ui@0.4.0)

## v3.0.0-beta.4

### Pre-release Changes

- BREAKING CHANGE: Middleware consumed through `remix/router` and `remix/fetch-router` must now explicitly continue the request chain by calling `next()` or return a `Response`. Middleware that returned `undefined` without calling `next()` now throws at runtime instead of implicitly continuing.

  Update context-loading middleware to return the downstream response:

  ```ts
  function loadUser(): Middleware {
    return (context, next) => {
      context.set(CurrentUser, user)
      return next()
    }
  }
  ```

- Improve Node compatibility for the `remix/assert` entrypoint.

  The default export is now callable as an alias for `assert.ok`, failure errors expose Node-style metadata, expected-error/message handling more closely follows `node:assert/strict`, strict/deep equality now handles `Object.is` and built-in object comparisons more consistently with Node, and `assert.partialDeepEqual` is available for strict partial deep comparisons.

- Add `router.mount()` and the `RouteBuilder`/`RouteInstaller` types to `remix/router` and `remix/fetch-router` so larger apps can be built from smaller route groups without making feature modules hard-code their final URL. A feature module can now export a local route installer that registers routes like `/`, `/users/:id`, or a route map, and the parent can mount it at `/admin`, `/orgs/:orgId`, or another route pattern prefix while one router still owns request dispatch, matching, middleware, and default handling. Params from the mount pattern are available to mounted handlers, and duplicate param names follow `route-pattern` behavior where the right-most param wins.

  `RouterContext<typeof router>` extracts the request context provided by a router or route builder, so apps can keep root middleware inline and use that router-derived context for `RouterTypes.context`. `createAction()`, direct action objects, and `createController()` now infer middleware-provided values from plain inline middleware arrays, which removes the usual need for intermediate `MiddlewareContext<...>` aliases and explicit generics in stored actions and controllers.

  `createMiddleware()` creates reusable middleware chains that preserve their tuple type without `as const` in the specific cases where a chain crosses an inference boundary: deriving `MiddlewareContext<typeof rootMiddleware>` without a router value, exporting a reusable chain, or returning a chain from a factory. Prefer inline arrays for ordinary `middleware` options on routers, controllers, actions, and route helpers. `Middleware` is now a callable type alias with type-only context metadata, which preserves inline middleware context transforms more reliably than an interface call signature.

  The re-exported router types also keep `createRouter()` and `router.map()` to single call signatures while preserving route params, middleware context inference, and stored action/controller compatibility checks, making the public type surface smaller while everyday route setup gets more expressive.

  BREAKING CHANGE: `MapTarget` and `MapHandler` are no longer re-exported from `remix/router` or `remix/fetch-router`. Use the public `Router`, `RouteBuilder`, `RouteInstaller`, `Action`, and `Controller` types instead.

- Expose `remix/test` timeout and abort signal support through the Remix package.

  Tests and lifecycle hooks can pass `{ timeout, signal }`, and `t.signal` aborts when a test times out. String `skip`/`todo` reasons now flow through `remix/test` results and reporter output.

- Keep generated README mirrors in the published `remix` package so `node_modules/remix/src/<subpath>/README.md` documentation remains available while the duplicated source files stay untracked in git.

- Bumped `@remix-run/*` dependencies:
  - [`assert@0.3.0`](https://github.com/remix-run/remix/releases/tag/assert@0.3.0)
  - [`assets@0.4.3`](https://github.com/remix-run/remix/releases/tag/assets@0.4.3)
  - [`async-context-middleware@0.3.3`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.3.3)
  - [`auth@0.2.5`](https://github.com/remix-run/remix/releases/tag/auth@0.2.5)
  - [`auth-middleware@0.2.3`](https://github.com/remix-run/remix/releases/tag/auth-middleware@0.2.3)
  - [`cli@0.3.3`](https://github.com/remix-run/remix/releases/tag/cli@0.3.3)
  - [`compression-middleware@0.1.11`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.11)
  - [`cop-middleware@0.1.6`](https://github.com/remix-run/remix/releases/tag/cop-middleware@0.1.6)
  - [`cors-middleware@0.1.6`](https://github.com/remix-run/remix/releases/tag/cors-middleware@0.1.6)
  - [`csrf-middleware@0.1.6`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@0.1.6)
  - [`fetch-router@0.20.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.20.0)
  - [`form-data-middleware@0.3.3`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.3.3)
  - [`logger-middleware@0.3.3`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.3.3)
  - [`method-override-middleware@0.1.11`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.11)
  - [`render-middleware@0.1.3`](https://github.com/remix-run/remix/releases/tag/render-middleware@0.1.3)
  - [`route-pattern@0.22.1`](https://github.com/remix-run/remix/releases/tag/route-pattern@0.22.1)
  - [`session-middleware@0.3.3`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.3.3)
  - [`static-middleware@0.4.12`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.12)
  - [`test@0.5.0`](https://github.com/remix-run/remix/releases/tag/test@0.5.0)

## v3.0.0-beta.3

### Pre-release Changes

- Added `package.json` `exports`:
  - `remix/headers/accept` to re-export APIs from `@remix-run/headers/accept`
  - `remix/headers/accept-encoding` to re-export APIs from `@remix-run/headers/accept-encoding`
  - `remix/headers/accept-language` to re-export APIs from `@remix-run/headers/accept-language`
  - `remix/headers/cache-control` to re-export APIs from `@remix-run/headers/cache-control`
  - `remix/headers/content-disposition` to re-export APIs from `@remix-run/headers/content-disposition`
  - `remix/headers/content-range` to re-export APIs from `@remix-run/headers/content-range`
  - `remix/headers/content-type` to re-export APIs from `@remix-run/headers/content-type`
  - `remix/headers/cookie` to re-export APIs from `@remix-run/headers/cookie`
  - `remix/headers/if-match` to re-export APIs from `@remix-run/headers/if-match`
  - `remix/headers/if-none-match` to re-export APIs from `@remix-run/headers/if-none-match`
  - `remix/headers/if-range` to re-export APIs from `@remix-run/headers/if-range`
  - `remix/headers/range` to re-export APIs from `@remix-run/headers/range`
  - `remix/headers/raw-headers` to re-export APIs from `@remix-run/headers/raw-headers`
  - `remix/headers/set-cookie` to re-export APIs from `@remix-run/headers/set-cookie`
  - `remix/headers/vary` to re-export APIs from `@remix-run/headers/vary`

- Updated `remix/ui/anchor` `anchor(floating, anchorTarget, options)` to accept either an `HTMLElement` or coordinate target via the new `AnchorPoint`/`AnchorTarget` types.

- Added `remix/ui/menu` `menu.contextTrigger()` so menus can open from right-click pointer locations while keeping existing keyboard navigation, submenus, and selection behavior.
  Updated `remix/ui/anchor` `anchor(floating, anchorTarget, options)` to accept either an `HTMLElement` or coordinate target via the new `AnchorPoint`/`AnchorTarget` types, and added `remix/ui/menu` `menu.contextTrigger()` so menus can open from right-click pointer locations while keeping existing menu behavior.

- Update the optional `playwright` peer dependency range to match the workspace Playwright catalog version.

- Bumped `@remix-run/*` dependencies:
  - [`assets@0.4.2`](https://github.com/remix-run/remix/releases/tag/assets@0.4.2)
  - [`async-context-middleware@0.3.2`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.3.2)
  - [`auth@0.2.4`](https://github.com/remix-run/remix/releases/tag/auth@0.2.4)
  - [`auth-middleware@0.2.2`](https://github.com/remix-run/remix/releases/tag/auth-middleware@0.2.2)
  - [`cli@0.3.2`](https://github.com/remix-run/remix/releases/tag/cli@0.3.2)
  - [`compression-middleware@0.1.10`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.10)
  - [`cookie@0.5.4`](https://github.com/remix-run/remix/releases/tag/cookie@0.5.4)
  - [`cop-middleware@0.1.5`](https://github.com/remix-run/remix/releases/tag/cop-middleware@0.1.5)
  - [`cors-middleware@0.1.5`](https://github.com/remix-run/remix/releases/tag/cors-middleware@0.1.5)
  - [`csrf-middleware@0.1.5`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@0.1.5)
  - [`data-table-sqlite@0.5.1`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.5.1)
  - [`fetch-proxy@0.8.3`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@0.8.3)
  - [`fetch-router@0.19.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.2)
  - [`file-storage@0.13.6`](https://github.com/remix-run/remix/releases/tag/file-storage@0.13.6)
  - [`file-storage-s3@0.1.3`](https://github.com/remix-run/remix/releases/tag/file-storage-s3@0.1.3)
  - [`form-data-middleware@0.3.2`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.3.2)
  - [`form-data-parser@0.17.3`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.3)
  - [`fs@0.4.5`](https://github.com/remix-run/remix/releases/tag/fs@0.4.5)
  - [`headers@0.21.1`](https://github.com/remix-run/remix/releases/tag/headers@0.21.1)
  - [`lazy-file@5.0.5`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.5)
  - [`logger-middleware@0.3.2`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.3.2)
  - [`method-override-middleware@0.1.10`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.10)
  - [`multipart-parser@0.16.3`](https://github.com/remix-run/remix/releases/tag/multipart-parser@0.16.3)
  - [`render-middleware@0.1.2`](https://github.com/remix-run/remix/releases/tag/render-middleware@0.1.2)
  - [`response@0.3.6`](https://github.com/remix-run/remix/releases/tag/response@0.3.6)
  - [`route-pattern@0.22.0`](https://github.com/remix-run/remix/releases/tag/route-pattern@0.22.0)
  - [`session-middleware@0.3.2`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.3.2)
  - [`session-storage-memcache@0.1.2`](https://github.com/remix-run/remix/releases/tag/session-storage-memcache@0.1.2)
  - [`static-middleware@0.4.11`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.11)
  - [`test@0.4.2`](https://github.com/remix-run/remix/releases/tag/test@0.4.2)
  - [`ui@0.3.0`](https://github.com/remix-run/remix/releases/tag/ui@0.3.0)

## v3.0.0-beta.2

### Pre-release Changes

- Removed `remix/node-serve` and `@remix-run/node-serve` from this beta so installing Remix no longer pulls in the native transport dependency that currently blocks some package managers and runtimes. We expect to restore node-serve in a future beta after its native dependency is published through npm-compatible packages (see #11439).

- Expose `SuperHeaders#apply(init)` through `remix/headers` so apps can apply `SuperHeadersInit` values to an existing instance with header-aware behavior (see #11398).

- Carry explicit public type annotations from underlying packages through re-exported Remix package APIs so generated declarations stay aligned with the owning package APIs (see #11433).

- Expose the updated `remix/file-storage` types, including the new `FileLike` alias and filesystem storage `LazyFile` return types (see #11430).

- Fix `Cookie` and `SuperHeaders.cookie` from `remix/headers` so duplicate cookie names from path- or domain-specific cookies are preserved in order. `Cookie#get(name)` now returns the first matching value, `Cookie#getAll(name)` can be used to read every matching value, and `Cookie#append(name, value)` can be used to add another cookie with the same name (see #11423).

- Bumped `@remix-run/*` dependencies:
  - [`assert@0.2.1`](https://github.com/remix-run/remix/releases/tag/assert@0.2.1)
  - [`assets@0.4.1`](https://github.com/remix-run/remix/releases/tag/assets@0.4.1)
  - [`async-context-middleware@0.3.1`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.3.1)
  - [`auth@0.2.3`](https://github.com/remix-run/remix/releases/tag/auth@0.2.3)
  - [`auth-middleware@0.2.1`](https://github.com/remix-run/remix/releases/tag/auth-middleware@0.2.1)
  - [`cli@0.3.1`](https://github.com/remix-run/remix/releases/tag/cli@0.3.1)
  - [`compression-middleware@0.1.9`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.9)
  - [`cookie@0.5.3`](https://github.com/remix-run/remix/releases/tag/cookie@0.5.3)
  - [`cop-middleware@0.1.4`](https://github.com/remix-run/remix/releases/tag/cop-middleware@0.1.4)
  - [`cors-middleware@0.1.4`](https://github.com/remix-run/remix/releases/tag/cors-middleware@0.1.4)
  - [`csrf-middleware@0.1.4`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@0.1.4)
  - [`fetch-proxy@0.8.2`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@0.8.2)
  - [`fetch-router@0.19.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.1)
  - [`file-storage@0.13.5`](https://github.com/remix-run/remix/releases/tag/file-storage@0.13.5)
  - [`file-storage-s3@0.1.2`](https://github.com/remix-run/remix/releases/tag/file-storage-s3@0.1.2)
  - [`form-data-middleware@0.3.1`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.3.1)
  - [`form-data-parser@0.17.2`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.2)
  - [`fs@0.4.4`](https://github.com/remix-run/remix/releases/tag/fs@0.4.4)
  - [`headers@0.21.0`](https://github.com/remix-run/remix/releases/tag/headers@0.21.0)
  - [`html-template@0.3.1`](https://github.com/remix-run/remix/releases/tag/html-template@0.3.1)
  - [`lazy-file@5.0.4`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.4)
  - [`logger-middleware@0.3.1`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.3.1)
  - [`method-override-middleware@0.1.9`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.9)
  - [`multipart-parser@0.16.2`](https://github.com/remix-run/remix/releases/tag/multipart-parser@0.16.2)
  - [`node-fetch-server@0.13.3`](https://github.com/remix-run/remix/releases/tag/node-fetch-server@0.13.3)
  - [`node-tsx@0.1.1`](https://github.com/remix-run/remix/releases/tag/node-tsx@0.1.1)
  - [`render-middleware@0.1.1`](https://github.com/remix-run/remix/releases/tag/render-middleware@0.1.1)
  - [`response@0.3.5`](https://github.com/remix-run/remix/releases/tag/response@0.3.5)
  - [`route-pattern@0.21.1`](https://github.com/remix-run/remix/releases/tag/route-pattern@0.21.1)
  - [`session@0.4.2`](https://github.com/remix-run/remix/releases/tag/session@0.4.2)
  - [`session-middleware@0.3.1`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.3.1)
  - [`session-storage-memcache@0.1.1`](https://github.com/remix-run/remix/releases/tag/session-storage-memcache@0.1.1)
  - [`session-storage-redis@0.1.1`](https://github.com/remix-run/remix/releases/tag/session-storage-redis@0.1.1)
  - [`static-middleware@0.4.10`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.10)
  - [`terminal@0.1.1`](https://github.com/remix-run/remix/releases/tag/terminal@0.1.1)
  - [`test@0.4.1`](https://github.com/remix-run/remix/releases/tag/test@0.4.1)
  - [`ui@0.2.0`](https://github.com/remix-run/remix/releases/tag/ui@0.2.0)

## v3.0.0-beta.1

### Pre-release Changes

- BREAKING CHANGE: Removed the `ContextWithAuth` and `ContextWithRequiredAuth` helper types from `remix/auth-middleware`. Derive auth-aware request context from the actual auth middleware tuple with `MiddlewareContext`, or use the core `ContextWithEntry` helper from `remix/fetch-router` when manually composing context types without a middleware tuple.

  ```ts
  import { requireAuth } from 'remix/auth-middleware'
  import type { MiddlewareContext } from 'remix/fetch-router'

  let protectedMiddleware = [requireAuth<AuthIdentity>()] as const
  type AppAuthContext = MiddlewareContext<typeof protectedMiddleware, AppContext>
  ```

- BREAKING CHANGE: Remix app scaffolding, `remix doctor`, and `remix routes` now use `app/actions` with controller files only. The old `app/controllers` directory name has been replaced by `app/actions`, and root route actions should no longer live in standalone files.

  Move route controllers from `app/controllers` to `app/actions`, consolidate root route actions into `app/actions/controller.tsx`, and map nested route maps explicitly in `app/router.ts` with one `router.map(...)` call per route map. Controller middleware applies only to direct actions owned by that controller.

- BREAKING CHANGE: Removed the `ContextWithRenderer` helper type from `remix/render-middleware`. Derive renderer-aware request context from the `renderWith()` middleware tuple with `MiddlewareContext`, or use the core `ContextWithEntry` helper from `remix/fetch-router` when manually composing context types without a middleware tuple.

  ```ts
  import { renderWith } from 'remix/render-middleware'
  import type { MiddlewareContext } from 'remix/fetch-router'

  let render = renderWith(() => (value: string) => new Response(value))
  type AppContext = MiddlewareContext<[typeof render]>
  ```

- BREAKING CHANGE: `remix test` and `remix/test` now use Remix's internal `node-tsx` loader instead of the `tsx` package.

  Test modules are still transformed before execution, including JSX and TypeScript syntax that requires JavaScript output, but the loader is now maintained inside Remix through `remix/node-tsx`.

- BREAKING CHANGE: `remix/async-context-middleware` no longer exposes `AsyncContextTypes`. `getContext()` now derives its type from `remix/fetch-router`'s `RouterTypes.context`, with route params broadened to `AnyParams`, so apps only need the router context augmentation.

- BREAKING CHANGE: Updated the re-exported `remix/fetch-router` helper types around full request-context types and stored route handlers. `Action`, `Controller`, and `RequestHandler` now take the full request context type, `MiddlewareContext` accepts middleware values plus an optional base context, and `createAction()`/`createController()` are the preferred helpers for stored handlers.

  For most apps, configure `RouterTypes.context` once and let `createController()` infer route action context from the route map and controller middleware:

  ```ts
  declare module 'remix/fetch-router' {
    interface RouterTypes {
      context: AppContext
    }
  }

  let accountMiddleware = [requireAuth<AuthIdentity>()] as const

  let controller = createController(routes, {
    middleware: accountMiddleware,
    actions: {
      account(context) {
        return Response.json(context.auth.identity)
      },
    },
  })
  ```

  Low-level context transform helpers such as `BuildAction`, `MiddlewareContextTransform`, `ContextTransform`, `ApplyContextTransform`, `ApplyMiddleware`, and `ApplyMiddlewareTuple` are no longer exported. Use `ContextWithParams`, `ContextWithEntry`, `ContextWithEntries`, `MiddlewareContext`, and `RouteEntry` when manually composing request context or custom matcher payloads.

- BREAKING CHANGE: In `remix/route-pattern`, remove the `compareFn` parameter from `match` and `matchAll`.

  Matches always sort by specificity (most specific first). If you need a different order, sort the result of `matchAll` yourself.

  ```ts
  import * as Specificity from 'remix/route-pattern/specificity'

  // before
  matcher.matchAll(url, Specificity.ascending)

  // after
  matcher.matchAll(url).sort(Specificity.ascending)
  ```

- BREAKING CHANGE: New modular `remix/route-pattern` APIs and subpath exports

  Previously, `remix/route-pattern` bundled URL generation, matching, and specificity helpers into one entrypoint. A typical Remix app does not do any client-side matching, but all the matching logic would ship to the browser anyway, causing JS bloat.

  Now, route pattern features are organized into separate subpath exports, so even without a bundler, only the code you need ends up in the browser:
  - `remix/route-pattern/href` generates hrefs for patterns with type-safe params.
  - `remix/route-pattern/match` matches against one pattern with type inference for params, or against many patterns with deterministic ranking and attached data.
  - `remix/route-pattern/join` combines two patterns into one, including protocol, hostname, port, pathname, and search constraints.
  - `remix/route-pattern/specificity` continues to provide utilities for ranking matches.

  The base `remix/route-pattern` export now focuses on parsing and serializing route patterns.

- Expose `@remix-run/node-tsx` through `remix/node-tsx` and `remix/node-tsx/load-module`.

  Use `node --import remix/node-tsx` to run `.ts`, `.tsx`, and `.jsx` files directly in Node.js with TypeScript and JSX syntax support. The loader transforms TypeScript syntax that requires JavaScript output, including enums, runtime namespaces, and parameter properties, while preserving Node.js module resolution.

- Updated the `remix` package with domain-oriented exports, no longer only mapping 1:1 to underlying `@remix-run/*` packages. Existing 1:1 package exports remain available during the beta migration and will be removed before a Remix 3.0.0 stable release.

  Preferred package mappings:
  - `remix/async-context-middleware` → `remix/middleware/async-context`
  - `remix/auth-middleware` → `remix/middleware/auth`
  - `remix/compression-middleware` → `remix/middleware/compression`
  - `remix/cop-middleware` → `remix/middleware/cop`
  - `remix/cors-middleware` → `remix/middleware/cors`
  - `remix/csrf-middleware` → `remix/middleware/csrf`
  - `remix/data-table-mysql` → `remix/data-table/mysql`
  - `remix/data-table-postgres` → `remix/data-table/postgres`
  - `remix/data-table-sqlite` → `remix/data-table/sqlite`
  - `remix/fetch-router` → `remix/router`
  - `remix/fetch-router/routes` → `remix/routes`
  - `remix/file-storage-s3` → `remix/file-storage/s3`
  - `remix/form-data-middleware` → `remix/middleware/form-data`
  - `remix/logger-middleware` → `remix/middleware/logger`
  - `remix/method-override-middleware` → `remix/middleware/method-override`
  - `remix/render-middleware` → `remix/middleware/render`
  - `remix/session-middleware` → `remix/middleware/session`
  - `remix/session-storage-memcache` → `remix/session-storage/memcache`
  - `remix/session-storage-redis` → `remix/session-storage/redis`
  - `remix/session/cookie-storage` → `remix/session-storage/cookie`
  - `remix/session/fs-storage` → `remix/session-storage/fs`
  - `remix/session/memory-storage` → `remix/session-storage/memory`
  - `remix/static-middleware` → `remix/middleware/static`

- Added support for middleware-installed direct request context properties through `remix/fetch-router`, including the new `ContextEntry` type for object-shaped context entries. Built-in middleware now uses this for `context.auth`, `context.formData`, `context.logger`, `context.render`, and `context.session`; keyed access with `context.get(...)` remains supported.

- Expose the `node-serve` `setup(app)` option through `remix/node-serve` so apps can register native uWebSockets.js WebSocket routes and connection filters before the Fetch fallback route starts listening.

  ```ts
  import { serve } from 'remix/node-serve'

  serve(handler, {
    setup(app) {
      app.ws('/ws/chat', {
        message(ws, message, isBinary) {
          ws.publish('chat', message, isBinary)
        },
      })
    },
  })
  ```

- Include source-adjacent README files for generated `remix/*` exports in the published package so package managers and tooling can discover the relevant module documentation from `node_modules/remix`.

- Fix `remix/node-fetch-server` so streaming responses write the first chunk immediately instead of waiting for another chunk.

- Fix matching so dynamic pathname segments and wildcard continuations only match when they cover the full pathname range being tested.

  ```ts
  import { createMultiMatcher } from 'remix/route-pattern'

  let matcher = createMultiMatcher<string>()
  matcher.add('/files/:name.md', 'markdown')
  matcher.add('/files/:name.md.backup', 'backup')

  // before: matched both patterns because `/files/:name.md` matched a prefix of the segment
  matcher.matchAll('https://example.com/files/readme.md.backup').map((match) => match.data)
  // ['backup', 'markdown']

  // after: only matches when the pattern covers the whole segment
  matcher.matchAll('https://example.com/files/readme.md.backup').map((match) => match.data)
  // ['backup']
  ```

- Bumped `@remix-run/*` dependencies:
  - [`assets@0.4.0`](https://github.com/remix-run/remix/releases/tag/assets@0.4.0)
  - [`async-context-middleware@0.3.0`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.3.0)
  - [`auth@0.2.2`](https://github.com/remix-run/remix/releases/tag/auth@0.2.2)
  - [`auth-middleware@0.2.0`](https://github.com/remix-run/remix/releases/tag/auth-middleware@0.2.0)
  - [`cli@0.3.0`](https://github.com/remix-run/remix/releases/tag/cli@0.3.0)
  - [`compression-middleware@0.1.8`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.8)
  - [`cookie@0.5.2`](https://github.com/remix-run/remix/releases/tag/cookie@0.5.2)
  - [`cop-middleware@0.1.3`](https://github.com/remix-run/remix/releases/tag/cop-middleware@0.1.3)
  - [`cors-middleware@0.1.3`](https://github.com/remix-run/remix/releases/tag/cors-middleware@0.1.3)
  - [`csrf-middleware@0.1.3`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@0.1.3)
  - [`data-table@0.3.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.3.0)
  - [`data-table-mysql@0.4.0`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.4.0)
  - [`data-table-postgres@0.4.0`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.4.0)
  - [`data-table-sqlite@0.5.0`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.5.0)
  - [`fetch-proxy@0.8.1`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@0.8.1)
  - [`fetch-router@0.19.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.0)
  - [`form-data-middleware@0.3.0`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.3.0)
  - [`form-data-parser@0.17.1`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.1)
  - [`headers@0.20.0`](https://github.com/remix-run/remix/releases/tag/headers@0.20.0)
  - [`logger-middleware@0.3.0`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.3.0)
  - [`method-override-middleware@0.1.8`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.8)
  - [`multipart-parser@0.16.1`](https://github.com/remix-run/remix/releases/tag/multipart-parser@0.16.1)
  - [`node-fetch-server@0.13.2`](https://github.com/remix-run/remix/releases/tag/node-fetch-server@0.13.2)
  - [`node-serve@0.2.0`](https://github.com/remix-run/remix/releases/tag/node-serve@0.2.0)
  - [`node-tsx@0.1.0`](https://github.com/remix-run/remix/releases/tag/node-tsx@0.1.0)
  - [`render-middleware@0.1.0`](https://github.com/remix-run/remix/releases/tag/render-middleware@0.1.0)
  - [`response@0.3.4`](https://github.com/remix-run/remix/releases/tag/response@0.3.4)
  - [`route-pattern@0.21.0`](https://github.com/remix-run/remix/releases/tag/route-pattern@0.21.0)
  - [`session-middleware@0.3.0`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.3.0)
  - [`static-middleware@0.4.9`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.9)
  - [`test@0.4.0`](https://github.com/remix-run/remix/releases/tag/test@0.4.0)
  - [`ui@0.1.2`](https://github.com/remix-run/remix/releases/tag/ui@0.1.2)

## v3.0.0-beta.0

### Pre-release Changes

- BREAKING CHANGE: Removed the deprecated `remix/component`, `remix/component/jsx-runtime`, `remix/component/jsx-dev-runtime`, and `remix/component/server` package exports. Import the consolidated UI runtime from `remix/ui`, `remix/ui/jsx-runtime`, `remix/ui/jsx-dev-runtime`, and `remix/ui/server` instead.

  Removed `package.json` `bin` commands:
  - `remix-test`

  Added `package.json` `exports`:
  - `remix/node-fetch-server/test` to re-export APIs from `@remix-run/node-fetch-server/test`
  - `remix/node-serve` to re-export APIs from `@remix-run/node-serve`
  - `remix/terminal` to re-export APIs from `@remix-run/terminal`
  - `remix/test/cli` to re-export APIs from `@remix-run/test/cli`

  Added `package.json` `exports` for the consolidated UI runtime:
  - `remix/ui` to re-export APIs from `@remix-run/ui`
  - `remix/ui/jsx-runtime` to re-export APIs from `@remix-run/ui/jsx-runtime`
  - `remix/ui/jsx-dev-runtime` to re-export APIs from `@remix-run/ui/jsx-dev-runtime`
  - `remix/ui/server` to re-export APIs from `@remix-run/ui/server`
  - `remix/ui/animation` to re-export APIs from `@remix-run/ui/animation`
  - `remix/ui/accordion` to re-export APIs from `@remix-run/ui/accordion`
  - `remix/ui/anchor` to re-export APIs from `@remix-run/ui/anchor`
  - `remix/ui/breadcrumbs` to re-export APIs from `@remix-run/ui/breadcrumbs`
  - `remix/ui/button` to re-export APIs from `@remix-run/ui/button`
  - `remix/ui/combobox` to re-export APIs from `@remix-run/ui/combobox`
  - `remix/ui/glyph` to re-export APIs from `@remix-run/ui/glyph`
  - `remix/ui/listbox` to re-export APIs from `@remix-run/ui/listbox`
  - `remix/ui/menu` to re-export APIs from `@remix-run/ui/menu`
  - `remix/ui/popover` to re-export APIs from `@remix-run/ui/popover`
  - `remix/ui/scroll-lock` to re-export APIs from `@remix-run/ui/scroll-lock`
  - `remix/ui/select` to re-export APIs from `@remix-run/ui/select`
  - `remix/ui/separator` to re-export APIs from `@remix-run/ui/separator`
  - `remix/ui/theme` to re-export APIs from `@remix-run/ui/theme`
  - `remix/ui/test` to re-export APIs from `@remix-run/ui/test`

- Added optional peer dependency metadata for feature-specific packages exposed through `remix` exports, including database drivers and Playwright.

- Bumped `@remix-run/*` dependencies:
  - [`assert@0.2.0`](https://github.com/remix-run/remix/releases/tag/assert@0.2.0)
  - [`assets@0.3.0`](https://github.com/remix-run/remix/releases/tag/assets@0.3.0)
  - [`async-context-middleware@0.2.2`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.2.2)
  - [`auth@0.2.1`](https://github.com/remix-run/remix/releases/tag/auth@0.2.1)
  - [`auth-middleware@0.1.2`](https://github.com/remix-run/remix/releases/tag/auth-middleware@0.1.2)
  - [`cli@0.2.0`](https://github.com/remix-run/remix/releases/tag/cli@0.2.0)
  - [`compression-middleware@0.1.7`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.7)
  - [`cop-middleware@0.1.2`](https://github.com/remix-run/remix/releases/tag/cop-middleware@0.1.2)
  - [`cors-middleware@0.1.2`](https://github.com/remix-run/remix/releases/tag/cors-middleware@0.1.2)
  - [`csrf-middleware@0.1.2`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@0.1.2)
  - [`data-table@0.2.1`](https://github.com/remix-run/remix/releases/tag/data-table@0.2.1)
  - [`data-table-mysql@0.3.1`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.3.1)
  - [`data-table-postgres@0.3.1`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.3.1)
  - [`data-table-sqlite@0.4.1`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.4.1)
  - [`fetch-router@0.18.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.2)
  - [`form-data-middleware@0.2.3`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.2.3)
  - [`logger-middleware@0.2.1`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.2.1)
  - [`method-override-middleware@0.1.7`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.7)
  - [`node-fetch-server@0.13.1`](https://github.com/remix-run/remix/releases/tag/node-fetch-server@0.13.1)
  - [`node-serve@0.1.0`](https://github.com/remix-run/remix/releases/tag/node-serve@0.1.0)
  - [`session-middleware@0.2.2`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.2.2)
  - [`static-middleware@0.4.8`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.8)
  - [`test@0.3.0`](https://github.com/remix-run/remix/releases/tag/test@0.3.0)
  - [`ui@0.1.1`](https://github.com/remix-run/remix/releases/tag/ui@0.1.1)

## v3.0.0-alpha.6

### Pre-release Changes

- BREAKING CHANGE: `MultipartPart.headers` from `remix/multipart-parser` and `remix/multipart-parser/node` is now a plain decoded object keyed by lower-case header name instead of a native `Headers` instance. Access part headers with bracket notation like `part.headers['content-type']` instead of `part.headers.get('Content-Type')`.

- BREAKING CHANGE: Removed the deprecated `remix/component`, `remix/component/jsx-runtime`, `remix/component/jsx-dev-runtime`, and `remix/component/server` package exports. Import the consolidated UI runtime from `remix/ui`, `remix/ui/jsx-runtime`, `remix/ui/jsx-dev-runtime`, and `remix/ui/server` instead.

  Removed `package.json` `bin` commands:
  - `remix-test`

  Added `package.json` `exports`:
  - `remix/node-fetch-server/test` to re-export APIs from `@remix-run/node-fetch-server/test`
  - `remix/terminal` to re-export APIs from `@remix-run/terminal`
  - `remix/test/cli` to re-export APIs from `@remix-run/test/cli`

  Added `package.json` `exports` for the consolidated UI runtime:
  - `remix/ui` to re-export APIs from `@remix-run/ui`
  - `remix/ui/jsx-runtime` to re-export APIs from `@remix-run/ui/jsx-runtime`
  - `remix/ui/jsx-dev-runtime` to re-export APIs from `@remix-run/ui/jsx-dev-runtime`
  - `remix/ui/server` to re-export APIs from `@remix-run/ui/server`
  - `remix/ui/animation` to re-export APIs from `@remix-run/ui/animation`
  - `remix/ui/accordion` to re-export APIs from `@remix-run/ui/accordion`
  - `remix/ui/anchor` to re-export APIs from `@remix-run/ui/anchor`
  - `remix/ui/breadcrumbs` to re-export APIs from `@remix-run/ui/breadcrumbs`
  - `remix/ui/button` to re-export APIs from `@remix-run/ui/button`
  - `remix/ui/combobox` to re-export APIs from `@remix-run/ui/combobox`
  - `remix/ui/glyph` to re-export APIs from `@remix-run/ui/glyph`
  - `remix/ui/listbox` to re-export APIs from `@remix-run/ui/listbox`
  - `remix/ui/menu` to re-export APIs from `@remix-run/ui/menu`
  - `remix/ui/popover` to re-export APIs from `@remix-run/ui/popover`
  - `remix/ui/scroll-lock` to re-export APIs from `@remix-run/ui/scroll-lock`
  - `remix/ui/select` to re-export APIs from `@remix-run/ui/select`
  - `remix/ui/separator` to re-export APIs from `@remix-run/ui/separator`
  - `remix/ui/theme` to re-export APIs from `@remix-run/ui/theme`
  - `remix/ui/test` to re-export APIs from `@remix-run/ui/test`

- Added `package.json` exports and binaries for the Remix CLI:
  - `remix/cli` to expose the Remix CLI programmatic API
  - `remix` as a `package.json` `bin` command that delegates to `@remix-run/cli`

  The Remix CLI now reads the current Remix version from the `remix` package and declares Node.js 24.3.0 or later in package metadata.

- Bumped `@remix-run/*` dependencies:
  - [`assets@0.2.0`](https://github.com/remix-run/remix/releases/tag/assets@0.2.0)
  - [`auth@0.2.0`](https://github.com/remix-run/remix/releases/tag/auth@0.2.0)
  - [`cli@0.1.0`](https://github.com/remix-run/remix/releases/tag/cli@0.1.0)
  - [`compression-middleware@0.1.6`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.6)
  - [`data-schema@0.3.0`](https://github.com/remix-run/remix/releases/tag/data-schema@0.3.0)
  - [`data-table-sqlite@0.4.0`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.4.0)
  - [`fetch-proxy@0.8.0`](https://github.com/remix-run/remix/releases/tag/fetch-proxy@0.8.0)
  - [`file-storage@0.13.4`](https://github.com/remix-run/remix/releases/tag/file-storage@0.13.4)
  - [`file-storage-s3@0.1.1`](https://github.com/remix-run/remix/releases/tag/file-storage-s3@0.1.1)
  - [`form-data-middleware@0.2.2`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.2.2)
  - [`form-data-parser@0.17.0`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.0)
  - [`fs@0.4.3`](https://github.com/remix-run/remix/releases/tag/fs@0.4.3)
  - [`lazy-file@5.0.3`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.3)
  - [`logger-middleware@0.2.0`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.2.0)
  - [`mime@0.4.1`](https://github.com/remix-run/remix/releases/tag/mime@0.4.1)
  - [`multipart-parser@0.16.0`](https://github.com/remix-run/remix/releases/tag/multipart-parser@0.16.0)
  - [`response@0.3.3`](https://github.com/remix-run/remix/releases/tag/response@0.3.3)
  - [`static-middleware@0.4.7`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.7)
  - [`tar-parser@0.7.1`](https://github.com/remix-run/remix/releases/tag/tar-parser@0.7.1)
  - [`terminal@0.1.0`](https://github.com/remix-run/remix/releases/tag/terminal@0.1.0)
  - [`test@0.2.0`](https://github.com/remix-run/remix/releases/tag/test@0.2.0)
  - [`ui@0.1.0`](https://github.com/remix-run/remix/releases/tag/ui@0.1.0)

## v3.0.0-alpha.5

### Pre-release Changes

- Added `package.json` `exports`:
  - `remix/assert` to re-export APIs from `@remix-run/assert`
  - `remix/test` to re-export APIs from `@remix-run/test`

  Added `package.json` `bin` commands:
  - `remix-test` delegating to `@remix-run/test`

- Bumped `@remix-run/*` dependencies:
  - [`assert@0.1.0`](https://github.com/remix-run/remix/releases/tag/assert@0.1.0)
  - [`assets@0.1.0`](https://github.com/remix-run/remix/releases/tag/assets@0.1.0)
  - [`async-context-middleware@0.2.1`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.2.1)
  - [`auth@0.1.1`](https://github.com/remix-run/remix/releases/tag/auth@0.1.1)
  - [`auth-middleware@0.1.1`](https://github.com/remix-run/remix/releases/tag/auth-middleware@0.1.1)
  - [`component@0.7.0`](https://github.com/remix-run/remix/releases/tag/component@0.7.0)
  - [`compression-middleware@0.1.5`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.5)
  - [`cop-middleware@0.1.1`](https://github.com/remix-run/remix/releases/tag/cop-middleware@0.1.1)
  - [`cors-middleware@0.1.1`](https://github.com/remix-run/remix/releases/tag/cors-middleware@0.1.1)
  - [`csrf-middleware@0.1.1`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@0.1.1)
  - [`data-table-mysql@0.3.0`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.3.0)
  - [`data-table-postgres@0.3.0`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.3.0)
  - [`data-table-sqlite@0.3.0`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.3.0)
  - [`fetch-router@0.18.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.1)
  - [`form-data-middleware@0.2.1`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.2.1)
  - [`logger-middleware@0.1.5`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.1.5)
  - [`method-override-middleware@0.1.6`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.6)
  - [`route-pattern@0.20.1`](https://github.com/remix-run/remix/releases/tag/route-pattern@0.20.1)
  - [`session-middleware@0.2.1`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.2.1)
  - [`static-middleware@0.4.6`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.6)
  - [`test@0.1.0`](https://github.com/remix-run/remix/releases/tag/test@0.1.0)

## v3.0.0-alpha.4

### Pre-release Changes

- BREAKING CHANGE: Remove the `remix/data-table/sql` export. Import `SqlStatement`, `sql`, and `rawSql` from `remix/data-table` instead.

  `remix/data-table/sql-helpers` remains available for adapter-facing SQL utilities.

  `remix/data-table` now exports the `Database` class as a runtime value. You can construct a database directly with `new Database(adapter, options)` or keep using `createDatabase(adapter, options)`, which now delegates to the class constructor.

  BREAKING CHANGE: `remix/data-table` no longer exports `QueryBuilder`. Import `Query` and `query` from `remix/data-table`, then execute unbound queries with `db.exec(...)`. `db.exec(...)` now accepts only raw SQL or `Query` values, and unbound terminal methods like `first()`, `count()`, `insert()`, and `update()` return `Query` objects instead of separate command descriptor types. `db.query(table)` remains available as shorthand and now returns the same bound `Query` class.

  `remix/data-table/migrations` no longer exports a separate `Database` type alias. Import `Database` from `remix/data-table` when you need the migration `db` type directly.

  The incidental `QueryMethod` type export has also been removed; use `Database['query']` or `QueryForTable<table>` when you need that type shape.

  Added `package.json` `exports`:
  - `remix/auth-middleware` to re-export APIs from `@remix-run/auth-middleware`
  - `remix/auth` to re-export APIs from `@remix-run/auth`

- Add `remix/cors-middleware` to re-export the CORS middleware APIs from `@remix-run/cors-middleware`.

- Update `remix/ui` and `remix/ui/server` to re-export the latest `@remix-run/ui` frame-navigation APIs.

  `remix/ui` now exposes `navigate(href, { src, target, history })`, `link(href, { src, target, history })`, `run({ loadModule, resolveFrame })`, and the `handle.frames.top` and `handle.frames.get(name)` helpers, while `remix/ui/server` re-exports the SSR frame source APIs including `frameSrc`, `topFrameSrc`, and `ResolveFrameContext`.

- Add browser-origin and CSRF protection middleware APIs to `remix`.
  - `remix/cop-middleware` exposes `cop(options)` for browser-focused cross-origin protection using `Sec-Fetch-Site` with `Origin` fallback, trusted origins, and configurable bypasses.
  - `remix/csrf-middleware` exposes `csrf(options)` and `getCsrfToken(context)` for session-backed CSRF tokens plus origin validation.
  - Apps can use either middleware independently or layer `cop()`, `session()`, and `csrf()` together when they want both browser-origin filtering and token-backed protection.

- Bumped `@remix-run/*` dependencies:
  - [`async-context-middleware@0.2.0`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.2.0)
  - [`auth@0.1.0`](https://github.com/remix-run/remix/releases/tag/auth@0.1.0)
  - [`auth-middleware@0.1.0`](https://github.com/remix-run/remix/releases/tag/auth-middleware@0.1.0)
  - [`component@0.6.0`](https://github.com/remix-run/remix/releases/tag/component@0.6.0)
  - [`compression-middleware@0.1.4`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.4)
  - [`cop-middleware@0.1.0`](https://github.com/remix-run/remix/releases/tag/cop-middleware@0.1.0)
  - [`cors-middleware@0.1.0`](https://github.com/remix-run/remix/releases/tag/cors-middleware@0.1.0)
  - [`csrf-middleware@0.1.0`](https://github.com/remix-run/remix/releases/tag/csrf-middleware@0.1.0)
  - [`data-schema@0.2.0`](https://github.com/remix-run/remix/releases/tag/data-schema@0.2.0)
  - [`data-table@0.2.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.2.0)
  - [`data-table-mysql@0.2.0`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.2.0)
  - [`data-table-postgres@0.2.0`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.2.0)
  - [`data-table-sqlite@0.2.0`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.2.0)
  - [`fetch-router@0.18.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.0)
  - [`form-data-middleware@0.2.0`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.2.0)
  - [`form-data-parser@0.16.0`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.16.0)
  - [`logger-middleware@0.1.4`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.1.4)
  - [`method-override-middleware@0.1.5`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.5)
  - [`multipart-parser@0.15.0`](https://github.com/remix-run/remix/releases/tag/multipart-parser@0.15.0)
  - [`route-pattern@0.20.0`](https://github.com/remix-run/remix/releases/tag/route-pattern@0.20.0)
  - [`session-middleware@0.2.0`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.2.0)
  - [`static-middleware@0.4.5`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.5)

## v3.0.0-alpha.3

### Pre-release Changes

- Added `package.json` `exports`:
  - `remix/data-schema` to re-export APIs from `@remix-run/data-schema`
  - `remix/data-schema/checks` to re-export APIs from `@remix-run/data-schema/checks`
  - `remix/data-schema/coerce` to re-export APIs from `@remix-run/data-schema/coerce`
  - `remix/data-schema/lazy` to re-export APIs from `@remix-run/data-schema/lazy`
  - `remix/data-table` to re-export APIs from `@remix-run/data-table`
  - `remix/data-table-mysql` to re-export APIs from `@remix-run/data-table-mysql`
  - `remix/data-table-postgres` to re-export APIs from `@remix-run/data-table-postgres`
  - `remix/data-table-sqlite` to re-export APIs from `@remix-run/data-table-sqlite`
  - `remix/fetch-router/routes` to re-export APIs from `@remix-run/fetch-router/routes`
  - `remix/file-storage-s3` to re-export APIs from `@remix-run/file-storage-s3`
  - `remix/session-storage-memcache` to re-export APIs from `@remix-run/session-storage-memcache`
  - `remix/session-storage-redis` to re-export APIs from `@remix-run/session-storage-redis`

- Remove the root export from the `remix` package so you will no longer import anything from `remix` and will instead always import from a sub-path such as `remix/fetch-router` or `remix/ui`

- Bumped `@remix-run/*` dependencies:
  - [`async-context-middleware@0.1.3`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.1.3)
  - [`component@0.5.0`](https://github.com/remix-run/remix/releases/tag/component@0.5.0)
  - [`compression-middleware@0.1.3`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.3)
  - [`data-schema@0.1.0`](https://github.com/remix-run/remix/releases/tag/data-schema@0.1.0)
  - [`data-table@0.1.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.1.0)
  - [`data-table-mysql@0.1.0`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.1.0)
  - [`data-table-postgres@0.1.0`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.1.0)
  - [`data-table-sqlite@0.1.0`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.1.0)
  - [`fetch-router@0.17.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.17.0)
  - [`file-storage@0.13.3`](https://github.com/remix-run/remix/releases/tag/file-storage@0.13.3)
  - [`file-storage-s3@0.1.0`](https://github.com/remix-run/remix/releases/tag/file-storage-s3@0.1.0)
  - [`form-data-middleware@0.1.4`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.1.4)
  - [`fs@0.4.2`](https://github.com/remix-run/remix/releases/tag/fs@0.4.2)
  - [`lazy-file@5.0.2`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.2)
  - [`logger-middleware@0.1.3`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.1.3)
  - [`method-override-middleware@0.1.4`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.4)
  - [`mime@0.4.0`](https://github.com/remix-run/remix/releases/tag/mime@0.4.0)
  - [`response@0.3.2`](https://github.com/remix-run/remix/releases/tag/response@0.3.2)
  - [`route-pattern@0.19.0`](https://github.com/remix-run/remix/releases/tag/route-pattern@0.19.0)
  - [`session-middleware@0.1.4`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.1.4)
  - [`session-storage-memcache@0.1.0`](https://github.com/remix-run/remix/releases/tag/session-storage-memcache@0.1.0)
  - [`session-storage-redis@0.1.0`](https://github.com/remix-run/remix/releases/tag/session-storage-redis@0.1.0)
  - [`static-middleware@0.4.4`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.4)

## v3.0.0-alpha.2

### Pre-release Changes

- Added `package.json` `exports`:
  - `remix/route-pattern/specificity` to re-export APIs from `@remix-run/route-pattern/specificity`

- Bumped `@remix-run/*` dependencies:
  - [`async-context-middleware@0.1.2`](https://github.com/remix-run/remix/releases/tag/async-context-middleware@0.1.2)
  - [`component@0.4.0`](https://github.com/remix-run/remix/releases/tag/component@0.4.0)
  - [`compression-middleware@0.1.2`](https://github.com/remix-run/remix/releases/tag/compression-middleware@0.1.2)
  - [`fetch-router@0.16.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.16.0)
  - [`form-data-middleware@0.1.3`](https://github.com/remix-run/remix/releases/tag/form-data-middleware@0.1.3)
  - [`form-data-parser@0.15.0`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.15.0)
  - [`interaction@0.5.0`](https://github.com/remix-run/remix/releases/tag/interaction@0.5.0)
  - [`logger-middleware@0.1.2`](https://github.com/remix-run/remix/releases/tag/logger-middleware@0.1.2)
  - [`method-override-middleware@0.1.3`](https://github.com/remix-run/remix/releases/tag/method-override-middleware@0.1.3)
  - [`route-pattern@0.18.0`](https://github.com/remix-run/remix/releases/tag/route-pattern@0.18.0)
  - [`session-middleware@0.1.3`](https://github.com/remix-run/remix/releases/tag/session-middleware@0.1.3)
  - [`static-middleware@0.4.3`](https://github.com/remix-run/remix/releases/tag/static-middleware@0.4.3)

## v3.0.0-alpha.1

### Pre-release Changes

- Changed `@remix-run/*` peer dependencies to regular dependencies

## v3.0.0-alpha.0

### Major Changes

- Initial alpha release of `remix` package for Remix 3
