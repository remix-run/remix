# assets

Fetch-based server for compiling browser assets on demand.

## Features

- **On-Demand Compilation** - Compile browser scripts and styles on demand
- **File Serving** - Serve configured file assets like images and fonts with optional transforms
- **Access Control** - Control exactly which files and packages can be served
- **Preloads** - Generate preload URLs for scripts and styles based on imports
- **Inspection** - List browser-reachable assets and explain URL-to-file mappings
- **Caching** - Conservative caching by default with stable URLs, ETags, and revalidation
- **Optional Fingerprinting** - Content-based fingerprinted URLs for long-lived browser caching
- **Source Maps** - Serve inline or external sourcemaps
- **Hot Module Reloading** - Handle live code updates in development
- **Script Loaders** - Post-process compiled JavaScript with Node-compatible loaders

## Installation

```sh
npm i remix
```

The optional image transform examples also use Sharp:

```sh
npm i sharp
```

## Usage

Use `createAssetServer` to serve browser assets from a URL namespace in your app.

```ts
import { createRouter } from 'remix/router'
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  files: {
    extensions: ['.svg', '.png', '.jpg', '.jpeg', '.woff2'],
  },
})

let router = createRouter()

router.get('/assets/*', ({ request }) => {
  return assetServer.fetch(request)
})
```

This example gives you an `/assets/*` endpoint that serves compiled browser source from `public/` directories throughout `app/` and from the `remix` package.

## Shared Configuration

Keep JSON-compatible asset mapping, access, and file-type settings in `remix.json` so the running
server and Remix CLI use the same configuration:

```jsonc
{
  "$schema": "./node_modules/remix/schema/remix.json",
  "assets": {
    "basePath": "/assets",
    "mounts": {
      "app": "app",
      "npm": "node_modules",
    },
    "allowFiles": ["app/routes.ts", "app/**/public/**"],
    "allowPackages": ["remix"],
    "denyFiles": ["app/**/*.test.*"],
    "files": {
      "extensions": [".svg", ".png", ".jpg", ".woff2"],
    },
  },
}
```

Load it from application code and add runtime-only behavior there:

```ts
import { createAssetServer, defineFileTransform } from 'remix/assets'
import { loadConfig } from 'remix/cli'
import sharp from 'sharp'

let config = await loadConfig(import.meta.dirname)
if (config.assets === undefined) throw new Error('Missing assets configuration')
if (config.assets.files === undefined) throw new Error('Missing asset file configuration')

let assetServer = createAssetServer({
  ...config.assets,
  files: {
    ...config.assets.files,
    transforms: {
      webp: defineFileTransform({
        extensions: ['.png', '.jpg'],
        async transform(bytes) {
          return {
            content: await sharp(bytes).webp({ quality: 80 }).toBuffer(),
            extension: '.webp',
          }
        },
      }),
    },
  },
})
```

`loadConfig()` accepts either a config file or a directory. When given a directory, it searches
upward for the nearest `remix.json`. Run `remix assets` to list reachable files, or
`remix assets inspect <url-or-file>` to inspect one mapping and its access decision.

## Root Directory

Use `rootDir` to specify the root directory of the asset server, which is used to resolve relative file paths. Defaults to `process.cwd()`.

```ts
import * as path from 'node:path'
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  rootDir: path.resolve(import.meta.dirname, '..'),
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
})
```

## Access Control

You must provide an `allowFiles` list to specify which files are allowed to be served. You can also allow whole packages by name with `allowPackages`. `denyFiles` is optional and takes precedence over both `allowFiles` and `allowPackages`.

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  denyFiles: ['app/**/*.server.*'],
})
```

Values for `allowFiles` and `denyFiles` are file paths or globs. Relative values are resolved from `rootDir`. Absolute file paths match exactly, and absolute directory paths also match their descendants.

Values for `allowPackages` are exact package names. Dependencies and installed optional dependencies of packages in `allowPackages` are also allowed automatically. Peer dependencies must be listed explicitly if they should be browser-reachable. Allowed package files must still be reachable through `mounts`.

## Mounts

By default, the asset server mounts the `app` directory at `/app` and `node_modules` at `/npm`. Use `mounts` to replace these defaults. Keys are public paths relative to `basePath`, and values are directory paths relative to `rootDir`.

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  mounts: {
    source: 'app',
    vendor: 'node_modules',
  },
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
})
```

