---
title: Assets
description: How Remix compiles and serves browser source, import maps, stylesheets, images, and HMR without a bundler.
---

Remix compiles and serves browser TypeScript, JSX, CSS, and images on demand with [`remix/assets`](../src/assets/README.md), without a separate bundler step. This guide covers how the asset server works, how to control which files the browser can reach, how pages load scripts and stylesheets, and how watch mode, HMR, and production fingerprinting behave. For static files served unchanged from the root `public/` directory or user uploads, see [Files and Uploads](/files-and-uploads/).

## How the asset server works

Browser code needs more than a static directory. It's written in TypeScript and JSX, imports npm packages, references stylesheets and images, and should reload while you work and be minified and cached aggressively in production. Those are the jobs you'd normally hand to a bundler. The asset server in [`remix/assets`](../src/assets/README.md) handles them without a build step:

- **There are no entry points.** You don't give the asset server a module graph up front. You tell it which files the browser may request, and it compiles each one when it's requested.
- **Compilation is one file at a time.** TypeScript and JSX become JavaScript, but imports stay as you wrote them. Bare specifiers like [`remix/component`](../src/component/README.md) resolve through an [import map](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script/type/importmap), so the code running in the browser looks like your source.
- **Questions a build manifest would answer are answered at request time.** `getScriptEntry()`, `getHref()`, and `getPreloads()` tell you an asset's public URL and what it depends on while you render a page.
- **Development and production work the same way.** Watching, minification, and fingerprinting are settings. The architecture doesn't change when you deploy.
- **Caching is per module.** In production, changing one module invalidates only that module. Unlike bundler hashes, which cascade to every file that imports a changed one, the modules that import it [keep their cached URLs](#production-asset-settings).
- **It's a fetch handler.** `assets.fetch(request)` returns a `Response`, or `null` when the request isn't for a servable asset. Nothing ties it to Remix internals, so it can serve browser code for any frontend.

The trade-off is that the browser downloads many small modules instead of a few large bundles. Preloads and HTTP/2 let those downloads happen in parallel, and most apps, especially new ones, never need more than that. A very large app may eventually benefit from a bundler, but treat it as an optimization you add when you measure a need for it, not as a prerequisite for starting.

## Serve browser source with the asset server

Create the asset server in its own module, such as `app/assets.ts`, so the router, controllers, and document can share one instance:

```ts filename=app/assets.ts
import { createAssetServer } from "remix/assets";

export const assets = createAssetServer({
  basePath: "/assets",
  rootDir: process.cwd(),
  allowFiles: ["app/routes.ts", "app/**/public/**"],
  allowPackages: ["remix"],
  denyFiles: ["app/**/*.test.*"],
});
```

`basePath` is the URL namespace for assets. Compiled modules and stylesheets reference each other by URL, so the asset server also uses it to write links back to itself. Files are served beneath that path through two default mounts that preserve the path below each directory:

- `app/actions/public/entry.ts` is served at `/assets/app/actions/public/entry.ts`.
- `node_modules/remix/...` is served beneath `/assets/npm/remix/...`.

The asset server only answers requests that reach it, so give it a route and an action:

```ts filename=app/routes.ts
import { get, route } from "remix/routes";

export const routes = route({
  assets: get("/assets/*path"),
  home: "/",
});
```

```tsx filename=app/actions/controller.tsx
import { createController } from "remix/router";

import { assets } from "../assets.ts";
import { routes } from "../routes.ts";

export default createController(routes, {
  actions: {
    async assets(context) {
      return (await assets.fetch(context.request)) ?? new Response("Not Found", { status: 404 });
    },
    // ...
  },
});
```

`assets.fetch()` resolves to `null` for anything it can't serve, including denied files and stale fingerprints, so the action supplies the `404`.

The same server is passed to `render({ assets })` from [`remix/middleware/render`](../src/render-middleware/README.md) in `app/router.ts`. That's how the renderer [turns hydrated components into script URLs](#how-client-entries-find-their-scripts).

## Control what the browser can reach

> [!WARNING]
> `allowFiles`, `allowPackages`, and `denyFiles` are a security boundary, not build configuration. Anything they allow can be downloaded by anyone who knows the URL.

The configuration above allows two things from your app:

- `app/**/public/**` allows any file inside a `public/` directory under `app/`. Put browser code beside its narrowest owner, such as `app/actions/albums/edit/public/` or `app/ui/public/`, so you, a reviewer, or an agent can tell from a file's path whether the browser can reach it.
- `app/routes.ts` is allowed on its own so browser code can import `routes` and build links with `routes.albums.show.href(...)`.

Every local import in a browser module must also be allowed. Keep a browser module's local dependencies inside the same `public/` directory, or in another `public/` directory. If a browser module imports a server-only file, the asset server refuses to compile it rather than exposing that file.

`denyFiles` takes precedence over both allow lists. Denying `app/**/*.test.*` lets tests sit beside the browser modules they exercise without becoming downloadable.

### Use npm packages in browser code

Browser code imports npm packages by name, and the import map points each name at the `/assets/npm` mount:

```ts filename=app/ui/public/release-date.ts
import { format } from "date-fns";

export function formatReleaseDate(date: Date) {
  return format(date, "MMMM d, yyyy");
}
```

A few rules apply to packages:

- Add each package that browser code imports to `allowPackages`, such as `["remix", "date-fns"]`. Its dependencies and installed optional dependencies are allowed automatically. Peer dependencies are not, so list them explicitly.
- The asset server serves ES modules. A package that only ships CommonJS fails to compile.
- To leave an import untouched, for example one your page provides through its own import map entry, list the specifier in `scripts.external`.

### Debug asset URLs with remix assets

When a browser module fails to load, the asset server reports a compilation error through its `onError` hook, which logs the error and responds with `500` by default. The error code tells you which rule stopped it:

- `IMPORT_NOT_ALLOWED`: the import resolved to a file that no allow rule matches, or that a deny rule matches.
- `IMPORT_OUTSIDE_MOUNTS`: the file exists but has no public URL because no mount covers it.
- `IMPORT_NOT_SUPPORTED`: the import isn't a script, such as `import "./styles.css"`. Stylesheets and images are [referenced by URL](#reference-styles-images-and-fonts) instead.

To see what the browser can reach, ask the asset server directly:

```ts
import { assets } from "./app/assets.ts";

let details = await assets.getAssetDetails("/assets/app/ui/public/release-date.ts");
console.log(details.status, details.access?.deniedBy);
```

`getAssetDetails()` accepts a URL or a file path and reports whether it's `reachable`, `denied`, `not-allowed`, `missing`, `unmapped`, or `unsupported`, along with the rule responsible. `getAssets()` lists every reachable file and its URL.

The `remix assets` command prints the same information from the terminal. `remix assets` lists every reachable file as `URL -> file`, and `remix assets inspect <url-or-file>` explains one mapping. The CLI reads its configuration from the `assets` section of `remix.json` rather than from `app/assets.ts`. You can [move the configuration into `remix.json`](../src/assets/README.md#shared-configuration) so the server and CLI share it.

## Load browser scripts

A page that runs browser code needs three things from the asset server: the entry module's URL, the URLs of every module it depends on, and an import map for bare specifiers. `getScriptEntry()` returns all three. Call it on each request rather than once at startup so updates from `watch` or HMR stay current (`getScriptEntry()` caches the result between edits).

Store the resolved `ScriptEntry` on request context in router middleware using [`remix/middleware/async-context`](../src/async-context-middleware/README.md) so `Document` can read it without every action passing it as a prop:

```ts filename=app/assets.ts
import type { ScriptEntry } from "remix/assets";
import { getContext } from "remix/middleware/async-context";
import { createContextKey, type Middleware } from "remix/router";

const entry = "app/actions/public/entry.ts";
const scriptEntryKey = createContextKey<ScriptEntry>();

export function loadScriptEntry(): Middleware<{ key: typeof scriptEntryKey; value: ScriptEntry }> {
  return async (context, next) => {
    context.set(scriptEntryKey, await assets.getScriptEntry(entry));
    return next();
  };
}

export function getScriptEntry(): ScriptEntry {
  return getContext().get(scriptEntryKey);
}
```

Mount `asyncContext()` and `loadScriptEntry()` before `render({ assets })` in `app/router.ts`:

```ts filename=app/router.ts lines=[2,5,8]
import { createRouter } from "remix/router";
import { asyncContext } from "remix/middleware/async-context";
import { render } from "remix/middleware/render";

import { assets, loadScriptEntry } from "./assets.ts";

export const router = createRouter({
  middleware: [asyncContext(), loadScriptEntry(), render({ assets })],
});
```

Then read the script entry inside `Document` and render it in `<head>`:

```tsx filename=app/actions/document.tsx
import type { Handle, RemixNode } from "remix/component";
import { ImportMap } from "remix/component/server";

import { getScriptEntry } from "../assets.ts";

interface DocumentProps {
  children?: RemixNode;
  title?: string;
}

export function Document(handle: Handle<DocumentProps>) {
  return () => {
    let { href, importMap, preloads } = getScriptEntry();

    return (
      <html lang="en">
        <head>
          <meta charSet="utf-8" />
          <title>{handle.props.title ?? "Albums"}</title>
          <ImportMap value={importMap} />
          {preloads.map((preloadHref) => (
            <link key={preloadHref} rel="modulepreload" href={preloadHref} />
          ))}
          <script type="module" src={href}></script>
        </head>
        <body>{handle.props.children}</body>
      </html>
    );
  };
}
```

`preloads` lists every module the entry depends on. Without those `<link rel="modulepreload">` tags, the browser would download the entry, discover its imports, download those, and repeat one level at a time. With them, it requests the whole graph at once.

That's also the answer to "isn't that a lot of files?" Many small modules download in parallel over HTTP/2. A plain `node:http` server speaks HTTP/1.1, so production deployments usually get HTTP/2 from the proxy or CDN in front of the app.

`<ImportMap>` from [`remix/component/server`](../src/component/server/README.md) renders the entry's import map merged with the import maps of hydrated components on the page, so the document contains one complete map. Frame responses can add mappings later. Browsers without native support for multiple import maps need [`remix/multiple-import-maps-polyfill`](../src/multiple-import-maps-polyfill/README.md), which a [browser entry can load](/interactivity/#browser-entry-with-run).

### How client entries find their scripts

A hydrated component declares where its code lives with `clientEntry(import.meta.url, ...)`. On the server, `import.meta.url` is a `file://` URL for the component's module, which is meaningless to a browser. When the page renders, `render({ assets })` passes that ID to `assets.getScriptEntry()` and gets back the public `href`, `preloads`, and import map for the component's module. This lookup is the part a bundler's build manifest would normally provide. Remix components don't depend on the asset server. They only need something that can resolve an entry ID to a URL.

If you call `renderToStream()` from [`remix/component/server`](../src/component/server/README.md) yourself instead of using `render()`, pass that lookup as the `resolveClientEntry` option:

```tsx
// inside an action:
let stream = renderToStream(<AlbumPage album={album} />, {
  async resolveClientEntry(entryId, component) {
    let { href, importMap, preloads } = await assets.getScriptEntry(entryId);
    let exportName = entryId.split("#")[1] || component.name;
    return { href, importMap, preloads, exportName };
  },
});

return new Response(stream, { headers: { "Content-Type": "text/html; charset=utf-8" } });
```

### Barrel files

Packages often re-export everything through an `index.js` barrel. When you import a named binding through one, such as `import { css } from "remix/component"`, the asset server rewrites the import to the module that defines `css`, so the browser skips the barrel and every unrelated module it re-exports.

It only skips modules that their package marks as free of side effects with the [`sideEffects` field](https://webpack.js.org/guides/tree-shaking/#mark-the-file-as-side-effect-free) in `package.json`, the same field bundlers use for tree shaking. Otherwise the import is served as written. Set it to `false`, or to a list of the files that do have side effects:

```json filename=package.json
{
  "sideEffects": false
}
```

## Reference styles, images, and fonts

Browser modules can only import other scripts, so stylesheets, images, and fonts are referenced by URL. `getHref()` returns the public URL for any allowed asset:

```ts filename=app/assets.ts
import { createAssetServer } from "remix/assets";

export const assets = createAssetServer({
  basePath: "/assets",
  rootDir: process.cwd(),
  allowFiles: ["app/routes.ts", "app/**/public/**"],
  allowPackages: ["remix"],
  denyFiles: ["app/**/*.test.*"],
  files: {
    extensions: [".svg", ".png", ".jpg", ".woff2"],
  },
});

export function getStylesheetHref() {
  return assets.getHref("app/actions/public/app.css");
}
```

Call `getHref()` per request for the same reason as `getScriptEntry()`, so fingerprinted or watched URLs stay current when files change. Stylesheets are served by default. Images, fonts, and other leaf files are only served when their extension is listed in `files.extensions`.

Pass the stylesheet URL into the document and render it in `<head>` next to the script entry:

```tsx filename=app/actions/document.tsx
<link rel="stylesheet" href={handle.props.stylesheetHref} />
```

Relative `@import` and `url()` references inside CSS are rewritten to asset URLs, so a stylesheet can reference fonts and images beside it:

```css filename=app/actions/public/app.css
@import "./reset.css";

@font-face {
  font-family: "Inter";
  src: url("./fonts/inter.woff2") format("woff2");
}
```

To start downloading that font before the stylesheet is parsed, preload the same URL with `<link rel="preload" href={fontHref} as="font" type="font/woff2" crossOrigin="anonymous" />`, where `fontHref` comes from `getHref()`. Stylesheets can have preloads too, through `getPreloads()`, but a single `<link rel="stylesheet">` is rarely worth more than that.

### Pass asset URLs to components

`getHref()` is async and runs on the server, and components render synchronously. Resolve URLs before rendering, then pass them in as props. A helper beside the asset can use `import.meta.url` to locate it:

```ts filename=app/ui/cover-placeholder.ts
import { assets } from "../assets.ts";

export function getCoverPlaceholderHref() {
  return assets.getHref(new URL("./public/cover-placeholder.svg", import.meta.url).href);
}
```

```tsx filename=app/actions/albums/controller.tsx
// inside the show action:
let placeholderHref = await getCoverPlaceholderHref();

return context.render(<AlbumPage album={album} placeholderHref={placeholderHref} />);
```

Values every page needs, like the stylesheet, belong in `app/assets.ts`. Values one route needs belong in its action. Some apps instead use an async function that resolves the document's assets and returns the `Document` component, which keeps that lookup next to the markup that uses it.

### Transform images and other files

File transforms change a file on its way to the browser, such as resizing an image or converting it to WebP. Request transforms are named in the asset server and chosen per URL:

```ts filename=app/assets.ts
import { createAssetServer, createFsFileCache, defineFileTransform } from "remix/assets";
import sharp from "sharp";

export const assets = createAssetServer({
  // ...
  files: {
    extensions: [".svg", ".png", ".jpg", ".woff2"],
    transforms: {
      resize: defineFileTransform({
        extensions: [".png", ".jpg"],
        param: true,
        async transform(bytes, { param }) {
          let width = Number(param);

          if (!Number.isInteger(width) || width < 16 || width > 2000) {
            throw new TypeError("Expected a width between 16 and 2000");
          }

          return sharp(bytes).resize({ width }).toBuffer();
        },
      }),
      webp: defineFileTransform({
        extensions: [".png", ".jpg"],
        async transform(bytes) {
          let content = await sharp(bytes).webp({ quality: 80 }).toBuffer();
          return { content, extension: ".webp" };
        },
      }),
    },
    cache: createFsFileCache(),
    cacheKey: process.env.GIT_COMMIT_SHA,
  },
});
```

Chain transforms with `getHref()`. Plain names run a transform, and `[name, param]` tuples pass it a parameter:

```ts
let coverHref = await assets.getHref("app/ui/public/thriller.jpg", {
  transform: [["resize", "400"], "webp"],
});
// "/assets/app/ui/public/thriller.jpg?transform=resize%3A400&transform=webp"
```

Hand-written URLs in CSS use the same query syntax, such as `url("./thriller.jpg?transform=resize:400&transform=webp")`.

Anyone can request any transform chain by editing the URL, so validate parameters and keep them within bounds like the `resize` transform does. `files.maxRequestTransforms` caps the length of a chain and defaults to `5`. For processing every file of a type, such as optimizing all SVGs, use `files.globalTransforms`. Global transforms run after request transforms and can return `null` to skip a file.

Transformed files are recomputed on every request unless you configure `files.cache`. `createFsFileCache()` stores them on disk in `node_modules/.cache/remix/assets` with size and entry limits. Set `files.cacheKey` to a value that changes with each deploy, such as a commit SHA, so cached files are reused across restarts but not across code changes. The [`remix/assets` overview](../src/assets/README.md) covers the cache limits and custom caches.

Image transforms usually depend on a third-party library such as Sharp, which you install separately with `npm i sharp`.

## Watching for changes

There are two ways to pick up changes while you work, and they trade simplicity for speed:

- **Restart on change.** Run the server with Node's `--watch` so it restarts when server code changes, and set the asset server's `watch` option so browser source is recompiled when it changes. You refresh the page to see updates. There are no extra moving parts, but every change loses client state.
- **Hot module replacement.** Run the server through [`remix/node-hmr`](../src/node-hmr/README.md), which reloads changed server modules without restarting the process, and enable the asset server's `hmr` option so the page updates in place. Updates are faster and keep client state, at the cost of a separate runner process and a few more options.

For HMR, start the server through `run()` from `remix/node-hmr`. It runs `server.ts` in a child process with `REMIX_NODE_HMR` set:

```ts filename=hmr.ts
import { run } from "remix/node-hmr";

run("server.ts", {
  nodeArgs: ["--import", "remix/node-tsx", "--import", "remix/component-hmr/node"],
});
```

```json filename=package.json
{
  "scripts": {
    "hmr": "NODE_ENV=development node hmr.ts"
  }
}
```

The asset server opts in when `REMIX_NODE_HMR` is set:

```ts filename=app/assets.ts
import { createAssetServer } from "remix/assets";
import { componentHmr } from "remix/component-hmr/assets";

const isDevelopment = process.env.NODE_ENV === "development";
const isHmr = Boolean(isDevelopment && process.env.REMIX_NODE_HMR);

export const assets = createAssetServer({
  // ...
  watch: isDevelopment,
  hmr: isHmr
    ? {
        channel: async () => (await import("remix/node-hmr/runtime")).createBrowserHmrChannel(),
        moduleImporter: "remix/multiple-import-maps-polyfill",
      }
    : undefined,
  scripts: { loaders: isHmr ? [componentHmr()] : undefined },
});
```

`createBrowserHmrChannel()` from [`remix/node-hmr/runtime`](../src/node-hmr/README.md) connects the asset server to the browser. `componentHmr()` from [`remix/component-hmr/assets`](../src/component-hmr/README.md) is a script loader that lets hydrated Remix components swap in new code in place, remounting only when a component's setup code changes.

Server-rendered components update too. When server code changes, a browser entry can listen for the `server:update` event and reload the top frame, which fetches fresh HTML from the server and reconciles it into the page:

```ts filename=app/actions/public/entry.ts
// app is the value returned by run()
if (import.meta.hot) {
  import.meta.hot.on("server:update", async () => {
    await app.ready();
    await app.frames.top.reload();
  });
}
```

Your own browser modules can use the same `import.meta.hot` API. `accept()` marks a module as able to replace itself, `dispose()` cleans up before the old version is discarded, and `invalidate()` gives up and reloads when an update can't be applied:

```ts filename=app/ui/public/now-playing.ts
let timer = setInterval(updateProgress, 1000);

if (import.meta.hot) {
  import.meta.hot.dispose(() => clearInterval(timer));
  import.meta.hot.accept();
}
```

Add [`remix/assets/types/hmr`](../src/assets/README.md) to `types` in `tsconfig.json` to type `import.meta.hot`. Write `import.meta.hot.accept(...)` calls directly rather than through an alias, because the asset server finds them by reading the source.

## Production asset settings

Development and production want different asset server settings:

```ts filename=app/assets.ts
const nodeEnv = process.env.NODE_ENV ?? "development";
const isDevelopment = nodeEnv === "development";
const isProduction = nodeEnv === "production";

export const assets = createAssetServer({
  // ...
  sourceMaps: isDevelopment ? "external" : undefined,
  minify: !isDevelopment,
  fingerprint: isProduction,
  watch: isDevelopment,
});
```

Production turns off watching, minifies scripts, and enables fingerprinting.

Without fingerprints, assets are served at stable URLs with ETags and `Cache-Control: no-cache`. That's correct, but a repeat visit still sends one revalidation request per module and receives a `304` for each. With `fingerprint: true`, every asset URL includes a hash of its contents, such as `/assets/app/ui/public/cart.@k3x9f2.ts`, and is served with `Cache-Control: public, max-age=31536000, immutable`. Repeat visits load unchanged modules from the browser cache without touching the network. Fingerprints are computed from files on disk, so they require `watch: false`.

Fingerprints stay fine-grained because of the import map. With a bundler, a file's hash is written into every file that imports it, so changing one shared module changes the hash of everything above it and invalidates most of the app's cache. Here, scripts keep importing stable URLs, and the import map points each stable URL at its current fingerprint:

```json
{
  "imports": {
    "/assets/app/ui/public/cart.ts": "/assets/app/ui/public/cart.@k3x9f2.ts"
  }
}
```

Changing `cart.ts` changes one import map entry and one download. The modules that import it keep their URLs and stay cached. Stylesheets have no import maps, so a changed stylesheet does change the fingerprint of stylesheets that `@import` it.

The asset server only serves current fingerprints. A page rendered before a deploy may request a fingerprint that no longer exists. A CDN that keeps immutable responses helps, but a module the CDN never cached still reaches the new server and gets a `404`, so expect open pages to need a reload after a deploy.

A few more options are worth setting for production:

```ts filename=app/assets.ts
export const assets = createAssetServer({
  // ...
  target: { chrome: "109", firefox: "115", safari: "16" },
  scripts: {
    define: { "process.env.NODE_ENV": JSON.stringify(nodeEnv) },
  },
  onError(error) {
    console.error("Asset compilation failed", error);
    return new Response("Internal Server Error", { status: 500 });
  },
});
```

- `target` lowers modern syntax for the browsers you support. It accepts `chrome`, `firefox`, `safari`, `edge`, `opera`, `ios`, `samsung`, and `es`.
- `sourceMaps` can be `"external"` or `"inline"`. Enabling them in production makes debugging easier but lets anyone download your original source, so decide which matters more for your app.
- `scripts.define` replaces global identifiers with constant expressions. Values are inserted as code, so strings need their own quotes.
- `onError` receives unexpected compilation failures. Report them to your error tracker and return a response, or return nothing for the default `500`.

Call `assets.close()` during shutdown, after the HTTP server stops, so a watching asset server doesn't keep the process alive:

```ts filename=server.ts
await server.stop();
await assets.close();
```

There is no build step to run before starting the server. Each asset is compiled the first time it's requested and kept in memory. The rest of your responses need their own [cache policy](/production/#caching) and [compression](/production/#compression-and-streams) settings.
