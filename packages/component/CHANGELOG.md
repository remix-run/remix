# `component` CHANGELOG

This is the changelog for [`component`](https://github.com/remix-run/remix/tree/main/packages/component). It follows [semantic versioning](https://semver.org/).

## v1.5.1

### Patch Changes

- Fixed `on()` event listeners attached through the direct fast path to always detach on unmount (preventing listeners from firing on retained removed DOM elements and avoiding VNode retention) and to consistently abort in-flight handler signals when rebinding an event type or capture mode across both direct and composed mixin paths. ([#12605](https://github.com/remix-run/remix/pull/12605))

- Fix regressions introduced in the `@layer rmx` stylesheet and `css()` runtime optimizations: ([#12598](https://github.com/remix-run/remix/pull/12598))
  - Preserve untouched longhand sides of `var()` shorthands (such as `padding: var(--pad)` paired with `paddingTop` or `paddingLeft`) during server-style adoption and multi-rule client insertion by splitting raw CSS text instead of round-tripping through `CSSRule.cssText`.
  - Identify `@layer rmx` server styles via `CSSLayerBlockRule` so `@keyframes rmx` rules are not unwrapped as layer blocks, and leave server `<style>` tags in place if rule adoption drops parsed rules.
  - Snapshot unfrozen flat style objects in `css()` so in-place mutation followed by cloning updates styles reliably, and track `StyleManager` instance swaps.
  - Ensure `css()` class updates and removals still apply to the DOM on retry after a child component throws during rendering, and avoid leaking `css()` rules if a custom mixin throws.

- Fix retained-host transitions between direct mixins (`on()`, `css()`), custom mixins, and `mix={undefined}` so `beforeRemove` is not spuriously dispatched when a host element stays mounted and unchanged `on()` slots preserve their listener and in-flight `AbortSignal`. ([#12606](https://github.com/remix-run/remix/pull/12606))

- Fix intercepted `replace` navigations and multi-entry traversal sequences leaving unrendered entries behind in browser history when a subsequent `push` navigation runs before the entry finishes rendering. ([#12611](https://github.com/remix-run/remix/pull/12611))

- Fix `handle.queueTask()` delivering an already-aborted `AbortSignal` to mounted tasks with `task.length === 0` (such as callbacks using rest parameters, default parameters, or variadic wrappers). ([#12607](https://github.com/remix-run/remix/pull/12607))

- Optimize `@remix-run/component` CSS mixin, SSR, and hydration performance: batch stylesheet rule removals across scheduler flushes, add a fast flat-style cache key path for `css()`, write server-rendered HTML through a chunk buffer with iterative escaping and faster client-entry prop serialization, and hydrate cached client entries cleanly without unnecessary async overhead. ([#12595](https://github.com/remix-run/remix/pull/12595))

- Lazily initialize the shared aborted `AbortSignal` in `vdom` so importing `@remix-run/component` in runtimes that disallow `AbortSignal.abort()` in module global scope (such as Cloudflare Workers / `workerd` and Shopify Oxygen) no longer fails startup. ([#12582](https://github.com/remix-run/remix/pull/12582))

- Reduce client rendering scripting overhead for host elements with mixins, keyed list prefix and suffix checks, and URL attribute validation. ([#12596](https://github.com/remix-run/remix/pull/12596))

## v1.5.0

### Minor Changes

- Added the `toMixin` protocol symbol and `Mixable` interface so stateful objects and class instances (such as DOM observers or headless UI parts) can be passed directly to a host element's `mix` prop or returned from another mixin. ([#12567](https://github.com/remix-run/remix/pull/12567))

  ```tsx
  import { ref, toMixin } from 'remix/component'
  import type { Handle, Mixable } from 'remix/component'

  class ElementSize implements Mixable<Element> {
    width = 0
    height = 0
    #handle: Handle

    constructor(handle: Handle) {
      this.#handle = handle
    }

    [toMixin]() {
      return ref((node, signal) => {
        let observer = new ResizeObserver(([entry]) => {
          let { width, height } = entry.contentRect
          if (this.width === width && this.height === height) return
          this.width = width
          this.height = height
          this.#handle.update()
        })
        observer.observe(node)
        signal.addEventListener('abort', () => observer.disconnect(), { once: true })
      })
    }
  }

  function Chart(handle: Handle) {
    let size = new ElementSize(handle)

    return () => (
      <div mix={size}>
        {size.width > 0 && <Sparkline width={size.width} height={size.height} />}
      </div>
    )
  }
  ```

  `[toMixin]()` may return any `MixInput` (a single descriptor, an array of descriptors, a falsy value, or another `Mixable`) and works across client rendering, server rendering, hydration, and nested mixin composition.

### Patch Changes

- Fix a memory leak that could keep components and their DOM nodes in memory after unmount. ([#12546](https://github.com/remix-run/remix/pull/12546))

- `css()` now bounds cached generated rules in the browser and reuses them across server renders, instead of retaining client rules forever and regenerating every rule on each server request. ([#12548](https://github.com/remix-run/remix/pull/12548))
  - Dynamic `css()` styles in the browser (such as interpolated values during a drag) stay bounded in memory (up to 2,000 recently used rules under 4 KB each) instead of growing without bound for the life of the page, while recently used and toggled styles remain cached.
  - Server rendering with `renderToString()` and `renderToStream()` reuses generated `css()` rules across requests within a module instance—and skips serialization on repeat hits for deeply frozen style objects—while continuing to emit every `<style>` tag a render needs and reflecting unfrozen or shallowly frozen style objects mutated in place.
  - Fix `css()` missing updates in the browser when a nested rule object inside a shallowly frozen style object is mutated in place.

- Browser rendering, updates, hydration, and mixin-heavy trees are faster and allocate significantly less memory, with no changes to app code. In 4x CPU-throttled Chromium benchmarks, trees using `css()`, `on()`, and `ref()` are 2.4x–5x faster (including dropping dynamic `css()` frame updates from 78.6 ms to 22.2 ms total), and list, dashboard, context, and hydration workloads are 15%–50% faster. ([#12522](https://github.com/remix-run/remix/pull/12522))
  - Built-in `css()` and `on()` mixins now compose on direct fast paths with inline single-slot state instead of falling back to full mixin runtime instances, prop cloning, and DOM `EventTarget` dispatch.
  - Client and server-rendered `<style data-rmx-style>` `css()` rules now use a single shared `@layer rmx` block instead of creating a new `@layer rmx.<className>` sublayer per class, keeping browser rule updates on Blink's incremental style invalidation path instead of triggering full-document style recalculation.
  - The reconciler diffs raw JSX directly into compact monomorphic VNodes and class-based component instances, trims common keyed prefixes and suffixes, skips dead-tree teardown walks on bulk clears when no cleanup is needed, and drains scheduler queues in linear time.

- Fix frame reload lifecycle edge cases around disposal, pre-aborted signals, and synchronous re-entrancy: ([#12530](https://github.com/remix-run/remix/pull/12530))
  - Calling `frame.reload()` on a disposed frame now returns an aborted `AbortSignal` immediately without mutating `frame.src`, dispatching `reloadStart`/`reloadComplete` events, or invoking `resolveFrame()`.
  - Synchronous `reload()` or `dispose()` calls triggered inside `abort`, `reloadStart`, or commit listeners no longer allow an older or disposed reload to overwrite a newer reload, leave stale inherited reload state behind, dispatch `reloadComplete` after disposal, or call `resolveFrame()` with an already-aborted signal.
  - Switching a client `<Frame>` to a new `src` while an ancestor reload is inherited now settles the superseded inherited reload cleanly instead of leaving it active, and pre-aborted ancestor reloads no longer eagerly flip off-screen lazy frames out of their pending state.

- Fix client-side navigation interception edge cases in `run()` and `navigate()`: ([#12536](https://github.com/remix-run/remix/pull/12536))
  - Completed navigations now keep a non-aborted `AbortSignal` on their `rmx:navigation` `event.finished` promise even when a follow-up navigation starts immediately from `navigatesuccess` or `window.navigation.navigate().finished`.
  - Server redirects to `#hash` destinations (both same-path `/target` → `/target#section` and cross-path `/a` → `/b#section`) are no longer bypassed by same-document hash-change handling, preserve fragment scrolling under default scroll behavior while honoring `resetScroll: 'manual'`, resolve `rmx:navigation` `event.finished` with an aborted signal without unhandled `committed` rejections when prevented or aborted, and preserve non-abort redirect handler rejections.
  - `defaultPrevented` navigate events and `downloadRequest` link clicks now return immediately before aborting active `FrameCommit` animations, updating scroll snapshots, or calling `event.intercept()`.
  - `navigate()`, legacy `data-rmx-history="replace"` replay (on engines without precommit redirect support), and failed `event.intercept()` calls no longer leak unhandled `committed` rejections or corrupt active navigation state.

- Fix three prefetch edge cases around link mutations, late-mounting named frames, and nested frame traversals: ([#12552](https://github.com/remix-run/remix/pull/12552))
  - Pressing an intent-prefetched link whose destination (`href`, `data-rmx-src`, or `data-rmx-target`) changed while hovered or focused—or whose link became eligible after the initial intent delay—now prefetches the updated destination instead of skipping it as already prefetched.
  - Visible `data-rmx-prefetch="viewport"` links targeting a named `<Frame>` now re-observe and prefetch when that frame registers after initial load, and in-flight anchor prefetches targeting a named frame are cancelled if the frame unmounts.
  - Nested frame traversals in `defaultPrefetch()` no longer rejoin an unrelated later fetch for a frame already visited and completed in the same traversal.

- Fix `<foreignObject>` being created in the HTML namespace in the browser, which left everything inside it unrendered. The element itself is now created as an SVG element and only its children switch to the HTML namespace, matching server rendering. Hydrating server-rendered `<foreignObject>` markup also adopts the existing element instead of reporting a tag mismatch. ([#12456](https://github.com/remix-run/remix/pull/12456))

- Custom `createMixin()` mixins allocate less memory and handle edge cases more reliably, with no changes to app code. ([#12532](https://github.com/remix-run/remix/pull/12532))
  - Host mixin runtimes now use a prototype-backed class with lazy handle properties, monomorphic lifecycle event subclasses, and a lightweight plain-JS lifecycle event dispatcher instead of allocating per-host closure bags, `Set` instances, and native DOM `EventTarget`/`Event` wrappers, and batch commit-phase `insert`, `reclaimed`, slot replacement, and `teardown` callbacks per scheduler instead of allocating a closure and array per host.
  - Mounting many elements with one mixin uses less memory. A single listener for an event such as `insert` or `remove` needs no extra bookkeeping until you add another listener or use options.
  - Single-mixin hosts returning a passthrough or plain element patch now skip intermediate descriptor arrays and redundant prop copies, concurrent `handle.update()` calls before flush coalesce into a single scheduled update on both components and mixin hosts, and `patchHostProps` fast-paths `data-*`, `aria-*`, `role`, `tabindex`, and `id` string attributes directly to `setAttribute`/`removeAttribute`.
  - Reclaimed hosts now refresh their ancestor context lookup when moved under a new provider, setup failures clean up active slot state and abort signals cleanly, pre-aborted listener signals no longer flip lifecycle tracking flags, and queued `handle.update()` calls are skipped once a host begins removal.

- Default prefetching no longer creates hints for `<script src>` elements found in destination HTML. A frame navigation never loads scripts from the HTML it fetches, so those downloads went unused and competed with the stylesheets and client entry modules the navigation does load. Stylesheets, `modulepreload` links (including the ones Remix emits for client entries), and declared preloads are still prefetched. To prefetch a script that the destination loads another way, declare it in the destination HTML with `<link rel="modulepreload" href="…">` for a module or `<link rel="preload" as="script" href="…">` for a classic script. A `processFrame` hook can also select script elements from `fragment`. `ProcessFrameContext.assets` no longer includes script elements. ([#12557](https://github.com/remix-run/remix/pull/12557))

## v1.4.0

### Minor Changes

- Added the `Portal` component for rendering children into the document body or a custom container. In server-rendered apps, portals must be nested within a client entry to render their content. Standalone `createRoot()` apps that don't use `Portal` or `Frame` don't download its renderer. ([#12344](https://github.com/remix-run/remix/pull/12344))

### Patch Changes

- Fix components nested inside `clientEntry()` props being unable to read context from a provider in the same props or from `handle.context.set()` on the client entry itself during server rendering. Consumers nested inside host elements, fragments, frames, portals, or arrays within client entry props previously received `undefined` from `handle.context.get()`, which could throw or serialize mismatched hydration props. ([#12487](https://github.com/remix-run/remix/pull/12487))

- The browser runtime is smaller and does less work, with no changes to app code. In our measurements, a minimal `createRoot()` app is about 40% smaller minified and gzipped, an app that also uses `on()` and `css()` is about 20% smaller, and an app that hydrates with `run()` is about 10% smaller. Apps served as unbundled ESM by `remix/assets` also make fewer module requests. ([#12398](https://github.com/remix-run/remix/pull/12398))
  - Standalone `createRoot()` apps only load the code for the features they import. Stylesheet management and class-name generation load with `css()`, the mixin engine loads with `createMixin()`, and CSP nonce tracking and the frame runtime load only with `Frame` or `run()`.
  - Standalone calls to `navigate()`, `updateUrl()`, `defaultPrefetch()`, and `spaResponse`, and components that use the `link()` mixin, no longer load the frame renderer.
  - Updates to lists that mix keyed and unkeyed children skip repeated searches for child types with no match, and appending keyed children skips a pass over the old children.
  - Frame updates that reorder client entries or nested frames no longer search the same sibling list for each entry, and frame responses that add import map entries no longer copy the mappings the page already installed.
  - Hydration finds frames and client entries in one pass and only waits on DOM branches that contain frames.
  - Focus, text selection, and scroll positions are only saved and restored when moving an element drops focus, instead of on every update.

- Fix `css()` dropping descriptor and definition at-rules such as `@property`, `@font-face`, `@counter-style`, `@font-palette-values`, `@page`, and `@position-try` by emitting them before the generated class instead of nesting the class selector inside them. Conditional and scoping rules (`@media`, `@supports`, `@container`, `@layer`, `@scope`, `@starting-style`) still wrap the class. ([#12458](https://github.com/remix-run/remix/pull/12458))

- Fix `css()` emitting nested selector keys that do not start with `&`, `@`, `:`, `.`, or `[` (such as `h2` or `'ul:hover &'`) as invalid `[object Object]` declarations instead of nested rules. ([#12474](https://github.com/remix-run/remix/pull/12474))

- Fix a boolean attribute given an empty string, such as `disabled: ""` from an untyped attribute object, being removed at hydration. The server rendered `disabled=""`, but the browser set the `disabled` property to `""`, which is false, so a control disabled in the server HTML became enabled without a warning. ([#12385](https://github.com/remix-run/remix/pull/12385))

- Fix an element rendering at the end of its parent when it replaces a hydrated empty string, such as `{text && <p>{text}</p>}` after `text` changes from `''`. The server renders nothing for an empty string, so hydration had appended the empty text node after the parent's other children, and the new element took that position. ([#12348](https://github.com/remix-run/remix/pull/12348))

- Preserve the form data and submit button of intercepted form submissions in Firefox, including when the submit button is removed before the navigation event, so frame navigations receive the submitter's overrides and the native form data. ([#12391](https://github.com/remix-run/remix/pull/12391))

- Fix a frame that is still waiting for its preloads staying on its server HTML when a sibling frame finishes hydrating first. ([#12410](https://github.com/remix-run/remix/pull/12410))

- Fix a retried frame response appending an import map again after the browser had already installed it. When a later import map in the same response failed to install, Remix discarded its record of the maps that succeeded. ([#12411](https://github.com/remix-run/remix/pull/12411))

- Preserve the submit button's name and value in a frame POST when the button is disabled after the browser collects the form data. ([#12388](https://github.com/remix-run/remix/pull/12388))

- Preserve input focus and selection when a frame reload reorders surviving client entries or nested frames. ([#12461](https://github.com/remix-run/remix/pull/12461))

- Show streamed child frame content as soon as its template arrives, even when the opening `<template>` tag is split across two network chunks. Previously the content could wait until the parent response finished. ([#12407](https://github.com/remix-run/remix/pull/12407))

- Client hydration and rendering are faster, with no changes to app code. In our 4x CPU-throttled Chromium benchmarks, hydration is 2.1x–2.8x faster (table hydration 27.6 ms → 13.3 ms total, dashboard hydration 24.2 ms → 8.6 ms total) and client list and dashboard updates do 15%–30% less scripting work. ([#12465](https://github.com/remix-run/remix/pull/12465))
  - Hydrating matched server-rendered elements skips redundant DOM attribute and inline `style` writes (avoiding unnecessary style recalculation) while still patching mismatched attributes, styles, and property-only props.
  - All-primitive interpolated text children consolidate into a single text node so hydration adopts the server text node without calling `splitText()`.
  - `jsx()`, host reconciliation, and child diffing allocate fewer objects and avoid unnecessary DOM `instanceof` checks and ancestor `<select>` traversals.

- Send the page being left as the `Referer` of a client navigation's request. Previously the request carried its own destination as the `Referer`, because the Navigation API commits the destination URL before Remix fetches it. A server that redirects back after a form post, such as a cart endpoint that returns to the referring page, redirected to the form's action instead. ([#12384](https://github.com/remix-run/remix/pull/12384))

  Nested frame loads keep the document's default referrer. Links with an explicit `referrerpolicy`, and links or forms with `rel="noreferrer"`, now use native document navigation so the browser enforces their referrer restrictions, and these links are no longer prefetched.

- Fix `clientEntry()` components passed as props or children to another `clientEntry()` failing to hydrate. Previously, serializing the outer entry's props rendered the nested entry into static markup and dropped its client mixins; nested entries now hydrate as independent client boundaries, keep their state and event handlers across outer updates and frame reloads, and load dynamically when rendered later on the client (such as inside closed dialogs or portals). ([#12233](https://github.com/remix-run/remix/pull/12233))

- Rendering and hydration fixes: ([#12441](https://github.com/remix-run/remix/pull/12441))
  - A mixin can read its own `handle.signal` in `beforeUpdate` and `commit` listeners when its component schedules an update.
  - A client entry whose loader throws synchronously can load again on a later render instead of staying failed.
  - A keyed element that returns during its exit animation reuses its existing mixins without running setup again and picks up changes to its `innerHTML`.
  - Range roots created with `createRangeRoot()` keep hydration inside their boundaries when a server-rendered tag differs from the client tag or text spans several DOM nodes. Content outside the range is no longer changed or removed when the root is disposed.

- Server rendering with `renderToString()` and `renderToStream()` is faster and uses less memory, with no changes to app code. In our measurements on Node 24, `renderToString()` throughput improves 2.4x–6.7x across representative page, table, dashboard, deep component tree, and escaping-heavy benchmarks, and `renderToStream()` improves 1.1x–5.4x. ([#12454](https://github.com/remix-run/remix/pull/12454))
  - `renderToString()` renders directly to an HTML string without going through a `ReadableStream` or UTF-8 encode/decode round-trip.
  - Large component trees, inline `style` objects, `class`/`className` attributes, and HTML escaping allocate less per render while producing identical HTML output.

- Keep focus, iframe documents, running CSS animations, and open dialogs and popovers intact when keyed rendering or a frame reload reorders elements, in browsers that support `moveBefore()`. Custom elements that define `connectedMoveCallback()` receive it for these moves instead of `disconnectedCallback()` and `connectedCallback()`. Other browsers keep using `insertBefore()` and restore focus and selection after the move. ([#12416](https://github.com/remix-run/remix/pull/12416))

- SVG `xlinkHref` and `xlink:href` props now render as the SVG2 `href` attribute on the server and in the browser, so `<use xlinkHref="#icon-star" />` renders `<use href="#icon-star">` instead of `<use xlink:href="#icon-star">`. All supported browsers resolve `href` on SVG elements. Other xlink props, such as `xlinkTitle`, still render with the `xlink:` prefix. Update any CSS selectors, tests, or scripts that look for `xlink:href` in rendered SVG. ([#12441](https://github.com/remix-run/remix/pull/12441))

- Skip allocating an `AbortController` and registering request abort listeners in `renderToStream()` when a tree finishes synchronously without streaming frames or async client entries, return an empty stream immediately for pre-aborted signals, and resolve synchronous `resolveClientEntry` results without extra promise wrapping. ([#12463](https://github.com/remix-run/remix/pull/12463))

- Improve Back and Forward scroll restoration in Safari and Firefox when the destination takes time to load, while honoring manual restoration and visitor input during navigation. Positions saved after completed visits are restored once the destination renders. Entries left during an interrupted, failed, or superseded navigation fall back to browser restoration until a later navigation completes, so an older saved position does not override the browser. ([#12295](https://github.com/remix-run/remix/pull/12295))

- Preserve typed text and checkbox changes when an input renders again with `value={undefined}` or `checked={undefined}`. ([#12405](https://github.com/remix-run/remix/pull/12405))

## v1.3.0

### Minor Changes

- Customize frame requests and rendering with `defaultResolveFrame` and its `{ fetch, commit }` overrides ([#12249](https://github.com/remix-run/remix/pull/12249))
  - Previously, adding a custom `resolveFrame` required you to take _full_ control and re-implement core logic from the default `resolveFrame` implementation
  - `defaultResolveFrame` provides the internal default implementation with targeted `fetch` and `commit` hooks
  - `fetch` allows you to override just the `fetch` call for the frame (set custom fetch options/headers, implement an in-memory cache, etc.)
  - `commit` allows you to control the DOM update (trigger a view transition, etc.)
  - `resolveFrame` now receives `options.navigationType` and `options.from` describing the original navigation for navigation-driven frame reloads, allowing you to differentiate navigation versus imperative `frame.reload()` calls
  - See [Resolving Frames](https://github.com/remix-run/remix/tree/main/packages/component#resolving-frames) for more information and the [record store demo](https://github.com/remix-run/remix/tree/main/demos/record-store#frames) for examples

- Follow navigations with the typed `rmx:navigation` event to show pending or optimistic UI. See [following a navigation](https://github.com/remix-run/remix/tree/main/packages/component#following-a-navigation) for details. ([#12183](https://github.com/remix-run/remix/pull/12183))

  ```tsx
  // Inside a hydrated component:
  <button
    type="submit"
    mix={on('rmx:navigation', async (event, signal) => {
      saving = true
      handle.update()
      await event.finished.catch(console.error)
      if (signal.aborted) return
      saving = false
      handle.update()
    })}
  >
    {saving ? 'Saving…' : 'Save'}
  </button>
  ```

- Defer below-the-fold frame requests with `<Frame loading="lazy" fallback={<p>Loading…</p>} />` ([#12229](https://github.com/remix-run/remix/pull/12229))
  - The server renders only the fallback, and the browser loads the frame when it approaches the viewport
  - The fallback must be a DOM element to drive the intersection observer; the frame will default to eager loading without a valid fallback element

- Enhance the frame `reloadStart` event with `src`, `method`, `encType`, `formData`, `element`, `submitter`, and `finished` fields for pending and optimistic UI. See [following a reload](https://github.com/remix-run/remix/tree/main/packages/component#following-a-reload) for details. ([#12183](https://github.com/remix-run/remix/pull/12183))

- Multiple selects accept arrays in `value` and `defaultValue`. Use `value={[]}` to clear the current selection, or `defaultValue={[]}` to initialize a select with no selections. ([#12204](https://github.com/remix-run/remix/pull/12204))

- Pass a DOM anchor element to `prefetch()` to use its navigation source and frame target and expose it to custom hooks ([#12277](https://github.com/remix-run/remix/pull/12277))

- Customize prefetching with `defaultPrefetch` and its `{ fetch, processFrame }` overrides ([#12277](https://github.com/remix-run/remix/pull/12277))
  - Previously, adding a custom `prefetch` required you to take _full_ control and re-implement core logic from the default `prefetch` implementation
  - `defaultPrefetch` provides the internal default implementation with targeted `fetch` and `processFrame` hooks
  - `fetch` allows you to override just the `fetch` call for the prefetched frame (set custom fetch options/headers, implement an in-memory cache, etc.)
  - `processFrame` allows you to control subsequent asset prefetching - allowing Remix to discover, but you own control of what gets prefetched and in what order (includes scripts, stylesheets, images, and even nested frames based on their `fallback`/`loading` behaviors)
  - The incoming frame `fragment` allows you to query the inert DOM of the prefetched frame to discover additional assets and implement your own custom prefetching behaviors
  - See [Prefetching](https://github.com/remix-run/remix/blob/main/packages/component/README.md#prefetching) for usage

- Reflect locally rendered state in the URL with `updateUrl(href, options?)`, without fetching, rendering, or changing scroll and focus: ([#12110](https://github.com/remix-run/remix/pull/12110))

  ```ts
  import { updateUrl } from 'remix/component'

  let signal = await updateUrl('/products/shirt?color=blue')
  await updateUrl('/products/shirt?color=red', { history: 'push' })
  ```

### Patch Changes

- Fix `clientEntry()` failing with "Type instantiation is excessively deep and possibly infinite" when a component's props include a `SerializableObject` (or another `SerializableValue` type) alongside a prop that is serializable but not assignable to `SerializableObject`, such as a `FormSubmission` from `@remix-run/data-schema/experimental/form` with its readonly arrays and records. ([#12219](https://github.com/remix-run/remix/pull/12219))

- The browser runtime loads fewer modules, with no behavior changes. Pages that hydrate with `run()` load 23 component modules instead of 35. Apps that only use `createRoot()` or `createRangeRoot()` load 16 instead of 23 and about 6% less gzipped code, and code that only uses `clientEntry`, `css`, `on` and `ref` loads 9 instead of 13 and about 19% less. `updateUrl()` and `spaResponse` now load only in apps that import them. ([#12314](https://github.com/remix-run/remix/pull/12314))

- Fix a client-rendered `<Frame>` remounting with its `fallback` when its `src` changed after its content appeared but while frames or client entries inside it were still loading. Once a frame's content is visible, changing `src` now always reloads the frame in place, keeping the current content until the new source resolves. ([#12274](https://github.com/remix-run/remix/pull/12274))

- Fix server-rendered `<Frame>` content corrupting multibyte characters when `resolveFrame` returns a stream whose chunks split a UTF-8 character. The first renderable chunk was decoded twice, and a character cut off at the end of that chunk, or starting in an earlier whitespace-only chunk, was replaced with `U+FFFD`. Whitespace-only chunks before the first renderable chunk are also no longer dropped. ([#12300](https://github.com/remix-run/remix/pull/12300))

- Pending viewport prefetches pause while the document is hidden and resume with fresh visibility and eligibility checks when it becomes visible. Intent and imperative triggers keep their existing timing. ([#12286](https://github.com/remix-run/remix/pull/12286))

  Default prefetching waits for idle time before parsing downloaded HTML and discovering assets. The idle callback has a one-second timeout so busy pages can still make progress; browsers without idle callbacks yield through a timer. Runtime disposal cancels pending viewport work and HTML discovery.

- Fix focus moving to `<body>` when a frame navigation fails, such as a form submission whose response is a 5xx page. The page stays as it was, so focus now stays where the visitor left it. Navigations that succeed still reset focus unless they opt out with `data-rmx-reset-focus="manual"` or `resetFocus: 'manual'`. ([#12208](https://github.com/remix-run/remix/pull/12208))

- Keep text typed and checkboxes or radios toggled before a form control hydrates. Hydration used to overwrite those edits with the server-rendered `value` or `checked`, so text typed into a field that streamed in with a frame was lost if its client entry hydrated a moment later. The edit is now kept and replayed as `input` and `change` events once the control's handlers are attached, so app state such as a live search query catches up with what the user sees. ([#12294](https://github.com/remix-run/remix/pull/12294))

  Replayed events are dispatched by the runtime, so `event.isTrusted` is `false`, and handlers run at hydration time rather than in response to a new user action. A handler that submits a form, saves a draft, or starts a request does so as soon as the control hydrates. Values the browser restores into a form, such as Firefox restoring fields on reload or a back/forward navigation that isn't served from the back/forward cache, count as edits too: they are now kept and replayed instead of being reset to the server-rendered values. Add `autocomplete="off"` to a control to opt it out of browser form restoration.

- Fix list updates that put DOM in the wrong place, removed siblings, or threw: ([#12303](https://github.com/remix-run/remix/pull/12303))
  - A keyed `<Fragment>` that gains children now inserts them inside the fragment. Before, they were appended after the fragment's later siblings, at the end of the list.
  - A component that switches from rendering `null` to rendering DOM is now placed correctly when siblings move in the same update, including when it is nested inside a `<Fragment>`. Before, its DOM could land inside another sibling's fragment. If a sibling after it was removed in the same update, `insertBefore` threw `NotFoundError` and the list was left half-updated.
  - A `<Fragment>` at the end of its parent that loses all its children no longer clears the siblings rendered before it.

- Insert new keyed children once, directly at their final position. Before, a keyed list that gained children while other children kept their places (for example, restoring filtered-out rows) appended each new child to the end of the list and then moved it into place. Custom elements in those rows ran `connectedCallback`, `disconnectedCallback`, and `connectedCallback` again. ([#12301](https://github.com/remix-run/remix/pull/12301))

- Mixins that listen for `beforeUpdate` or `commit`, such as `animateLayout()` from `@remix-run/ui`, no longer get quadratically slower as more elements use them. Mounting or removing one used to scan every other mounted mixin with a phase listener, so rendering 20,000 such elements took about 1.4 seconds in Chromium. It now takes about 220 ms and grows linearly with the element count. ([#12308](https://github.com/remix-run/remix/pull/12308))

- Avoid starting a stale frame reload when a `currententrychange` listener starts another navigation while Remix updates the current history entry state. ([#12248](https://github.com/remix-run/remix/pull/12248))

- Keep inherited frame reloads in one lifecycle, without extra `reloadStart` events or `reloadComplete` before rendering finishes. Replaying cached HTML with unchanged frame markers now completes descendant reloads after their content renders. Report streamed child render failures, preserve initial streams on cancellation, and preserve reloads started by synchronous completion or abort listeners. ([#12200](https://github.com/remix-run/remix/pull/12200))

- `createScheduler()` no longer accepts a third `styles` argument. The argument was never used: each root takes its style manager from its frame context, so passing one had no effect. Runtime behavior is unchanged, but TypeScript projects that pass three arguments now get a type error ("Expected 2 arguments, but got 3"). Remove the argument to fix it: ([#12310](https://github.com/remix-run/remix/pull/12310))

  ```diff
  - let scheduler = createScheduler(document, errorTarget, styleManager)
  + let scheduler = createScheduler(document, errorTarget)
  ```

- Fix a link click, form submission or `navigate()` call that interrupts a navigation before its page renders leaving a history entry for the page that never rendered. The new navigation now replaces that entry, so Back returns to the page the visitor saw, including when a `currententrychange` listener starts it before rendering begins. Links and GET forms with `data-rmx-history="replace"` also replace the entry before their navigation commits in browsers that support it, as POST forms already did, instead of cancelling the navigation and starting a replacement. ([#12240](https://github.com/remix-run/remix/pull/12240))

- Fix Safari restoring the wrong scroll position on a back or forward navigation whose frames render without waiting on the network, for example when `resolveFrame` returns content that is already available. Safari applied the scroll position of the page being left, usually the top, instead of the position saved for the destination. Remix now restores scroll once Safari has moved its history to the destination entry. ([#12274](https://github.com/remix-run/remix/pull/12274))

- Align `<select>` initialization across server rendering, client mounting, and hydration with explicit precedence: `value`, then initial `defaultValue`, then option `selected`. This resolves previously ambiguous combinations of select and option selection props. ([#12204](https://github.com/remix-run/remix/pull/12204))

- Add a 150ms scroll delay to viewport-driven prefetching, to avoid unnecessary prefetches during scrolls through a list of prefetch-eligible links. Links the visitor stops on are prefetched as before, and links that enter the viewport without a scroll, such as on page load, still prefetch right away. ([#12256](https://github.com/remix-run/remix/pull/12256))

## v1.2.0

### Minor Changes

- Render under a nonce-based Content Security Policy with the `nonce` option on `renderToStream()` and `renderToString()`. Generated import maps, module preloads, and CSS mixin styles receive the nonce; explicitly authored `<ImportMap>` nonces are preserved. ([#12098](https://github.com/remix-run/remix/pull/12098))

  ```diff
  +let nonce = crypto.getRandomValues(new Uint8Array(16)).toBase64()
  +
   let stream = renderToStream(<App />, {
     frameSrc: request.url,
     signal: request.signal,
  +  nonce,
   })
  ```

  Client navigation preserves the document nonce across frame and island updates. See [CSP integration](https://github.com/remix-run/remix/tree/main/packages/component/src/server#content-security-policy) for nested rendering and custom resolver setup.

### Patch Changes

- Fix plain data in `clientEntry` props being treated as JSX elements, frames, fragments, or `css()` mixins during hydration when it contains keys Remix uses for serialization, such as `$rmx` or `$rmxMixin`. These objects now reach the client entry unchanged at any nesting level, including the top-level props object. Own `__proto__` properties are kept as data instead of changing the object's prototype. ([#12151](https://github.com/remix-run/remix/pull/12151))

  Only elements created with JSX or `createElement()` now render. Objects built by hand or parsed from JSON with the same shape as an element, such as `{ $rmx: true, type: 'div', props: { innerHTML } }`, are no longer rendered as elements and throw `Invalid child node` when passed as children. This keeps data from a database or API from injecting markup. Spread copies of elements, such as `{ ...element }`, still render.

- Apps that render with `createRoot()` or `createRangeRoot()` and never use `<Frame>` no longer load the frame runtime, which includes frame streaming, DOM diffing for frame reloads, and import map handling. Their component runtime is about 40% smaller. The frame runtime still loads when an app imports `Frame` or calls `run()`, and frames behave as before. ([#12161](https://github.com/remix-run/remix/pull/12161))

- Fix `css()` applying the wrong styles when two style objects contain the same properties in a different order. Generated classes ignored key order, so `css({ marginTop: '5px', margin: 0 })` could reuse the class generated for `css({ margin: 0, marginTop: '5px' })` and render a 5px top margin instead of 0. Each order now gets its own class with its declarations in the order written. ([#12176](https://github.com/remix-run/remix/pull/12176))

  Generated classes also no longer depend on the default locale. Style keys were sorted with locale-aware comparison, so a browser using a locale like Estonian, which sorts `z` before `t`, could generate a different class than the server for styles like `{ top: 0, zIndex: 1 }` and insert a duplicate rule at a different position in the cascade during hydration.

  Generated `rmxc-*` class names change with this release, so update any tests or selectors that hard-code them.

- `css()` is faster. In a benchmark of 200 product cards with eight `css()` styles each, rerenders take about 50% less time, first renders about 20% less, and server rendering about 27% less. ([#12176](https://github.com/remix-run/remix/pull/12176))
  - A style that was already generated is looked up by its contents instead of being hashed again.
  - Elements no longer create `beforeUpdate` and `commit` events when none of their mixins listen for them. This also speeds up other mixins that don't listen, such as `attrs()` and `link()`.

- Preserve literal doctype-looking text in scripts, styles, textareas, attributes, and comments when parsing frame HTML in the browser, including full-document reloads and streamed frame templates. ([#12107](https://github.com/remix-run/remix/pull/12107))

- Fix flashes of unstyled content during client navigation when page-specific `<head>` links are added or removed ahead of keyed stylesheets. DOM diffs now move only the elements whose order changed, so keyed elements that keep their order, such as `<link data-rmx-key rel="stylesheet">` or keyed iframes, are no longer detached and re-inserted. Sibling reordering respects `data-rmx-preserve-dom`, keeping preserved elements connected while moving other siblings around them. Unkeyed `<link>` elements are also no longer repurposed for a link with a different `rel` or `href`, which could turn a `modulepreload` into an `alternate` link or swap the stylesheet an existing link loads ([#12064](https://github.com/remix-run/remix/issues/12064)). ([#12128](https://github.com/remix-run/remix/pull/12128))

- Keep keyed `<head>` stylesheets in place on the first client navigation of a server-rendered document. The server renders the managed import map as the first child of `<head>`, and the head diff used to move every other head node in front of it. Moving a `<link rel="stylesheet">` made the browser drop and reload it, which caused a flash of unstyled content. ([#12127](https://github.com/remix-run/remix/pull/12127))

- Fix Safari restoring a shorter scroll position than the visitor left on a back or forward navigation. Safari restored the position against the page as it was before the restored content rendered, so a page taller than the one the visitor came back from scrolled only as far as that one allowed. ([#12162](https://github.com/remix-run/remix/pull/12162))

- Fix hydration of `clientEntry` components whose props contain JSX elements styled with `css()`. Hydration used to fail with `Framework invariant: Invalid mix prop`, and the client entry never became interactive. `css()` mixins in client entry props, including arrays like `mix={[css(base), css(active)]}`, now reach the browser with their styles, and content from those props that the server didn't render is styled when the client entry renders it later. Styles with `undefined` properties keep the same generated classes and cascade order through hydration. ([#12125](https://github.com/remix-run/remix/pull/12125))

  Other mixins, such as `on()`, `ref()`, and custom mixins from `createMixin()`, are not supported in serialized client entry props. When a client entry renders an element from its props that uses one, it now reports an error explaining that only `css()` mixins can be serialized and that those elements should be rendered inside the client entry instead, rather than failing with `Invalid mix prop`.

- The browser runtime is about 10% smaller when minified, with no behavior changes. Duplicated logic is merged, dead code is removed, and small internal modules are folded into their owners so the asset server serves fewer modules. ([#12192](https://github.com/remix-run/remix/pull/12192))

- Boolean `aria-*` and `data-*` values now render the same way on the server and in the browser. Server rendering previously dropped them: `<a aria-current={true} aria-hidden={false}>` rendered as `<a aria-current>`, which assistive technology reads as `aria-current="false"`. They now render as `"true"` and `"false"`. `data-rmx-document` and `data-rmx-preserve-dom` are the exception: `true` renders an empty attribute and `false` omits it. Previously the browser rendered `false` as `"false"`, which still turned document navigation or DOM preservation on. ([#12152](https://github.com/remix-run/remix/pull/12152))

  MathML boolean attributes such as `displaystyle`, `stretchy`, and `largeop` now render as `"true"` and `"false"` on the server and in the browser, preserving their layout behavior during hydration and updates.

- Fix how `css()` and the `style` prop serialize property names and numeric values. Previously `css({ WebkitLineClamp: 4 })` rendered the invalid `-webkit-line-clamp: 4px`, and the `webkitLineClamp` key suggested by the DOM types rendered `webkit-line-clamp`, which browsers ignore. ([#12121](https://github.com/remix-run/remix/pull/12121))
  - Numeric values stay unitless wherever the supported CSS grammar accepts a bare number, including vendor-prefixed forms, mask borders, hyphenation limits, `shapeImageThreshold`, `readingOrder`, and numeric shorthands such as `animation` and `borderImage`. The list covers current and draft grammars as well as legacy properties; browser support still depends on the property.
  - Vendor-prefixed camelCase keys get their leading dash, so `webkitLineClamp` and `msFlex` render as `-webkit-line-clamp` and `-ms-flex`.
  - Custom property names keep their casing, so `'--gapSize'` renders as `--gapSize` instead of `--gap-size`.
  - `css()` drops `NaN` and `Infinity` values instead of rendering `NaNpx` or `Infinitypx`, matching the `style` prop.

  **Behavior change:** these fixes change some existing output. Apps that relied on the old output need to update:
  - Custom property names written in camelCase are no longer converted to kebab case. If a stylesheet or `var()` reads the kebab-case name, write the property the way you reference it:

    ```diff
    -css({ '--gapSize': '8px', gap: 'var(--gap-size)' })
    +css({ '--gap-size': '8px', gap: 'var(--gap-size)' })
    ```

  - `css()` adds `px` to plain numbers, but it also added it to `flex`, where a number means a grow factor. `flex: 2` rendered as `flex: 2px`, which grows like `flex: 1` with a `2px` basis, so numbers other than `1` had no effect on growth. `flex` numbers are now grow factors, and `flex: 1` renders `1 1 0%` instead of `1 1 1px`.
  - `tabSize: 4` now means four spaces instead of `4px`. Numbers for `borderImageWidth`, `borderImageOutset`, `maskBorderWidth`, and `maskBorderOutset` multiply the border width instead of being pixels; the WebKit mask-box-image aliases follow the same convention.
  - Numeric shorthands select their unitless meaning: `animation: 2` sets two iterations, and `borderImage: 2` / `maskBorder: 2` set the slice. Use strings with units for durations and angles, such as `'200ms'` and `'45deg'`.
  - To request pixels explicitly, use a string:

    ```diff
    -css({ tabSize: 4, borderImageWidth: 2 })
    +css({ tabSize: '4px', borderImageWidth: '2px' })
    ```

## v1.1.0

### Minor Changes

- Mixins that only add browser behavior can skip server rendering with `createMixin(setup, { ssr: false })`. The server skips their setup and render functions, including when another mixin returns them. The browser still initializes them during hydration and later renders. Server rendering remains enabled by default. ([#12019](https://github.com/remix-run/remix/pull/12019))

  ```tsx
  import { createMixin } from 'remix/component'

  const focusOnInsert = createMixin<HTMLElement>(
    (handle) => {
      handle.addEventListener('insert', ({ node }) => node.focus())
    },
    { ssr: false },
  )
  ```

  Use this option only when the mixin does not contribute to the server HTML. The built-in `on` and `ref` mixins now use it. `MixinOptions` is exported for typed options.

- `frame.reload()` accepts options to reload a different source or submit data to the frame without changing browser history. Pass `src` to reload another source in one call instead of assigning `frame.src` first, and pass `method`, `encType`, and `body` to send `FormData` through the frame resolver and render its response. ([#11938](https://github.com/remix-run/remix/pull/11938))

  ```tsx
  let body = new FormData()
  body.set('displayName', 'Ada')
  await handle.frames.get('account')?.reload({ src: '/account/edit', method: 'post', body })
  ```

  Like `<form>`, the method defaults to GET, which puts the `FormData` fields in the source's query string. POST defaults to URL encoding, and `encType` selects `multipart/form-data` or `text/plain`. See [Reload requests](https://github.com/remix-run/remix/blob/main/packages/component/docs/frames.md#reload-requests) for details.

- Prefetch frame content with `data-rmx-prefetch="intent"` on hover, focus, or press; `data-rmx-prefetch="viewport"` on viewport entry; or `prefetch(src, options?)` from a script. Named-frame links honor `data-rmx-target` and `data-rmx-src`; imperative calls accept `{ target }`. Automatic link prefetching respects Save-Data and skips `slow-2g`/`2g` connections. ([#12004](https://github.com/remix-run/remix/pull/12004))

  The default discovers JavaScript, CSS, and explicit image and font preloads from destination HTML, using asset prefetch hints and the browser HTTP cache. Customize loading with `run({ prefetch })`. See the [prefetching guide](https://github.com/remix-run/remix/blob/main/packages/component/docs/frames.md#prefetching) for usage and caching details.

- Disable automatic focus resets during intercepted navigation with `data-rmx-reset-focus="manual"` on links, forms, or submit buttons, or with `resetFocus: 'manual'` in `navigate()` and `link()`. ([#11939](https://github.com/remix-run/remix/pull/11939))

  Scroll and focus controls accept the Navigation API values `"after-transition"` (the default) and `"manual"`. Use the same values for `resetScroll` and `resetFocus` options and `data-rmx-reset-scroll` and `data-rmx-reset-focus` attributes. Existing boolean options and `"true"` / `"false"` attributes remain supported: `true` corresponds to `"after-transition"` and `false` to `"manual"`.

### Patch Changes

- Fix frame navigation for forms whose submit button is removed immediately after submission, including buttons reused across forms while an earlier submission is still pending. Preserve the original POST data across additional `FormData` snapshots and keep later canceled submissions on the same or another form from replacing the pending navigation. ([#11987](https://github.com/remix-run/remix/pull/11987))

- Fix server rendering so components rendered after a nested component subtree no longer reuse `handle.id` values from that subtree. ([#12016](https://github.com/remix-run/remix/pull/12016))

- Treat client entry `href` values as the same identity across HMR updates when they differ only by a cache-busting `t` timestamp query parameter. ([#11980](https://github.com/remix-run/remix/pull/11980))

- Include `unsafeHTML()` guidance in raw HTML prop errors (`innerHTML`, `srcDoc`, and `srcdoc`) and clarify that `outerHTML` is not supported on host elements. ([#11988](https://github.com/remix-run/remix/pull/11988))

- Preserve explicit and inferred generic component prop types in JSX, including components typed with partial handles. ([#11942](https://github.com/remix-run/remix/pull/11942))

- Fix unintended input blur when frame updates remove or replace sibling content, such as when a search returns no results or its query is cleared. ([#11939](https://github.com/remix-run/remix/pull/11939))

- Server rendering is about twice as fast and uses less memory, with unchanged HTML output. Rendering a 48-product listing page with `renderToString()` takes 244 µs instead of 513 µs compared to `@remix-run/component` 1.0.0 (Node.js 24.18 on an Apple M5 Pro, median of 5 fresh-process runs). Under sustained HTTP load on a 24-product store page, assembling each response with a single join lowers the server's resident memory after load from 793 MiB to 527 MiB (see #12016, #12018, and #12020). ([#12006](https://github.com/remix-run/remix/pull/12006))

  The renderer no longer creates a promise per static node, skips setup for browser-only mixins such as `on()`, and inserts head resources and hydration data in a single pass. Blocking frames still resolve before the first HTML chunk. Request abort listeners are now removed when rendering finishes, fails, or is canceled, so long-lived request signals no longer keep finished renders reachable.

- Fix `clientEntry` props that contain JSX fragments, including components that render fragments, so their content is no longer serialized as `null` and dropped once the entry re-renders on the client (see #12065). String and number `key`s on elements and fragments in `clientEntry` props are now preserved too, so reordering keyed content after hydration moves the existing DOM nodes instead of patching them in place. Other key types still can't round-trip through JSON, so they are omitted and those elements fall back to matching by position. ([#12067](https://github.com/remix-run/remix/pull/12067))

- Streamed `<Frame>` content no longer loses items when the browser receives its template in multiple network chunks during initial page loading. ([#11975](https://github.com/remix-run/remix/pull/11975))

- Fix back and forward navigations in Chromium that sometimes jumped down the page right after restoring the scroll position. Scroll anchoring now stays disabled until after the first paint following the navigation, instead of turning back on in the same frame the page shrinks to its restored height. ([#12009](https://github.com/remix-run/remix/pull/12009))

- Restore scroll position when navigating back or forward to a page that previously used `resetScroll: false` or `data-rmx-reset-scroll="false"`. ([#11989](https://github.com/remix-run/remix/pull/11989))

- Fix frame navigations in iOS Safari that could open the next page scrolled to the bottom after scrolling down the previous page. Safari restored the previous scroll position for several frames after the navigation reset it; Remix now undoes those restorations until shortly after the navigation finishes, the user interacts with the page, or another navigation starts. ([#12011](https://github.com/remix-run/remix/pull/12011))

## v1.0.0

### Major Changes

- First stable release.

  BREAKING CHANGE: The component runtime has moved from `@remix-run/ui` back to `@remix-run/component`.

  The package provides a component runtime with browser rendering and hydration, server rendering, JSX runtimes, testing helpers, styles, and general-purpose mixins.

  ```tsx
  import { createRoot, css, on } from '@remix-run/component'
  ```

  Applications using the `remix` package can access the same APIs from `remix/component` and its corresponding subpaths.

  For consumers upgrading from `@remix-run/component@0.7`, the `addEventListeners`, `keysEvents`, `pressEvents`, and `PressEvent` root exports are no longer available. Animation APIs are now imported from `@remix-run/ui/animation`:

  ```diff
  -import { animateEntrance, spring } from '@remix-run/component'
  +import { animateEntrance, spring } from '@remix-run/ui/animation'
  ```

## v0.8.0

### Minor Changes

- BREAKING CHANGE: The component runtime has moved from `@remix-run/ui` back to `@remix-run/component`.

  The package provides a component runtime with browser rendering and hydration, server rendering, JSX runtimes, testing helpers, styles, and general-purpose mixins.

  ```tsx
  import { createRoot, css, on } from '@remix-run/component'
  ```

  Applications using the `remix` package can access the same APIs from `remix/component` and its corresponding subpaths.

  For consumers upgrading from `@remix-run/component@0.7`, the `addEventListeners`, `keysEvents`, `pressEvents`, and `PressEvent` root exports are no longer available. Animation APIs are now imported from `@remix-run/ui/animation`:

  ```diff
  -import { animateEntrance, spring } from '@remix-run/component'
  +import { animateEntrance, spring } from '@remix-run/ui/animation'
  ```