Package managers that install outside `rootDir`, such as pnpm's global virtual store, are handled without configuration: the asset server reads the store location from the nearest `node_modules/.modules.yaml` and mounts it internally so those package files still resolve to public URLs. A store that a configured mount already covers, such as pnpm's default `node_modules/.pnpm`, is left alone.

### File watching

The file system is watched by default so source changes are picked up without requiring a server restart.

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
})
```

When finished with the asset server, call `await assetServer.close()` to clean up the file watcher.

```ts
await assetServer.close()
```

You can disable file watching if the files on disk won't change, or if watching is managed at a higher level (e.g. Node's `--watch` flag).

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  watch: false,
})
```

You can optionally provide an array of glob patterns to the `watch.ignore` option:

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  watch: {
    ignore: ['**/node_modules/**'],
  },
})
```

## Script Entries

Use `assetServer.getScriptEntry()` to get everything needed to load a script and its dependencies.

```ts
let { href, importMap, preloads } = await assetServer.getScriptEntry('app/assets/entry.tsx')
```

Script entry metadata is cached between calls and refreshed when a watched file changes. Each
call returns a separate copy, so changing the returned object does not affect later calls.

This can be used when rendering a document shell:

```tsx
import type { Handle, RemixNode } from 'remix/component'
import { ImportMap } from 'remix/component/server'
import { assetServer } from './assets.ts'

let { href, importMap, preloads } = await assetServer.getScriptEntry('app/assets/entry.tsx')

export function Document(handle: Handle<{ children: RemixNode }>) {
  return () => (
    <html>
      <head>
        {/* ... */}
        <ImportMap value={importMap} />
        {preloads.map((preload) => (
          <link rel="modulepreload" href={preload} />
        ))}
        <script type="module" src={href} />
      </head>
      <body>{handle.props.children}</body>
    </html>
  )
}
```

This can also be used for resolved client entries in [`remix/component`](https://github.com/remix-run/remix/tree/main/packages/component) when using `import.meta.url` as the client entry ID:

```tsx
import { renderToStream } from 'remix/component/server'
import { assetServer } from './assets.ts'

let stream = renderToStream(<App />, {
  async resolveClientEntry(entryId, component) {
    let { href, importMap, preloads } = await assetServer.getScriptEntry(entryId)

    return {
      href,
      importMap,
      preloads,
      exportName: entryId.split('#')[1] || component.name,
    }
  },
  // ...
})
```

## Hrefs

Use `assetServer.getHref()` when you need the public URL for a served asset. You can provide a root-relative or absolute file path, or a `file://` URL.

```ts
let src = await assetServer.getHref('app/media/public/logo.svg')
// '/assets/app/media/public/logo.svg'
```

## Inspection

Use `getAssets()` for a sorted list of files that are currently browser-reachable through the
asset server. Use `getAssetDetails()` with a public URL or file path to inspect its mapping, file
type, access rules, and reachability status.

```ts
let assets = await assetServer.getAssets()
// [{ url: '/assets/app/actions/public/entry.ts', filePath: '/project/app/actions/public/entry.ts', ... }]

let details = await assetServer.getAssetDetails('/assets/app/actions/public/entry.ts')
// { status: 'reachable', type: 'script', ... }
```

For configured `files` assets, you can also pass a `transform` pipeline to build a request URL with custom file transforms. Basic transforms are written as strings, while dynamic transforms use `[name, param]` tuples.

```ts
let src = await assetServer.getHref('app/media/public/image.png', {
  transform: [['resize', '100x100'], 'webp'],
})
// '/assets/app/media/public/image.png?transform=resize%3A100x100&transform=webp'
```

## Import Maps

Scripts retain their imports as authored and rely on import maps for resolution in the browser. `assetServer.getScriptEntry()` returns the import map for a single rendered script entry. Use `assetServer.getImportMap()` directly when you need to generate a combined import map for multiple script roots or other custom graph-level behavior.

