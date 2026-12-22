# Component Benchmarks

Cross-framework benchmarks for `@remix-run/component` covering client-side rendering (CSR), localized updates, CSS mixin overhead, bundle size, bootup, memory footprint, server-side rendering (SSR + streaming), and hydration (full-tree and islands).

## Frameworks

- `remix`: `@remix-run/component` using inline `style` objects on Dashboard
- `remix-css`: `@remix-run/component` using the `css()` mixin on Dashboard
- `remix-islands`: `@remix-run/component` server shell with selective `clientEntry()` + `run()` hydration (partial hydration of 306/377 interactive islands vs. full-tree hydration)
- `react`: React 19 (`react` / `react-dom`)
- `preact`: Preact 10 (`preact` / `preact/hooks` / `preact-render-to-string`)
- `preact-signals`: Preact + `@preact/signals`
- `solid`: SolidJS 1.9 (`solid-js` with keyed per-row signals)
- `svelte`: Svelte 5 (runes, `$state`, `$props`)
- `vue`: Vue 3.5 (SFCs compiled with `@vue/compiler-sfc` and `@vue/server-renderer`)
- `vanilla`: Direct DOM baseline with keyed `<tr>` reuse

All frameworks are built in production mode (`NODE_ENV=production`, minified) via `build-frameworks` and share identical fixtures (`METRIC_CARDS`, `CHART_DATA`, `ACTIVITIES`, `DROPDOWN_ACTIONS`, etc.) from `frameworks/shared.ts`. Benchmark scripts (`bench`, `bench:ssr`, `bench:hydrate`, and `start`) also run Node with `NODE_ENV=production` so runtime checks in React, Vue, and Solid use production code paths.

## Building

```sh
# Production minified bundles (default for benchmarking)
pnpm run build-frameworks

# Unminified production bundles (for readable --profile / --alloc-profile output)
pnpm run build-frameworks:profile
```

## Running Benchmarks

### Client-Side Rendering, Bundle Size, Bootup & Memory

```sh
pnpm run bench
```

Common flags:

- `-f <name>` / `--framework <name>`: Filter frameworks (repeatable; defaults to all)
- `-b <op>` / `--benchmark <op>`: Filter operations by substring (repeatable)
- `--runs <n>`: Measured runs per operation (default `10`)
- `--warmups <n>`: Warmup runs per operation (default `3`)
- `--cpu <rate>`: CDP CPU throttling multiplier (default `4`)
- `--headed`: Launch Chromium with a visible window instead of headless
- `--table`: Print tabular median ± IQR output instead of bar charts
- `--include-10k`: Include the `create10k` operation
- `--profile` / `--alloc-profile`: Capture CDP CPU self-time or heap allocation profiles
- `--json <path>`: Write structured benchmark results to JSON
- `repeat`: Re-run using the options saved in `.last-args.json`

### Server-Side Rendering & Streaming

```sh
pnpm run bench:ssr
```

Flags: `-f`/`--framework`, `-b`/`--benchmark`, `--rounds <n>` (default `15`), `--warmups <n>` (default `3`), `--json <path>`.

Measures `table1k` (1,000 rows), `dashboard` (300 rows + widgets), and `dashboardStream` (Web `ReadableStream` TTFB and total render duration where supported).

### Hydration

```sh
pnpm run bench:hydrate
```

Flags: `-f`/`--framework`, `--runs <n>` (default `10`), `--warmups <n>` (default `3`), `--cpu <rate>` (default `4`), `--headed`, `--json <path>`.

Serves SSR-rendered Dashboard HTML via `/hydrate/:framework`, verifies DOM node adoption (no node replacement) and zero console/hydration errors, and measures hydration scripting time, load-to-hydrated latency, first interactive click latency, post-GC JS heap, and hydrate bundle size.

## Methodology

- **Active render timing (CSR)**: Uses CDP `Tracing` (`blink.user_timing`, `devtools.timeline`) with capture/bubble listeners, an `Event.prototype.stopPropagation` microtask hook for stopped-propagation clicks, and `performance.mark('bench:script-end')` to measure `EventDispatch` → microtask flush (`scripting`) plus active main-thread frame work (`UpdateLayoutTree`, `Layout`, `PrePaint`, `Paint`, `UpdateLayerTree`, `CompositeLayers`, `Commit`) up to first `Commit` (`render`), avoiding random vsync idle jitter from `requestAnimationFrame`.
- **Isolation & fairness**: Each framework/operation runs in a fresh `BrowserContext`, execution order rotates across operations/rounds, CDP `HeapProfiler.collectGarbage` runs before each measured CSR sample, and every operation runs DOM correctness assertions (`verify`) after measurement.
- **Statistics**: Reports median, IQR (`p75 - p25`), and geometric means across operations rather than single averages.
