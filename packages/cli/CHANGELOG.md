# `cli` CHANGELOG

This is the changelog for [`cli`](https://github.com/remix-run/remix/tree/main/packages/cli). It follows [semantic versioning](https://semver.org/).

## v1.0.5

### Patch Changes

- Updated `hmr.ts` in apps created with `remix new` to use `browserHmrChannel: { mode: 'fetch' }` from `remix/node-hmr`, hosting the browser HMR event stream on its own `hmrEventServer` and reporting `HMR_PORT` conflicts before starting the app server. ([#12543](https://github.com/remix-run/remix/pull/12543))

- Apps created with `remix new` now start their HMR proxy server in `hmr.ts` with `serve()` from `remix/node-fetch-server`, matching `server.ts`, and forward the bound proxy port via `HMR_PROXY_PORT` when `PORT=0` is used. ([#12558](https://github.com/remix-run/remix/pull/12558))

- Resolve the starter template's `scriptEntry` per request via middleware so `watch` and `hmr` pick up asset graph updates without a server restart. ([#12509](https://github.com/remix-run/remix/pull/12509))

- Bumped `@remix-run/*` dependencies:
  - [`assets@1.0.5`](https://github.com/remix-run/remix/releases/tag/assets@1.0.5)
  - [`data-table@1.2.1`](https://github.com/remix-run/remix/releases/tag/data-table@1.2.1)
  - [`data-table-mysql@1.1.2`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@1.1.2)
  - [`data-table-postgres@1.0.3`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@1.0.3)
  - [`data-table-sqlite@1.1.2`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@1.1.2)
  - [`test@1.2.2`](https://github.com/remix-run/remix/releases/tag/test@1.2.2)

## v1.0.4

### Patch Changes

- Declare Bun 1.4.3 as the minimum supported Bun version in `engines`. Upgrade Bun to 1.4.3 or later before updating if you run Remix on Bun. ([#12367](https://github.com/remix-run/remix/pull/12367))

- The bundled Remix agent skill in `remix new` apps now includes guidance for translating modern web-platform patterns into idiomatic Remix and recommends pairing with Google Chrome's Modern Web Guidance skill. ([#12418](https://github.com/remix-run/remix/pull/12418))

- Apps created with `remix new` now keep the starter welcome page SVGs in `public/remix-wordmark.svg` and `public/welcome-icons.svg` instead of inlining them in `app/actions/home-page.tsx` and `app/actions/public/prompt-button.tsx`, and simplify the starter CSS and `PromptButton` component. The generated `AGENTS.md` also notes which starter files are safe to replace and summarizes the `clientEntry` interactive component model. ([#12478](https://github.com/remix-run/remix/pull/12478))

- New apps created with `remix new` report HMR port conflicts without starting the app server, avoiding a secondary `EPIPE` error from the child process. Existing apps can apply the same startup and shutdown changes in `hmr.ts`: ([#12472](https://github.com/remix-run/remix/pull/12472))

  ```diff
  --- a/hmr.ts
  +++ b/hmr.ts
  @@ -1 +1,2 @@
  +import { once } from 'node:events'
   import * as http from 'node:http'
  @@ -12,35 +13,47 @@

  -const hmrRunner = run('server.ts', {
  -  env: {
  -    ...process.env,
  -    PORT: String(appPort),
  -    HMR_PROXY_PORT: String(hmrProxyPort),
  -  },
  -  nodeArgs: ['--import', 'remix/node-tsx', '--import', 'remix/component-hmr/node'],
  -  browserHmrChannel: { port: hmrEventPort },
  -})
  -
  -const server = http.createServer(
  -  createRequestListener(
  -    createHmrReadyFetch(
  -      hmrRunner,
  -      createFetchProxy(`http://127.0.0.1:${appPort}`, {
  -        xForwardedHeaders: true,
  -      }),
  -    ),
  -  ),
  -)
  -
  -server.listen(hmrProxyPort, '127.0.0.1')
  +const server = http.createServer()

   let shuttingDown = false
  +let hmrRunner: ReturnType<typeof run> | undefined

  -function shutdown() {
  +process.on('SIGINT', () => shutdown())
  +process.on('SIGTERM', () => shutdown())
  +
  +try {
  +  server.listen(hmrProxyPort, '127.0.0.1')
  +  await once(server, 'listening')
  +
  +  if (!shuttingDown) {
  +    hmrRunner = run('server.ts', {
  +      env: {
  +        ...process.env,
  +        PORT: String(appPort),
  +        HMR_PROXY_PORT: String(hmrProxyPort),
  +      },
  +      nodeArgs: ['--import', 'remix/node-tsx', '--import', 'remix/component-hmr/node'],
  +      browserHmrChannel: { port: hmrEventPort },
  +    })
  +
  +    server.on(
  +      'request',
  +      createRequestListener(
  +        createHmrReadyFetch(
  +          hmrRunner,
  +          createFetchProxy(`http://127.0.0.1:${appPort}`, {
  +            xForwardedHeaders: true,
  +          }),
  +        ),
  +      ),
  +    )
  +  }
  +} catch (error) {
  +  console.error(`Failed to start HMR on http://127.0.0.1:${hmrProxyPort}:`, error)
  +  shutdown(1)
  +}
  +
  +function shutdown(exitCode = 0) {
     if (shuttingDown) return
     shuttingDown = true
  -  server.close(() => hmrRunner.close().finally(() => process.exit(0)))
  +  server.close(() => Promise.resolve(hmrRunner?.close()).finally(() => process.exit(exitCode)))
     server.closeAllConnections()
   }
  -
  -process.on('SIGINT', shutdown)
  -process.on('SIGTERM', shutdown)
  ```

- Apps created with `remix new` now start their Node.js server with `serve()` from `remix/node-fetch-server`. Outside development, shutdown on `SIGINT` or `SIGTERM` closes idle and speculative connections immediately while allowing active requests up to 30 seconds to finish before force-closing remaining connections and closing the asset server; development shutdown continues to close connections immediately. ([#12494](https://github.com/remix-run/remix/pull/12494))

- Bumped `@remix-run/*` dependencies:
  - [`assets@1.0.4`](https://github.com/remix-run/remix/releases/tag/assets@1.0.4)
  - [`data-table@1.2.0`](https://github.com/remix-run/remix/releases/tag/data-table@1.2.0)
  - [`data-table-mysql@1.1.1`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@1.1.1)
  - [`data-table-postgres@1.0.2`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@1.0.2)
  - [`data-table-sqlite@1.1.1`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@1.1.1)
  - [`test@1.2.1`](https://github.com/remix-run/remix/releases/tag/test@1.2.1)

## v1.0.3

### Patch Changes

- The starter app keeps single-use styles and helpers beside the JSX that uses them, and the bundled Remix skill favors keeping related code together. ([#12171](https://github.com/remix-run/remix/pull/12171))

- New apps created with `remix new` on Windows can run `npm run dev` and `npm start` again. The generated scripts used `cross-env-shell`, which rewrote `--import remix/node-tsx` to `--import remix\node-tsx` on Windows and failed with `ERR_INVALID_MODULE_SPECIFIER`. Windows scripts now use `cross-env` instead. ([#12320](https://github.com/remix-run/remix/pull/12320))

  Apps generated on Windows with an earlier version can update their `package.json` scripts the same way:

  ```diff
   "scripts": {
  -  "dev": "cross-env-shell NODE_ENV=development \"node --watch --import remix/node-tsx server.ts\"",
  -  "hmr": "cross-env-shell NODE_ENV=development \"node hmr.ts\"",
  -  "start": "cross-env-shell NODE_ENV=production \"node --import remix/node-tsx server.ts\"",
  -  "test": "cross-env-shell NODE_ENV=test \"remix test\""
  +  "dev": "cross-env NODE_ENV=development node --watch --import remix/node-tsx server.ts",
  +  "hmr": "cross-env NODE_ENV=development node hmr.ts",
  +  "start": "cross-env NODE_ENV=production node --import remix/node-tsx server.ts",
  +  "test": "cross-env NODE_ENV=test remix test"
   }
  ```

- Bumped `@remix-run/*` dependencies:
  - [`assets@1.0.3`](https://github.com/remix-run/remix/releases/tag/assets@1.0.3)
  - [`data-table@1.1.0`](https://github.com/remix-run/remix/releases/tag/data-table@1.1.0)
  - [`data-table-mysql@1.1.0`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@1.1.0)
  - [`data-table-postgres@1.0.1`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@1.0.1)
  - [`data-table-sqlite@1.1.0`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@1.1.0)
  - [`test@1.2.0`](https://github.com/remix-run/remix/releases/tag/test@1.2.0)

## v1.0.2

### Patch Changes

- New apps now fingerprint assets in production and close the asset server on shutdown. With `NODE_ENV=production`, asset URLs include a content hash and are served with `Cache-Control: public, max-age=31536000, immutable` instead of `no-cache`. The `SIGINT` and `SIGTERM` handlers in `server.ts` also await `assets.close()` before exiting. ([#12086](https://github.com/remix-run/remix/pull/12086))

  Existing generated apps can apply the same setup:

  ```diff
   // app/assets.ts
   const isDevelopment = nodeEnv === 'development'
  +const isProduction = nodeEnv === 'production'

   export const assets = createAssetServer({
     minify: !isDevelopment,
  +  fingerprint: isProduction,
     watch: isDevelopment,
   })
  ```

  ```diff
   // server.ts
  +import { assets } from './app/assets.ts'
   import { router } from './app/router.ts'

   function shutdown() {
  -  server.close(() => process.exit(0))
  +  server.close(() => assets.close().finally(() => process.exit(0)))
   }
  ```

- New apps created with `remix new` on Windows now run `dev`, `hmr`, `start`, and `test` through `cross-env-shell`, avoiding the `'NODE_ENV' is not recognized` error in Windows command shells while preserving Ctrl+C shutdown handling. The generated app includes `cross-env` as a production dependency so `start` also works when development dependencies are omitted. Apps created on macOS and Linux keep their existing scripts and dependencies ([#11996](https://github.com/remix-run/remix/issues/11996)). ([#12096](https://github.com/remix-run/remix/pull/12096))

- Bumped `@remix-run/*` dependencies:
  - [`assets@1.0.2`](https://github.com/remix-run/remix/releases/tag/assets@1.0.2)
  - [`test@1.1.0`](https://github.com/remix-run/remix/releases/tag/test@1.1.0)

## v1.0.1

### Patch Changes

- New apps now derive `AppContext` from the router with `RouterContext<typeof router>` instead of declaring it up front and passing it to `createRouter<AppContext>()`. The explicit type argument turned off middleware inference, so middleware added to the router later (such as `formData()`) did not show up on `context` in controllers. This also matches the setup shown in the Remix guides. ([#11999](https://github.com/remix-run/remix/pull/11999))

  Existing generated apps can apply the same setup in `app/router.ts`:

  ```diff
  -import { createRouter, type MiddlewareContext } from 'remix/router'
  +import { createRouter, type RouterContext } from 'remix/router'

  -const renderMiddleware = render({ assets })
  -type AppContext = MiddlewareContext<[typeof renderMiddleware]>
  +export const router = createRouter({
  +  middleware: [staticFiles('./public', { index: false }), render({ assets })],
  +})
  +
  +export type AppContext = RouterContext<typeof router>

   declare module 'remix' {
     interface RouterTypes {
       context: AppContext
     }
   }

  -export const router = createRouter<AppContext>({
  -  middleware: [staticFiles('./public', { index: false }), renderMiddleware],
  -})
  ```

- Bumped `@remix-run/*` dependencies:
  - [`assets@1.0.1`](https://github.com/remix-run/remix/releases/tag/assets@1.0.1)

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- New-app examples now use the stable Remix release.

- Bumped `@remix-run/*` dependencies:
  - [`assets@1.0.0`](https://github.com/remix-run/remix/releases/tag/assets@1.0.0)
  - [`data-table@1.0.0`](https://github.com/remix-run/remix/releases/tag/data-table@1.0.0)
  - [`data-table-mysql@1.0.0`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@1.0.0)
  - [`data-table-postgres@1.0.0`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@1.0.0)
  - [`data-table-sqlite@1.0.0`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@1.0.0)
  - [`terminal@1.0.0`](https://github.com/remix-run/remix/releases/tag/terminal@1.0.0)
  - [`test@1.0.0`](https://github.com/remix-run/remix/releases/tag/test@1.0.0)

## v0.8.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.7.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.7.0)
  - [`data-table-mysql@0.5.4`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.5.4)
  - [`data-table-postgres@0.5.4`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.5.4)
  - [`data-table-sqlite@0.6.4`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.6.4)

## v0.8.0

### Minor Changes

- `remix test` now expands simple patterns to test file globs. For example, `remix test frame` runs files matching `**/*frame*.test*.{ts,tsx}`. File paths and explicit globs pass through unchanged. Positional arguments override configured test globs, respect exclusions, and run overlapping matches only once.

### Patch Changes

- Generated apps now trust forwarded headers while running under `node-hmr`, so `cop()` and `csrf()` compare form origins against the browser-facing URL.

  Existing generated apps can apply the same setup in `server.ts`:

  ```diff
  +let isHmr = process.env.REMIX_NODE_HMR === '1'
   let server = http.createServer(
  -  createRequestListener(handler),
  +  createRequestListener(handler, { trustProxy: isHmr }),
   )
  ```

- Declare which package modules have side effects.

- Bumped `@remix-run/*` dependencies:
  - [`assets@0.8.0`](https://github.com/remix-run/remix/releases/tag/assets@0.8.0)
  - [`terminal@0.1.2`](https://github.com/remix-run/remix/releases/tag/terminal@0.1.2)
  - [`test@0.6.2`](https://github.com/remix-run/remix/releases/tag/test@0.6.2)

## v0.7.1

### Patch Changes

- Simplify the Remix skill bundled with new apps to start with documentation discovery through the installed package's `INDEX.md`. It keeps a compact routing and component mental model, an interactive component example, and explicit browser hydration guidance, while leaving workflows and API details to the installed guides and READMEs.

  Scaffolded apps now run `remix test` from `npm test` and include a router smoke test at `app/actions/controller.test.ts`.

- Bumped `@remix-run/*` dependencies:
  - [`assets@0.7.1`](https://github.com/remix-run/remix/releases/tag/assets@0.7.1)
  - [`data-table@0.6.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.6.0)
  - [`data-table-mysql@0.5.3`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.5.3)
  - [`data-table-postgres@0.5.3`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.5.3)
  - [`data-table-sqlite@0.6.3`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.6.3)
  - [`test@0.6.1`](https://github.com/remix-run/remix/releases/tag/test@0.6.1)

## v0.7.0

### Minor Changes

- Updated the default `remix new` app template to use import maps for browser scripts, client entries, and HMR. Generated apps include the multiple import maps polyfill for browsers that need it. For existing apps, follow the [asset server migration steps](https://github.com/remix-run/remix/blob/main/packages/assets/CHANGELOG.md#v070) (see #11706).

### Patch Changes

- Fixed redirect handling during frame navigation in generated apps. Existing apps can get the same fix by removing the custom `resolveFrame` callback from `run()` in `app/actions/public/entry.ts` to use the default resolver (see #11821).

- Bumped `@remix-run/*` dependencies:
  - [`assets@0.7.0`](https://github.com/remix-run/remix/releases/tag/assets@0.7.0)
  - [`data-table@0.5.1`](https://github.com/remix-run/remix/releases/tag/data-table@0.5.1)
  - [`data-table-mysql@0.5.2`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.5.2)
  - [`data-table-postgres@0.5.2`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.5.2)
  - [`data-table-sqlite@0.6.2`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.6.2)

## v0.6.0

### Minor Changes

- Add `remix db rollback`, which reverts applied migrations by running their `down.sql`.

  `Database.migrate()` already accepted `direction`, `to`, `step`, and `dryRun`, but the CLI never passed them, so a migration's `down.sql` was unreachable from `remix db` — `--to` only bounds forward progress. `rollback` reverts newest first, bounded by `--step <count>` (default `1`) or `--to <migration>`, which reverts back through that migration inclusive. `--dry-run` reports what would be reverted without running it. It also takes `--migrations`, `--journal-table`, and `--connection-env` (see #11723).

- Add a shared `assets` section to `remix.json`, export `loadConfig(fileOrDirectory)` from `remix/cli`, and add `remix assets`. The command lists browser-reachable assets as stable URL-to-file mappings, while `remix assets inspect <url-or-file>` explains the mapping, file type, access rules, and status for one URL or file path (see #11726).

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`assets@0.6.0`](https://github.com/remix-run/remix/releases/tag/assets@0.6.0)
  - [`data-table@0.5.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.5.0)
  - [`data-table-mysql@0.5.1`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.5.1)
  - [`data-table-postgres@0.5.1`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.5.1)
  - [`data-table-sqlite@0.6.1`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.6.1)

## v0.5.0

### Minor Changes

- Updated the default `remix new` app template to provide preloads for client entries

## v0.4.0

### Minor Changes

- BREAKING CHANGE: Added an optional static `remix.json` configuration file for Remix CLI commands, covering database adapters, migrations, and seeds; every `remix test` setting; and strict mode for `remix doctor`. The CLI parses the file as JSONC, resolves its relative paths and globs from the config file's directory, and lets explicit flags and positional arguments take precedence. Use the global `--config <path>` option to select another file. Negative flags such as `remix doctor --no-strict`, `--no-watch`, `--no-coverage`, `--no-quiet`, `--no-browser.open`, and `--no-browser.echo` can override configured `true` values. The former test-specific meaning of `--config` and automatic `remix-test.config.ts` or `.js` discovery have been removed; move those values under `remix.json#test` (see #11628, #11638, #11639).

- Added `remix db` commands for wiping, migrating, inspecting, seeding, and resetting the current app database. Static `remix.json` configuration selects a built-in SQLite, PostgreSQL, or MySQL adapter, names environment-backed connection values, and configures migrations, the journal table, and an optional SQL seed file. Database commands find the nearest config from a project subdirectory, while global `--config` and command flags remain authoritative. Destructive commands (`remix db wipe` and `remix db reset`) require `--force` (see #11608, #11639).

- New projects now include an `npm run hmr` command and `hmr.ts` runner

- Added complete `remix test` argument parsing, help, validation, and shell completion to the main Remix CLI. The command delegates typed runner options to `@remix-run/test/cli` while preserving positional globs, repeated flags, aliases, configuration precedence, coverage, filtering, and watch behavior (see #11623).

### Patch Changes

- Limit `remix doctor` action checks to the directory and controller paths required by `app/routes.ts`. Unrelated files and directories under `app/actions` are ignored, and `remix doctor --fix` no longer generates action controllers.

- Scaffold browser-reachable source in colocated `public/` directories throughout `app/`, with the browser runtime entry at `app/actions/public/entry.ts`, while keeping the shared `app/routes.ts` contract browser-readable.

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.4.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.4.0)
  - [`data-table-mysql@0.5.0`](https://github.com/remix-run/remix/releases/tag/data-table-mysql@0.5.0)
  - [`data-table-postgres@0.5.0`](https://github.com/remix-run/remix/releases/tag/data-table-postgres@0.5.0)
  - [`data-table-sqlite@0.6.0`](https://github.com/remix-run/remix/releases/tag/data-table-sqlite@0.6.0)
  - [`test@0.6.0`](https://github.com/remix-run/remix/releases/tag/test@0.6.0)

## v0.3.4

### Patch Changes

- Improve the default `remix new` app template so production starts with `NODE_ENV=production`, minifies browser assets, resolves frames on the client and server, and uses the dev server watcher instead of the asset server watcher.

- Prevent `remix doctor --fix` from creating or updating files outside the project root when fix paths traverse symlinks (see #11532).

## v0.3.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`test@0.5.0`](https://github.com/remix-run/remix/releases/tag/test@0.5.0)

## v0.3.2

### Patch Changes

- Remove Remix-repo specific logic from template.

- Bumped `@remix-run/*` dependencies:
  - [`test@0.4.2`](https://github.com/remix-run/remix/releases/tag/test@0.4.2)

## v0.3.1

### Patch Changes

- Fix help text syntax highlighting so hyphens in path arguments like `./my-remix-app` are not highlighted as single-character flags (see #11409).

- Bumped `@remix-run/*` dependencies:
  - [`terminal@0.1.1`](https://github.com/remix-run/remix/releases/tag/terminal@0.1.1)
  - [`test@0.4.1`](https://github.com/remix-run/remix/releases/tag/test@0.4.1)

## v0.3.0

### Minor Changes

- BREAKING CHANGE: Remix app scaffolding, `remix doctor`, and `remix routes` now use `app/actions` with controller files only. The old `app/controllers` directory name has been replaced by `app/actions`, and root route actions should no longer live in standalone files.

  When upgrading an app, move `app/controllers` to `app/actions`, then consolidate root leaf route files into `app/actions/controller.tsx`. For example, old files like `app/controllers/home.tsx`, `app/controllers/about.tsx`, or `app/controllers/uploads.ts` should become `home`, `about`, and `uploads` entries in the root controller's `actions` object. Root controller tests should follow the same shape and live in `app/actions/controller.test.ts` or `app/actions/controller.test.tsx`.

  Nested route maps should live under directories named for route-map keys, not URL path segments. For example, `routes.auth` is owned by `app/actions/auth/controller.tsx`, and `routes.account.settings` is owned by `app/actions/account/settings/controller.tsx`. Keep route-local pages, schemas, helpers, and tests beside the controller that owns them, but move shared cross-route UI to `app/ui`.

  This migration also changes how apps should call `router.map()`. A controller owns the direct leaf routes in the route map passed to `router.map()`: `router.map(routes, rootController)` maps only direct leaf routes in the root route map, so nested route-map keys such as `auth`, `account`, or `admin` do not belong in the root controller's `actions` object. Map every nested route map explicitly in `app/router.ts`:

  ```ts
  router.map(routes, rootController)
  router.map(routes.auth, authController)
  router.map(routes.account, accountController)
  router.map(routes.account.settings, accountSettingsController)
  ```

  Controller middleware applies only to the direct actions in that controller. Middleware on `app/actions/controller.tsx` applies only to the direct root actions in that controller; it does not protect controllers registered for nested route maps. If an app previously relied on middleware from one controller to protect another controller, copy the relevant middleware to each controller that needs it, such as `app/actions/account/controller.tsx` and `app/actions/account/settings/controller.tsx`.

  After moving files, remove nested route-map keys and unknown action keys from every controller. Each controller's `actions` object should contain exactly the direct leaf route keys for the route map passed to the matching `router.map()` call.

  The default template now starts with a single home route. Shared HTML rendering should live in middleware and be read from request context with `context.render`, matching the default template's `app/middleware/render.tsx` pattern.

- Updated the default `remix new` app template to serve static assets from `public/`, include a Remix favicon, and share the generated document shell between the starter home page and future routes.

### Patch Changes

- Fixed CLI argument edge cases so `--` separators still work after global options, completion help can be requested after a shell name, and `remix test` completions no longer duplicate `--help`.

- Changed the default `remix new` server template to use `remix/node-fetch-server` instead of `remix/node-serve`, avoiding the native uWebSockets.js transport for freshly scaffolded apps.

- Fixed `remix new` so scaffolded apps include the template `.gitignore` file from the published CLI package.

- Simplified the default app template asset server configuration so workspace installs serve package imports through `node_modules` without Remix monorepo-specific `../packages` rules.

- Simplified the default `remix new` home page so it relies on the shared document title default instead of duplicating app display-name decoding in the scaffold page module.

- Removed unused frame resolver plumbing from the default `remix new` app template while keeping the client-entry setup used for isolated browser interactivity.

- Updated the default app template's Remix agent skill so code agents can discover the available `remix/*` README files shipped in `node_modules/remix`.

- Improved the packaging flow for the `remix new` app template so the template can run directly as a root workspace during development while still being included in the published CLI package.

- Bumped `@remix-run/*` dependencies:
  - [`test@0.4.0`](https://github.com/remix-run/remix/releases/tag/test@0.4.0)

## v0.2.0

### Minor Changes

- BREAKING CHANGE: Remove the `remix skills` command from the Remix CLI.

- Use `remix/node-serve` as the default server in new apps created with `remix new`.

### Patch Changes

- Lazy-load command implementations after CLI command dispatch so unrelated commands do not load optional command dependencies during startup.

- Bumped `@remix-run/*` dependencies:
  - [`test@0.3.0`](https://github.com/remix-run/remix/releases/tag/test@0.3.0)

## v0.1.0

### Minor Changes

- Initial release of `@remix-run/cli` with the public `runRemix()` API and commands for project scaffolding, health checks and fixes, route inspection, and running tests. The package requires Node.js 24.3.0 or later and exposes the programmatic CLI API; use the `remix` package for the user-facing `remix` executable.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`terminal@0.1.0`](https://github.com/remix-run/remix/releases/tag/terminal@0.1.0)
  - [`test@0.2.0`](https://github.com/remix-run/remix/releases/tag/test@0.2.0)

## Unreleased