```ts
let importMap = await assetServer.getImportMap(['app/assets/entry.tsx', 'app/assets/search.tsx'])
```

Without fingerprinting, import maps resolve authored specifiers to stable asset URLs. With fingerprinting enabled, the same import maps resolve stable asset URLs to content-fingerprinted asset URLs.

## Preloads

Use `assetServer.getPreloads()` when rendering HTML so you can turn the returned URLs into `<link rel="modulepreload">`, stylesheet preload tags, or `Link` headers for one or more assets and their dependencies. You can provide root-relative or absolute file paths, or `file://` URLs.

```ts
let preloads = await assetServer.getPreloads([
  'app/actions/public/entry.ts',
  'app/search/public/search.tsx',
])
// [
//   '/assets/app/actions/public/entry.ts',
//   '/assets/app/search/public/search.tsx',
//   '/assets/app/search/public/utils.ts',
//   '/assets/npm/remix/component/index.js',
//   ...etc
// ]
```

## Fingerprinting

By default, assets are served at stable URLs with ETags and `Cache-Control: no-cache`.

If you want clients to cache assets aggressively without revalidation, you can opt into content-based fingerprinting.

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  watch: false,
  fingerprint: true,
})
```

When fingerprinting is enabled, assets use a `.@<fingerprint>` segment before the file extension and are served with `Cache-Control: public, max-age=31536000, immutable`.

Fingerprints are based on emitted asset contents. This allows unchanged assets to keep the same URL across deployments, but it assumes that files on disk won't change after a URL is generated, so fingerprinting requires `watch: false`.

## Target

Use `target` to lower emitted syntax to a specific browser support policy and/or ECMAScript version.

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  target: {
    chrome: '109',
    ios: '15.6',
    es: '2020',
  },
})
```

Supported target options are `chrome`, `firefox`, `safari`, `edge`, `opera`, `ios`, `samsung`, and `es` (ECMAScript version).

### Source Maps

Enable sourcemaps with either `'external'` or `'inline'` using `sourceMaps`:

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  sourceMaps: 'external',
})
```

By default, sourcemap `sources` use URLs so they're presented alongside the compiled output in your browser's developer tools. You can also use file system paths instead with `sourceMapSourcePaths`:

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  sourceMaps: 'inline',
  sourceMapSourcePaths: 'absolute',
})
```

### Minification

Enable minification with `minify`:

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  minify: true,
})
```

## Optimizing Barrel File Imports

The asset server rewrites named imports through eligible barrel files to the modules that provide their bindings. This avoids intermediary requests and unused dependency branches.

An import can only be optimized if every module removed from its dependency graph is marked side-effect free by its owning `package.json`.

```json
{
  "sideEffects": false
}
```

If only some modules have side effects, `sideEffects` can be set to an array of file paths or glob patterns.

```json
{
  "sideEffects": ["./register.ts"]
}
```

For example, an application might import `css` from `remix/component`:

```ts
// entry.ts
import { css } from 'remix/component'
```

That binding passes through two barrel files before reaching its implementation:

```ts
// remix/src/component.ts
export * from '@remix-run/component'
```

```ts
// @remix-run/component/dist/index.js
export { css } from './style/css-mixin.js'
// ...other exports
```

After optimization, the served `entry.ts` module imports the binding directly from its implementation and skips all other exports from the barrel file:

```ts
// entry.ts
import { css } from '/assets/npm/@remix-run/component/dist/style/css-mixin.js'
```

## Script Options

### Define

Use `scripts.define` to replace global identifiers with constant expressions.

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  scripts: {
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  },
})
```

Values are injected exactly as defined, so string literals must include their own quotes, e.g. `process.env.NODE_ENV` must be `"production"` rather than `production`.

### External Imports

