# StarMaster (Remix 3 Demo)

A Remix 3 implementation of the 1,008,768-SKU [StarMaster](https://starmaster.fly.dev/) catalog engineered to beat the reference app on every Core Web Vital (`LCP`, `CLS`, `INP`) as well as `TTFB`, `FCP`, and `TBT`.

## What This Demo Proves

- **Zero render-blocking external CSS**: Critical design tokens and layout styles are inlined in `<head>` with a per-request CSP nonce (`remix/middleware/csp`), enabling first-packet paint with zero stylesheet round-trips.
- **Deferred off-screen rendering**: Below-the-fold catalog shelves use `content-visibility: auto` and `contain-intrinsic-size` paired with lazy same-origin WebP thumbnails so the browser paints above the fold without laying out 500+ off-screen tiles.
- **O(1) 1,008,768-SKU catalog + SQLite relational state**: 19 collections, 549 categories, and 1,008,768 SKUs resolve without N+1 queries while users, carts, wishlists, and orders persist in SQLite via `remix/data-table` and `remix/data-table/sqlite`.
- **Fast dynamic compression**: `remix/middleware/compression` tuned with dynamic Brotli quality 4 (`BROTLI_PARAM_QUALITY: 4`) for low TTFB and small wire payloads.
- **Selective `clientEntry()` islands & instant navigation**: Static catalog shelves ship zero client JS; interactive controls hydrate in compact islands alongside Remix `run()` intent prefetching, Speculation Rules, native HTML `popover`, BroadcastChannel + SSE live sync, and progressive HTML form fallbacks.

## Key Remix APIs Demonstrated

- `remix/routes` & `remix/router` (`createRouter`, `createController`)
- `remix/component` (`clientEntry`, `on`, `run`, `defaultPrefetch`, `defaultResolveFrame`)
- `remix/middleware/render`, `remix/middleware/compression`, `remix/middleware/csp`, `remix/middleware/session`, `remix/middleware/auth`, `remix/middleware/form-data`, `remix/middleware/method-override`, `remix/middleware/static`, `remix/middleware/async-context`
- `remix/data-table` & `remix/data-table/sqlite`
- `remix/assets` & `remix/node-fetch-server`

## Running Locally

```sh
# Optional: seed the full 1,008,768-product NextFaster dataset + FTS5 into db/starmaster.sqlite
pnpm -C demos/starmaster db:seed

# Development server on http://localhost:44100
pnpm -C demos/starmaster dev

# Optional HMR development mode on http://localhost:44100
pnpm -C demos/starmaster hmr

# Production mode on http://localhost:44100
pnpm -C demos/starmaster start
```

Demo account credentials: `demo` / `starmaster` (or create any new account from the header `Log in` popover).

## Validation

```sh
pnpm -C demos/starmaster typecheck
pnpm -C demos/starmaster test
```

## Benchmarking

Run the interleaved Playwright + Chrome DevTools Protocol Core Web Vitals suite (`Desktop Cold/Warm`, `Mobile 4x CPU + Fast 4G`, and `Interactive INP`) against both live deployments or any custom origins:

```sh
pnpm -C demos/starmaster bench
pnpm -C demos/starmaster bench -- --runs=3 --remix=http://localhost:44100
```

## Deploying to Cloudflare Workers + D1

The `worker/` directory contains a native Cloudflare Workers + D1 adapter (`wrangler.jsonc`, `worker/entry.tsx`, `worker/d1-store.ts`, `worker/build.ts`, and `worker/prepare-data.ts`) that serves the same Remix 3 UI components, 1,008,768-SKU D1 SQLite/FTS5 catalog, and pre-bundled static WebP assets from Cloudflare's edge:

```sh
# Export D1 SQL chunks + pre-generate 48px and 256px WebP assets
node --import remix/node-tsx worker/prepare-data.ts

# Bundle client islands + Worker entry into dist/
node --import remix/node-tsx worker/build.ts

# Deploy Worker + static assets
pnpm dlx wrangler deploy
```
