Browser rendering, updates, hydration, `css()`, and custom `createMixin()` mixins in `remix/component` are faster and use less memory, with no changes to app code:

- In 4x CPU-throttled Chromium benchmarks, trees using `css()`, `on()`, and `ref()` are 2.4x–5x faster, and list, dashboard, context, and hydration workloads are 15%–50% faster.
- Client and server-rendered `css()` rules now share a single `@layer rmx` block instead of emitting a `@layer rmx.<className>` sublayer per class, keeping browser rule updates on incremental style invalidation.
- `css()` now bounds cached rules in the browser (up to 2,000 recently used rules under 4 KB each) instead of retaining dynamic rules forever, reuses generated rules across server renders with `renderToString()` and `renderToStream()`, and reflects in-place mutations to nested rules inside shallowly frozen style objects.
- Custom `createMixin()` mixins allocate less memory, batch commit callbacks, coalesce concurrent `handle.update()` calls, refresh context lookups when reclaimed under a new provider, and clean up reliably on setup failure or removal.
- Fixed a memory leak that could retain unmounted components and their DOM nodes in cached abort errors.

See the [`@remix-run/component` changelog](https://github.com/remix-run/remix/blob/main/packages/component/CHANGELOG.md) for details.