Use `scripts.external` to leave specific import specifiers unchanged by providing an array of specifiers.

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  scripts: {
    external: ['my-external-import'],
  },
})
```

### Loaders

Use `scripts.loaders` to post-process compiled JavaScript. Loaders use the same function signature and chaining behavior as synchronous [`load` hooks in Node's module API](https://nodejs.org/api/module.html#customization-hooks).

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  denyFiles: ['app/**/*.test.*'],
  scripts: {
    loaders: [
      (url, context, nextLoad) => {
        let result = nextLoad(url, context)
        return {
          ...result,
          source: `${result.source}\nconsole.log('loaded')`,
        }
      },
    ],
  },
})
```

Loaders receive JavaScript after the asset server transforms TypeScript and JavaScript, and run before HMR analysis and minification. They must return `format: 'module'`. Import attributes are not supported.

## File Options

Use `files` to serve additional leaf assets like images and fonts. File extensions must include the leading dot and are only served when explicitly configured.

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  files: {
    extensions: ['.svg', '.png', '.jpg', '.jpeg', '.woff2'],
  },
})
```

JavaScript/TypeScript and CSS extensions not supported in `files.extensions` as they are not leaf assets and have their own module systems.

### File transforms

Files can optionally be transformed before serving.

Use `files.transforms` for named transforms that callers can opt into per request, provided via the `transform` option when calling `assetServer.getHref()`.

```ts
import { createAssetServer, defineFileTransform } from 'remix/assets'
import sharp from 'sharp'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  files: {
    extensions: ['.svg', '.png', '.jpg', '.jpeg', '.woff2'],
    transforms: {
      webp: defineFileTransform({
        extensions: ['.png', '.jpg', '.jpeg'],
        async transform(bytes) {
          return {
            content: await sharp(bytes).webp({ quality: 80 }).toBuffer(),
            extension: '.webp',
          }
        },
      }),
    },
  },
})

let imageUrl = await assetServer.getHref('app/media/public/photo.jpg', {
  transform: ['webp'],
})
```

Transforms can also accept a single string param value, provided as a `[name, param]` tuple in the `transform` array when calling `assetServer.getHref()`.

```ts
import { createAssetServer, defineFileTransform } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  files: {
    extensions: ['.svg', '.png', '.jpg', '.jpeg', '.woff2'],
    transforms: {
      recolor: defineFileTransform({
        extensions: ['.svg'],
        param: true,
        async transform(bytes, { param }) {
          if (!/^#?(?:[\da-f]{3,4}|[\da-f]{6}(?:[\da-f]{2})?)$/i.test(param)) {
            throw new TypeError('Expected a hex color, with or without a leading #')
          }

          let svg = new TextDecoder().decode(bytes)
          return svg.replaceAll('currentColor', `${!param.startsWith('#') ? '#' : ''}${param}`)
        },
      }),
    },
  },
})

let imageUrl = await assetServer.getHref('app/media/public/logo.svg', {
  transform: [['recolor', '0000ff']],
})
```

Hand-authored URLs use repeated `transform` search params with `name` or `name:param` values:

```css
.selector {
  background-image: url('/assets/app/media/public/image.png?transform=resize:100x100&transform=webp');
}
```

#### Global file transforms

Use `files.globalTransforms` to define transforms that should always happen before a file is served. These transforms are run after any request-level transforms for all configured file extensions, and can return `null` to skip themselves for a given input.

```ts
import { createAssetServer } from 'remix/assets'
import { optimize as optimizeSvg } from 'svgo'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  files: {
    extensions: ['.svg', '.png', '.jpg', '.jpeg', '.woff2'],
    globalTransforms: [
      {
        extensions: ['.svg'],
        async transform(bytes) {
          let svg = new TextDecoder().decode(bytes)
          return optimizeSvg(svg, { multipass: true }).data
        },
      },
    ],
  },
})
```

#### File transform caching

Transformed file outputs are recomputed per request unless you configure `files.cache`. Set it to `createFsFileCache()` to use the built-in disk cache in `node_modules/.cache/remix/assets`, relative to `process.cwd()`. This cache evicts the least recently used entries when it reaches 1,024 entries or 256 MiB of stored data. Each stored entry can be at most 4 MiB, including cache metadata. Reads and writes refresh recency. Larger outputs are served normally without caching. Omitting `files.cache` disables transformed-output caching.

`files.cacheKey` namespaces transformed outputs. Use a stable identifier, such as a commit SHA, to reuse them across server restarts for the same build. Change it when sources or transform implementations change. Without it, each server instance uses a random namespace. A namespace identifies a set of cached outputs; it does not create a separate cache instance.

```ts
import { createAssetServer, createFsFileCache } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  files: {
    cache: createFsFileCache(),
    cacheKey: process.env.GIT_COMMIT_SHA,
    extensions: ['.svg', '.png', '.jpg', '.jpeg', '.woff2'],
    transforms: {
      /*...*/
    },
  },
})
```

Call `createFsFileCache()` to use the default directory and limits. Pass an options object to customize them:

```ts
import { createAssetServer, createFsFileCache } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/**/public/**'],
  files: {
    cache: createFsFileCache({
      directory: '/var/cache/my-app/assets',
      maxEntries: 2048,
      maxFileSize: 8 * 1024 * 1024,
      maxTotalSize: 512 * 1024 * 1024,
    }),
    cacheKey: process.env.GIT_COMMIT_SHA,
    extensions: ['.svg', '.png'],
    transforms: {
      /*...*/
    },
  },
})
```

Use a directory dedicated to this cache. Relative paths resolve from `process.cwd()` when the factory is called, independently of the asset server's `rootDir`. The directory is created on first use. All options are optional. Limits accept positive safe integers:

| Option         | Default                              | Description                                        |
| -------------- | ------------------------------------ | -------------------------------------------------- |
| `directory`    | `'node_modules/.cache/remix/assets'` | Cache directory, relative to `process.cwd()`       |
| `maxEntries`   | `1024`                               | Number of stored entries                           |
| `maxFileSize`  | `4 * 1024 * 1024`                    | Bytes per entry, including cache metadata          |
| `maxTotalSize` | `256 * 1024 * 1024`                  | Total stored entry bytes, including cache metadata |

Storage metadata and filesystem overhead are additional to the byte budgets. All namespaces using a cache share its limits. Use one cache instance per directory. If multiple asset servers in one process need the same cache, pass them the same instance. For shared multi-process caching, supply a custom `FileCache`.

The cache tracks recency and total size in memory. Reads refresh recency without writing to disk. On first use, it rebuilds the index from stored record sizes and write timestamps and enforces the configured limits. Cached files survive restarts, but read recency does not. An interrupted write or invalid accounting metadata resets the stored cache on recovery, and outputs are recomputed as needed.

For custom persistence or eviction, supply a `FileCache` with `get` and `put` methods. Both may be synchronous or asynchronous. This pseudocode delegates to your own storage backend:

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/**/public/**'],
  files: {
    extensions: ['.svg', '.png'],
    cache: {
      async get(key) {
        return backend.readFile(key) // Return a File, or null on a miss.
      },
      async put(key, file) {
        await backend.writeFile(key, file)
      },
    },
  },
})
```

Keys are opaque strings. Your cache controls limits, eviction, and persistence, and must preserve each file's bytes and metadata. Existing `FileStorage` backends can also be passed directly to `files.cache`.

#### Request transform limits

Use `files.maxRequestTransforms` to cap request transform pipelines. It defaults to `5`.

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  files: {
    maxRequestTransforms: 5,
    extensions: ['.svg', '.png', '.jpg', '.jpeg', '.woff2'],
    transforms: {
      /*...*/
    },
  },
})
```

## CSS Imports

Relative CSS `@import` rules and `url()` references are rewritten to asset server URLs.

```css
/* Rewritten to asset server URLs: */
@import './reset.css';
.selector {
  background-image: url('./image.png');
}

/* External URLs: */
@import 'https://fonts.googleapis.com/css2?family=Inter';
.selector {
  background-image: url('https://example.com/logo.svg');
}
```

File transforms can also be applied to relative CSS `url()` references:

```css
.selector {
  background-image: url('./image.png?transform=resize:100x100&transform=webp');
}
```

## Error Handling

Use `onError` to report unexpected compilation failures and/or return a custom response.

```ts
import { createAssetServer } from 'remix/assets'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  onError(error) {
    console.error('Failed to build client assets', error)
    return new Response('Client asset build failed', { status: 500 })
  },
})
```

If `onError` returns nothing, the asset server responds with the default `500 Internal Server Error` response.

## Hot Module Reloading

Use `hmr` with `watch` to enable the `import.meta.hot` API for browser modules. The `hmr` option is designed for integrating assets with a server-level HMR runtime such as [`node-hmr`](https://github.com/remix-run/remix/tree/main/packages/node-hmr) so server and browser updates can be coordinated.

The `hmr` option accepts an async function that creates a `BrowserHmrChannel`, such as the `createBrowserHmrChannel` function from [`node-hmr`](https://github.com/remix-run/remix/tree/main/packages/node-hmr):

```ts
import { createAssetServer } from 'remix/assets'

let isDevelopment = process.env.NODE_ENV === 'development'
let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  hmr: isDevelopment
    ? async () => (await import('remix/node-hmr/runtime')).createBrowserHmrChannel()
    : undefined,
  watch: isDevelopment,
})
```

Use `moduleImporter` to customize how HMR dynamically imports updated browser modules. It is resolved relative to the asset server's root directory and must point to a browser module exporting:

```ts
export function importModule(specifier: string, parentUrl: string): Promise<Record<string, unknown>>
```

HMR appends mappings for updated modules to the document in additional `<script type="importmap">` elements. Use `remix/multiple-import-maps-polyfill` when these updates must work in browsers without native support for multiple import maps:

```ts
import { createAssetServer } from 'remix/assets'
import { createBrowserHmrChannel } from 'remix/node-hmr/runtime'

let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  hmr: {
    channel: createBrowserHmrChannel,
    moduleImporter: 'remix/multiple-import-maps-polyfill',
  },
  watch: true,
})
```

When `hmr` is enabled, a dismissible error overlay is shown in the browser when a client script or stylesheet fails to compile, an HMR update throws at runtime, or the dev server crashes. The overlay displays the error message, source code frame, and stack trace without discarding page state, and dismisses automatically once the error is fixed. Pass `errorOverlay: false` in `hmr` to disable it.

### `import.meta.hot`

The `import.meta.hot` API provided by `assets` is a small runtime contract for modules that can handle updates without reloading the page. It is primarily intended for browser modules compiled by `assets`, but it can also be used directly.

To type `import.meta.hot`, add the HMR types to your TypeScript config:

```json
{
  "compilerOptions": {
    "types": ["remix/assets/types/hmr"]
  }
}
```

HMR accept calls are statically analyzed. Write them directly as `import.meta.hot.accept(...)`. Dependency accepts must use string literals or arrays of string literals; do not alias `import.meta.hot` or pass dynamically constructed dependency lists.

```ts
if (import.meta.hot) {
  import.meta.hot.accept()
}
```

### Accepting updates

Calling `accept()` makes the current module an HMR boundary. When the module changes, `assets` evaluates the updated module and calls your callback with its exports.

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

### Cleaning up

Register cleanup that should run before the module is replaced or disposed.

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

Call `invalidate()` inside an accept callback when the update cannot be applied safely. If no other boundary accepts the update, the browser reloads.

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

### Server update events

When the browser HMR channel comes from `remix/node-hmr/runtime`, server updates are sent to browser modules as `server:update` events.

```ts
if (import.meta.hot) {
  import.meta.hot.on('server:update', () => {
    window.location.reload()
  })
}
```

## Related Packages

- [`fetch-router`](https://github.com/remix-run/remix/tree/main/packages/fetch-router) - A Fetch-based router that pairs naturally with `assets`
- [`node-hmr`](https://github.com/remix-run/remix/tree/main/packages/node-hmr) - Provides the server-side `import.meta.hot` runtime and browser HMR channel used by `hmr`
- [`component-hmr`](https://github.com/remix-run/remix/tree/main/packages/component-hmr) - Provides a Remix component HMR loader for `scripts.loaders`

## License

See [LICENSE](https://github.com/remix-run/remix/blob/main/LICENSE)
