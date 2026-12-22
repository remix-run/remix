# `ui` CHANGELOG

This is the changelog for [`ui`](https://github.com/remix-run/remix/tree/main/packages/ui). It follows [semantic versioning](https://semver.org/).

## v0.16.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`component@1.5.1`](https://github.com/remix-run/remix/releases/tag/component@1.5.1)

## v0.16.0

### Minor Changes

- `anchor()` from `@remix-run/ui/anchor` now accepts `preferStablePlacement: true` to keep a floating surface on its resolved placement across updates while it still fits, flipping again only if that side overflows. This prevents resizing surfaces such as filtered suggestion lists from jumping back and forth across their anchor while open. Calling cleanup and running `anchor()` again starts from the requested `placement`. ([#12551](https://github.com/remix-run/remix/pull/12551))

  `@remix-run/ui/combobox` enables `preferStablePlacement` by default so filtering an open list near the bottom of the viewport no longer flips it back below the input.

  ```tsx
  import { anchor } from '@remix-run/ui/anchor'

  let cleanup = anchor(surface, input, {
    placement: 'bottom-start',
    preferStablePlacement: true,
  })
  ```

- Added `@remix-run/ui/autocomplete` with providers and mixins for free-text inputs with popup suggestions and consumer-owned filtering. ([#12524](https://github.com/remix-run/remix/pull/12524))

  Use `autocomplete.Context` with `onQueryChange(query, signal)` for synchronous or async search with automatic cancellation of superseded requests, alongside `autocomplete.input()`, `autocomplete.clear()`, `autocomplete.popover()`, `autocomplete.list()`, and `autocomplete.option()`.

- Added `@remix-run/ui/button` with the `button()` mixin for accessible button behavior on native `<button>` elements and other elements. ([#12482](https://github.com/remix-run/remix/pull/12482))

  `button()` detects the element type to apply the right semantics and keyboard activation automatically, adds `data-disabled` for consistent styling, and supports `focusableWhenDisabled` so disabled buttons can stay in the tab order and receive hover events (such as during loading states or alongside tooltips) while blocking interaction.

  ```tsx
  import { css, on } from 'remix/component'
  import { button } from '@remix-run/ui/button'

  function SaveButton() {
    return () => (
      <button
        disabled={pending}
        mix={[
          button({ focusableWhenDisabled: true }),
          on('click', save),
          css({ '&[data-disabled]': { opacity: 0.5 } }),
        ]}
      >
        {pending ? 'Saving…' : 'Save changes'}
      </button>
    )
  }
  ```

- Added `@remix-run/ui/tooltip` with providers and mixins for hover and focus tooltips. ([#12278](https://github.com/remix-run/remix/pull/12278))

  `tooltip.Context` and `tooltip.GroupContext` coordinate hover delays, immediate keyboard `:focus-visible` opening, warm group transitions, and dismiss handling across `tooltip.trigger()`, `tooltip.popup()`, and `tooltip.arrow()`.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`component@1.5.0`](https://github.com/remix-run/remix/releases/tag/component@1.5.0)

## v0.15.0

### Minor Changes

- BREAKING CHANGE: Popovers, menus, selects, and comboboxes now render ordinary DOM elements instead of native top-layer popovers. Use the matching Portal component to escape clipping ancestors, and wrap each popup surface in its matching context component, as shown below. The context is required for inline rendering too. ([#12170](https://github.com/remix-run/remix/pull/12170))

  Replace `:popover-open` styles with `[data-state="open"]`. Use `[data-open]` for styles that should remain during exit animations. Native `beforetoggle` and `toggle` events no longer fire.

  Place the surface context inside the Portal. Omit the Portal when the surface can remain inline.

  Popovers:

  ```diff
   import * as popover from '@remix-run/ui/popover'

   <popover.Context>
     <button mix={popover.anchor({ placement: 'bottom-start' })}>Open popover</button>
  -  <div mix={popover.surface({ open, onHide })}>Content</div>
  +  <popover.Portal>
  +    <popover.SurfaceContext>
  +      <div mix={popover.surface({ open, onHide })}>Content</div>
  +    </popover.SurfaceContext>
  +  </popover.Portal>
   </popover.Context>

   const surfaceStyle = css({
  -  '&:popover-open': { opacity: 1 },
  +  '&[data-state="open"]': { opacity: 1 },
   })
  ```

  Menus:

  ```diff
   import * as menu from '@remix-run/ui/menu'

   <menu.Context label="Menu">
     <button mix={menu.trigger()}>Open menu</button>
  -  <div mix={menu.popover()}>
  -    <div mix={menu.list()}>{/* Items */}</div>
  -  </div>
  +  <menu.Portal>
  +    <menu.PopoverContext>
  +      <div mix={menu.popover()}>
  +        <div mix={menu.list()}>{/* Items */}</div>
  +      </div>
  +    </menu.PopoverContext>
  +  </menu.Portal>
   </menu.Context>
  ```

  Selects no longer need a separate `popover.Context`. Replace it with `select.PopoverContext` around the popup surface:

  ```diff
  -import * as popover from '@remix-run/ui/popover'
   import * as select from '@remix-run/ui/select'

   <select.Context defaultLabel="Choose">
     <button mix={select.trigger()} />
  -  <popover.Context>
  -    <div mix={select.popover()}>
  -      <div mix={select.list()}>{/* Options */}</div>
  -    </div>
  -  </popover.Context>
  +  <select.Portal>
  +    <select.PopoverContext>
  +      <div mix={select.popover()}>
  +        <div mix={select.list()}>{/* Options */}</div>
  +      </div>
  +    </select.PopoverContext>
  +  </select.Portal>
   </select.Context>
  ```

  Comboboxes:

  ```diff
   import * as combobox from '@remix-run/ui/combobox'

   <combobox.Context>
     <input aria-label="Combobox" mix={combobox.input()} />
  -  <div mix={combobox.popover()}>
  -    <div mix={combobox.list()}>{/* Options */}</div>
  -  </div>
  +  <combobox.Portal>
  +    <combobox.PopoverContext>
  +      <div mix={combobox.popover()}>
  +        <div mix={combobox.list()}>{/* Options */}</div>
  +      </div>
  +    </combobox.PopoverContext>
  +  </combobox.Portal>
   </combobox.Context>
  ```

  DOM events, form ownership, and inherited styles follow the Portal destination.

  Popups no longer use the browser's top layer. Wrap your app content in an element with `css({ isolation: 'isolate' })` so popups portaled to `document.body` appear above the app's z-index layers. For other layering setups, `--rmx-layer-base` can optionally raise the dialog and popup stack. It defaults to `0`.

- BREAKING CHANGE: Removed the selection flash from `select`, `combobox` and `listbox`, along with APIs for delaying selection feedback. ([#12262](https://github.com/remix-run/remix/pull/12262))

  #### Select and Combobox

  `select` and `combobox` now show the chosen label while the popup starts closing, without waiting for a selection flash or label delay. Their change events fire after the displayed label and hidden form value update, so handlers can read the new value from `FormData` before closing finishes. `combobox` also selects the input text immediately.

  `select.Context` no longer accepts `labelSwapDelayMs`, since the selected label now updates immediately. Remove the prop when upgrading:

  ```diff
  -<select.Context defaultLabel="Select a type" labelSwapDelayMs={100} name="issueType">
  +<select.Context defaultLabel="Select a type" name="issueType">
  ```

  The `data-select-flash` and `data-combobox-flash` attributes are no longer set. Remove their CSS rules; existing selected and highlighted styles continue to apply:

  ```diff
   css({
     '&[aria-selected="true"]': { background: 'var(--selected-background)' },
  -  '&[data-select-flash]': { background: 'var(--flash-background)' },
  -  '&[data-combobox-flash]': { background: 'var(--flash-background)' },
   })
  ```

  #### Custom Listboxes

  `listbox.Context` no longer accepts `flashSelection`, `selectionFlashAttribute` or `onSelectSettled`. Move work from `onSelectSettled` into `onSelect`, which runs synchronously:

  ```diff
   <listbox.Context
     value={value}
     activeValue={activeValue}
  -  flashSelection
  -  onSelect={onSelect}
  -  onSelectSettled={(value, option) => saveSelection(value, option?.label)}
  +  onSelect={(value, option) => {
  +    onSelect(value, option)
  +    saveSelection(value, option?.label)
  +  }}
     onHighlight={onHighlight}
   >
  ```

  `onSelect` receives the new selection before your component renders the updated value. Use its `value` and `option` arguments for selection-dependent work, as above. If your old `onSelectSettled` callback read rendered DOM or form fields, wait for your component's update before reading them:

  ```diff
   <listbox.Context
     value={value}
     activeValue={activeValue}
  -  onSelect={(nextValue) => {
  +  onSelect={async (nextValue) => {
       value = nextValue
  -    handle.update()
  +    await handle.update()
  +    saveForm(new FormData(form))
     }}
  -  onSelectSettled={() => saveForm(new FormData(form))}
     onHighlight={onHighlight}
   >
  ```

  `ListboxRef.select()` and `ListboxRef.selectActive()` now return `void` instead of a promise. Listbox continues accepting selection and highlight requests while async callbacks run. If selecting closes your custom popup, use its open state to ignore further selection and highlight requests until it reopens. Set `open = false` before any awaited work:

  ```diff
   <listbox.Context
     value={value}
     activeValue={activeValue}
     onSelect={(nextValue) => {
  +    if (!open) return
  +    open = false
       value = nextValue
       void handle.update()
     }}
     onHighlight={(nextActiveValue) => {
  +    if (!open) return
       activeValue = nextActiveValue
       void handle.update()
     }}
   >
  ```

  `select` and `combobox` already handle this themselves.

  The `data-listbox-flash` attribute is no longer set. Remove its CSS rule; existing selected and highlighted styles continue to apply:

  ```diff
   css({
     '&[aria-selected="true"]': { background: 'var(--selected-background)' },
  -  '&[data-listbox-flash]': { background: 'var(--flash-background)' },
   })
  ```

- `animateExit()` from `@remix-run/ui/animation` now accepts a callback `(node) => config` evaluated lazily when removal begins. This lets an exiting keyed element read updated parent state or measure the DOM at exit time instead of using potentially stale values from its last render, or return `false`, `null`, or `undefined` to skip the exit animation. ([#12481](https://github.com/remix-run/remix/pull/12481))

  ```tsx
  import { animateExit } from '@remix-run/ui/animation'

  function TabPanel() {
    return () => (
      <div
        key={activeTab}
        mix={animateExit((node) => {
          if (!shouldAnimate) return false
          return {
            opacity: 0,
            translate: `${direction * node.offsetWidth}px 0`,
            duration: 200,
            easing: 'ease-in',
          }
        })}
      />
    )
  }
  ```

- Added `@remix-run/ui/dialog` with providers and mixins for accessible dialogs. ([#12170](https://github.com/remix-run/remix/pull/12170))

### Patch Changes

- Keep IME candidate navigation and confirmation from selecting combobox options, dismissing the popup, or moving the active option. This includes Safari's confirming Enter key after composition ends. ([#12415](https://github.com/remix-run/remix/pull/12415))

- Fix `anchor()` positioning and scroll tracking for fixed-position floating surfaces inside positioned or transformed ancestors. ([#12396](https://github.com/remix-run/remix/pull/12396))

- Keep page scrolling locked across top-frame reloads while popovers, menus, selects or comboboxes are open. ([#12260](https://github.com/remix-run/remix/pull/12260))

- Escape and outside clicks now dismiss only the topmost popup in nested menus and dialogs. Keyboard input inside a nested popup no longer activates the parent menu, and closing a parent also closes its nested popups. ([#12170](https://github.com/remix-run/remix/pull/12170))

- Popovers no longer move focus back to the `focusOnHide()` target when another control outside the popover and its nested surfaces already holds focus, including when focus moves during exit animations. ([#12470](https://github.com/remix-run/remix/pull/12470))

- Pressing tab or shift+tab in an open Select now closes the popup and moves focus through the form instead of keeping it in the list. ([#12170](https://github.com/remix-run/remix/pull/12170))

- Timed toasts with `countdown: true` no longer report errors in browsers without `CSS.registerProperty()`, including Firefox 125–127. The countdown animation is skipped while timers, pausing, and dismissal continue normally. ([#12370](https://github.com/remix-run/remix/pull/12370))

- Bumped `@remix-run/*` dependencies:
  - [`component@1.4.0`](https://github.com/remix-run/remix/releases/tag/component@1.4.0)
  - [`data-schema@1.0.2`](https://github.com/remix-run/remix/releases/tag/data-schema@1.0.2)

## v0.14.0

### Minor Changes

- BREAKING CHANGE: The `animateExit()` mixin now starts animations synchronously in `beforeRemove` instead of deferring them to a microtask. This allows `animateLayout()` to measure the updated layout when exiting elements are taken out of normal flow. ([#12220](https://github.com/remix-run/remix/pull/12220))

  This is unlikely to be a breaking change for most consumers. Custom mixins used alongside `animateExit()` may be affected if they inspect computed styles or call `getAnimations()` in `beforeRemove` and rely on the exit animation starting later.

- `animateEntrance()` and `animateExit()` mixins now support per-property timing and compositing overrides via the `transition` option. ([#12220](https://github.com/remix-run/remix/pull/12220))

- Validate native controls with a shared form schema using `@remix-run/ui/form`. `form.Context` supplies field bindings, and `root`, `control`, `label`, and `error` mixins provide native constraints, validation feedback, and accessible associations. Failed submissions restore values and display errors. Applications own the markup, and forms work with or without JavaScript. These experimental APIs may change or be removed in patch releases. ([#11630](https://github.com/remix-run/remix/pull/11630))

- Added `@remix-run/ui/toast` for accessible toast notifications. A shared manager retains notifications in the browser, with providers and mixins connecting them to your own markup after mounting. ([#12084](https://github.com/remix-run/remix/pull/12084))

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`component@1.3.0`](https://github.com/remix-run/remix/releases/tag/component@1.3.0)
  - [`data-schema@1.0.1`](https://github.com/remix-run/remix/releases/tag/data-schema@1.0.1)

## v0.13.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`component@1.2.0`](https://github.com/remix-run/remix/releases/tag/component@1.2.0)

## v0.13.0

### Minor Changes

- BREAKING CHANGE: Prop types for the previously removed styled `Accordion`, `Select`, and `Combobox` components have also been removed: `AccordionProps`, `AccordionItemProps`, `AccordionTriggerProps`, `AccordionContentProps`, `SelectProps`, `SelectOptionProps`, `ComboboxProps`, and `ComboboxOptionProps`. Accordion's unused `headingLevel` prop and corresponding context fields, along with the `AccordionHeadingLevel` type, have also been removed. ([#11986](https://github.com/remix-run/remix/pull/11986))

- BREAKING CHANGE: The toggle mixin is now exported as `toggle` instead of `control`. Since `toggle` consists of a single mixin, it can now be called directly as `toggle()` rather than grouped under `toggle.control()`. ([#11986](https://github.com/remix-run/remix/pull/11986))

  ```diff
  -import * as toggle from '@remix-run/ui/toggle'
  +import { toggle } from '@remix-run/ui/toggle'

  -<input mix={toggle.control({ defaultChecked: true })} />
  +<input mix={toggle({ defaultChecked: true })} />
  ```

  The options type has also been renamed from `ToggleControlOptions` to `ToggleOptions`:

  ```diff
  -import type { ToggleControlOptions } from '@remix-run/ui/toggle'
  +import type { ToggleOptions } from '@remix-run/ui/toggle'
  ```

- Check the user's current motion preference with `prefersReducedMotion()` from `@remix-run/ui/animation`. It returns `false` during server rendering or when `matchMedia` is unavailable, so it can be called safely from component render functions as well as browser event handlers. ([#11993](https://github.com/remix-run/remix/pull/11993))

  ```tsx
  import { animateLayout, prefersReducedMotion, spring } from '@remix-run/ui/animation'

  function Card() {
    return () => (
      <div mix={animateLayout(prefersReducedMotion() ? false : { ...spring('snappy') })}>
        Details
      </div>
    )
  }
  ```

### Patch Changes

- Server rendering skips setup and render for animation mixins, keyboard and outside-click helpers, typeahead behavior, and popover anchor and focus helpers. Mixins that provide initial attributes, styles, or ARIA props still run on the server. ([#12019](https://github.com/remix-run/remix/pull/12019))

- Bumped `@remix-run/*` dependencies:
  - [`component@1.1.0`](https://github.com/remix-run/remix/releases/tag/component@1.1.0)

## v0.12.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`component@1.0.0`](https://github.com/remix-run/remix/releases/tag/component@1.0.0)

## v0.12.0

### Minor Changes

- BREAKING CHANGE: The core component APIs provided by `@remix-run/ui` have now moved to `@remix-run/component`. `@remix-run/ui` now provides headless, accessible UI primitives and animation utilities for Remix components.

  The package root and its JSX runtime, server-rendering, test, development-refresh, and styled-component exports are no longer available. Move runtime imports to `@remix-run/component` or `remix/component`:

  ```diff
  -import { createRoot, css, on } from '@remix-run/ui'
  +import { createRoot, css, on } from '@remix-run/component'
  ```

  If `jsxImportSource` currently points to `@remix-run/ui` or `remix/ui`, move it to the corresponding component entrypoint:

  ```diff
   {
     "compilerOptions": {
       "jsx": "react-jsx",
  -    "jsxImportSource": "@remix-run/ui"
  +    "jsxImportSource": "@remix-run/component"
     }
   }
  ```

  Primitive APIs retain their existing contracts but now use flat package subpaths:

  ```diff
  -import * as accordion from '@remix-run/ui/accordion/primitives'
  +import * as accordion from '@remix-run/ui/accordion'
  ```

  The package exports the `accordion`, `anchor`, `animation`, `combobox`, `listbox`, `menu`, `popover`, `select`, `tabs`, and `toggle` subpaths. The previous styled `breadcrumbs`, `button`, `checkbox`, `input`, and `radio` modules have been removed.

  `@remix-run/ui` is currently unstable and versioned independently. It is not available through the `remix` package and must be installed and imported directly. For an application that otherwise uses the `remix` package:

  ```sh
  npm i remix @remix-run/ui
  ```

  If the asset server restricts imports with `allowPackages`, add `@remix-run/ui` now that these APIs are imported from the standalone package:

  ```diff
   {
     "assets": {
  -    "allowPackages": ["remix"]
  +    "allowPackages": ["@remix-run/ui", "remix"]
     }
   }
  ```

  Direct-package consumers should install both `@remix-run/component` and `@remix-run/ui` when they use the component runtime with the primitives or animation utilities.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`component@0.8.0`](https://github.com/remix-run/remix/releases/tag/component@0.8.0)

## v0.11.0

### Minor Changes

- Preserve client-owned attributes during frame reloads with `data-rmx-preserve-attrs="class data-theme"` on any matched element, including `<html>` and `<body>` (see #11809). The named attributes keep their live values or absence while other attributes and children reconcile normally. The incoming HTML controls the list; clearing it or removing a name returns those attributes to normal reconciliation.

### Patch Changes

- Send `X-Remix-Frame: true` from the default browser resolver for all frame loads, including top-frame navigation and reloads. Named frames also send `X-Remix-Target`, allowing handlers to identify and target frame requests consistently across browser and server rendering (see #11941).

- Treat marker-less HTML that starts with a doctype or `<html>` as a document reload, so pages rendered with `renderToString` can be navigated by the client runtime (see #11808).

- Keep hash-only navigations within a fully loaded page and download requests under browser control without reloading a frame. If a hash navigation interrupts a pending frame load, reload the destination so the previous page is not left visible. Preserve downloads even when another navigation listener changes the source link's `download` attribute.

- Preserve parent component context for client entries rendered inside a `<Frame>`, including setup-time context reads when the provider module loads later and after frame reloads. Keep nested frame content interactive when its owning client entry module is already cached (see #11894).

- Preserve server-rendered textarea values when a hydrated client entry first updates, without overwriting uncontrolled user edits.

- Allow client entry props to use ordinary interfaces, including nested objects whose properties are all optional (see #11918).

- Document custom mixin setup, lifecycle events, and deferred host removal with `event.persistNode()`, including cancellation and keyed-node reclamation. Expand public API documentation for root, frame, context, anchoring, CSS mixin, and server-rendering helpers, and correct the popover, context, and anchoring examples.

## v0.10.0

### Minor Changes

- BREAKING CHANGE: Navigations that specify a named frame that is not currently mounted now perform a document navigation instead of reloading the top frame. Fresh links, forms, and `navigate()` calls are left to the browser, preserving native form methods and bodies, while back and forward traversal reloads the destination document. Omit the target when the navigation should always reload the top frame:

  ```diff
  -<a href="/account" data-rmx-target="optional-account">
  +<a href="/account">
  ```

- BREAKING CHANGE: The default `resolveFrame` now only fetches same-origin sources and follows same-origin redirects. Apps that load cross-origin frame content must provide a custom `resolveFrame` to `run()`.

  Validate navigation source overrides regardless of the target, falling back to document navigation for invalid or cross-origin overrides.

- BREAKING CHANGE: Raw HTML props now require an opaque value created by `unsafeHTML()`. This applies to `innerHTML` and both iframe `srcDoc` spellings (`srcDoc` and `srcdoc`). It prevents attacker-controlled prop spreads from activating HTML parsing with plain strings or JSON-shaped objects. `outerHTML` is not supported because it would replace a reconciler-owned element. `unsafeHTML()` is an explicit authorization boundary; it does not sanitize or otherwise modify its input.

  ```diff
  -import type { Handle } from 'remix/ui'
  +import { unsafeHTML } from 'remix/ui'
  +import type { Handle } from 'remix/ui'

   function Content(handle: Handle<{ html: string }>) {
  -  return () => <div innerHTML={handle.props.html} />
  +  return () => <div innerHTML={unsafeHTML(handle.props.html)} />
   }
  ```

### Patch Changes

- Ignore invalid host prop names and reserved DOM mutation properties during server rendering and client reconciliation. Block `javascript:` URLs in executable URL attributes while preserving other URL schemes and non-executable attributes. Use the `on()` mixin for events; the explicit `innerHTML` API and standard DOM, `data-*`, `aria-*`, SVG, and custom-element properties continue to work as before.

- Fix duplicated text during hydration when a browser splits long server-rendered text into multiple DOM nodes, including chunks that span adjacent text children (see #11591).

- Avoid attaching duplicate event handlers when a client entry imports and renders another client entry, including through fragments and wrapper components. Preserve deferred removal and exit animations when removing nested client entries (see #11844).

- Restore the previous named frame from `handle.frames.get(name)` when a more recently mounted frame with the same name unmounts.

## v0.9.0

### Minor Changes

- Client entries can now provide import maps through `resolveClientEntry()`. The `<ImportMap>` component from `remix/ui/server` combines your mappings with those from blocking client entries so the initial document contains one complete import map. New mappings from later frame responses are installed before their client entries load. Plain `<script type="importmap">` elements remain supported when you do not need to combine mappings (see #11706).

  When a frame response changes an installed import mapping or integrity value, Remix loads a fresh document so navigation after a deployment cannot mix old and new modules.

- `run()` now accepts a `processClientEntryPreloads` callback to handle preloads for client entries discovered after the initial page load. Use it with `remix/multiple-import-maps-polyfill` to preload modules in browsers that need the polyfill, returning an empty array to skip native modulepreload links. See the [client entry setup example](https://github.com/remix-run/remix/tree/main/packages/multiple-import-maps-polyfill#usage) (see #11706).

### Patch Changes

- `handle.update()` now warns and skips the extra render when called during component setup. Calls during rendering, or before the initial commit from outside setup, report a clear component error. Move these updates into an event handler or a `handle.queueTask()` callback (see #11795).

- Fixed delayed scroll resets and history scroll restoration during frame navigation. Scroll now updates once the destination and its blocking frames first render, without waiting for the rest of the streamed content or client entry hydration. Also fixed scroll jumps in Chromium and stale or repeated scroll changes during redirects and overlapping reloads (see #11755).

  Failed `frame.reload()` calls no longer cause a second unhandled promise rejection when the caller already handles the error.

- Browsers without `NavigateEvent.sourceElement` support now use full document navigation, so links and forms keep working when frame navigation is unavailable (see #11820).

- Frames now render HTML responses with `3xx` and `4xx` status codes, so form validation messages and error pages appear in the frame when using the default resolver. HTML content types are now recognized regardless of case (see #11823).

## v0.8.0

### Minor Changes

- BREAKING CHANGE: Remix UI framework-owned DOM attributes now consistently use the `data-rmx-*` namespace. Rename `rmx-document`, `rmx-target`, `rmx-src`, `rmx-history`, `rmx-reset-scroll`, `rmx-preserve-dom`, and `data-key` to `data-rmx-document`, `data-rmx-target`, `data-rmx-src`, `data-rmx-history`, `data-rmx-reset-scroll`, `data-rmx-preserve-dom`, and `data-rmx-key`. Generated style and module preload markers now use `data-rmx-style` and `data-rmx-module-preload` instead of `data-rmx`.

- BREAKING CHANGE: During server rendering, script elements with non-string children previously serialized those children as escaped HTML text. They now render empty and report an error. Pass a single string child, such as `JSON.stringify(value)`, to embed script content without HTML entity escaping. Script-tag sequences that could terminate the element remain escaped.

- BREAKING CHANGE: Remove `addEventListeners()`. Use native `target.addEventListener(type, listener, { signal })` instead. If a listener used the helper's second callback argument, create an `AbortController` and abort it when the listener runs again or its lifetime signal aborts.

- Added a browser-only SPA response protocol to `remix/ui` for associating bodyless route responses with Remix UI nodes. Application code uses the higher-level `render()` and `run()` APIs from `remix/spa`.

### Patch Changes

- Prevent aborted `renderToStream` requests with multiple blocking `Frame`s from producing unhandled promise rejections that can crash Node servers.

- Changed the scheduler's cascading update guard to warn when many component updates happen in one event-loop turn and only throw the infinite-loop error when a single component instance repeatedly updates itself. This keeps large `clientEntry` hydration bursts interactive while still surfacing component names and counts for diagnosis.

- Fixed `mix` prop types to accept argument-bearing mixins authored for a base element type on compatible subtype elements.

- Gracefully degrade to document navigations for browsers that do not support the Navigation API (see #11665).

- Fix `data-rmx-reset-scroll="false"` and `navigate(..., { resetScroll: false })` to preserve the current scroll position. Default navigations now leave scroll resets and history restoration to the browser.

- Adjust CSS escaping to preserve CSS range media queries such as `@media (width < 900px)` in server-rendered `css()` output while continuing to neutralize literal closing `</style>` tags.

- Restore saved scroll positions for intercepted back and forward navigations when client entry reconciliation temporarily shrinks the document or triggers scroll anchoring, while continuing to wait for nested blocking frames before the Navigation API restores scrolling.

- Prevent Safari Navigation API scroll resets from desynchronizing page hit testing after intercepted push and replace navigations (see [WebKit bug 309542](https://bugs.webkit.org/show_bug.cgi?id=309542)).

## v0.7.0

### Minor Changes

- `run()` now uses a default browser frame resolver when `resolveFrame` is omitted. Apps that supplied a resolver only to fetch frame HTML can remove it:

  ```diff
   let app = run({
     loadModule,
  -  resolveFrame(src, options) {
  -    return fetch(src, {
  -      headers: { Accept: 'text/html' },
  -      signal: options?.signal,
  -    })
  -  },
   })
  ```

  All `run()` calls now enable frame reloads and same-origin link and form navigation through the Navigation API. The default resolver submits the requested method, encoding, and form data, and rejects non-OK responses. Keep a custom `resolveFrame` when the app needs custom request headers, body encoding, response handling, or error UI. Add `rmx-document` to a link or form to leave that navigation to the browser (see #11693).

## v0.6.0

### Minor Changes

- Allow `resolveClientEntry()` to return module preload hrefs so client entries can preload their browser module graphs

## v0.5.0

### Minor Changes

- BREAKING CHANGE: Browser `resolveFrame` callbacks now receive a single options object instead of positional signal and target arguments. Update `resolveFrame(src, signal, target)` implementations to use `resolveFrame(src, options)` and read `options?.signal` and `options?.target`.

- Added `frames` to the `app` object returned from `run()`, mirroring the existing `handle.frames` API

- Added `@remix-run/ui/dev/refresh` for development tooling that needs to reconcile mounted roots after component modules update.

- Same-origin forms now progressively enhance into frame navigations when `run({ resolveFrame })` is configured. Native constraint validation runs before interception, submissions target the top frame by default, `rmx-target` selects a named frame, and `rmx-document` opts back into document navigation. For non-GET submissions, resolvers receive the browser's native `FormData` plus the selected method and encoding, and remain responsible for request encoding and `_method` conventions. Non-GET submissions to the current URL replace its history entry without retaining their `FormData`; submissions to a different URL and GET submissions push a new entry.

- Browser frame resolvers may now return a `Response`. Its body is streamed into the frame, and when a top-frame navigation follows a redirect, the final response URL replaces the current navigation entry and becomes the frame's canonical `src` without loading the frame a second time. Direct reloads and named-frame navigations render the redirected response without replacing their canonical `src` with the final response URL.

- Add an `rmx-history="push|replace"` attribute for anchors and forms that overrides the history behavior of enhanced frame navigations. Native anchors using `link(href, { history })` emit the corresponding attribute value automatically.

- Add an `rmx-preserve-dom` attribute that tells the DOM reconciler to preserve a matching element's current attributes and children during reloads, allowing client-owned subtrees such as custom elements to manage their own DOM.

### Patch Changes

- Allow element-wide mixins such as `css()` to be used on subtype hosts like `<select>` without TypeScript assignability errors.

- Built-in styled components now use adaptive `light-dark(...)` colors for their internal surfaces, text, borders, focus rings, and control states so they render correctly in dark color schemes.

- Escape less-than characters in server-rendered `css()` output so style values cannot terminate the generated `<style>` element.

- Fix hydrated component updates that could lose content when adding elements before existing content in a fragment

- Prevent navigation and reloads from hanging when a nested `Frame` marker moves outside a frame region while the DOM is being updated.

- Preserve client entry and frame state only for live boundaries with matching semantic identities, while replacing pending client entry SSR during reloads and releasing temporary response metadata after hydration or cancellation.

- Prevent client-side document navigation and `Frame` updates from stalling after navigating between pages with different `Frame` layouts. A frame's end marker could be reused as the start marker of an incoming frame, which left the frame's region bounds and instance pointing at the wrong nodes.

- Preserve resolved client-created frame content when its parent rerenders while the frame is still pending (see #11659).

- Prevent document and frame reloads from dropping newly rendered sibling elements when client entries from the previous content are disposed.

- Reload frames rendered within preserved client entries during ancestor frame reloads

- Show complete destination server-rendered client entry content during document and frame reloads while replacement modules load, instead of retaining only positionally matched source content.

- Fix top frame reloads using the previous URL after navigation targets a named frame.

## v0.4.0

### Minor Changes

- BREAKING CHANGE: Replaced the styled button component API with a default `button()` mixin exported from `@remix-run/ui/button`.

  Use the mixin directly on button-like hosts instead of importing `Button` or composing the previous slot style exports:

  ```tsx
  import button from '@remix-run/ui/button'

  <button mix={button()}>Edit order</button>
  <button mix={button({ size: 'lg', tone: 'primary' })}>Add product</button>
  <button mix={button({ tone: 'ghost' })}>Cancel</button>
  ```

- Added a default `checkbox()` mixin exported from `@remix-run/ui/checkbox` for styling native checkbox inputs.

  Checkbox controls use the same keyboard focus shadow as `input()` controls and support an optional visual `state` for app-owned checked, unchecked, and mixed states.

  ```tsx
  import checkbox from '@remix-run/ui/checkbox'

  <input defaultChecked mix={checkbox()} name="permissions" value="read" />
  <input indeterminate mix={checkbox({ size: 'lg', state: 'mixed' })} />
  ```

- Added top-level component exports for headless primitives and styled components.

  Primitive-only modules import directly from their component path, while modules with styled wrappers expose lower-level behavior under `/primitives`:

  ```tsx
  import button from '@remix-run/ui/button'
  import * as select from '@remix-run/ui/select/primitives'
  ```

  BREAKING CHANGE: Removed the `@remix-run/ui/components/*` subpath exports. Import
  component modules from `@remix-run/ui/*` instead.

  BREAKING CHANGE: Removed root helper exports that were only intended for first-party
  component internals:
  - `flashAttribute`
  - `hiddenTypeahead`
  - `matchNextItemBySearchText`
  - `onKeyDown`
  - `SearchValue`
  - `wait`
  - `waitForCssTransition`

  Removed the `@remix-run/ui/scroll-lock` subpath export. Scroll locking is now an
  internal popover implementation detail.

- Added a default `input()` mixin exported from `@remix-run/ui/input` for standalone native inputs, plus `input.root()` and `input.field()` for icon-capable input layouts.

  ```tsx
  import input from '@remix-run/ui/input'

  <input mix={input()} placeholder="Limit" />

  <div mix={input.root()}>
    <SearchIcon />
    <input mix={input.field()} placeholder="Search and filter products" />
  </div>
  ```

- Added a default `radio()` mixin exported from `@remix-run/ui/radio` for styling native radio inputs.

  Radio controls use the same keyboard focus shadow as `input()` controls.

  ```tsx
  import radio from '@remix-run/ui/radio'

  <input defaultChecked mix={radio()} name="shipping-speed" value="standard" />
  <input mix={radio({ size: 'lg' })} name="shipping-speed" value="express" />
  ```

- Added styled component subpath exports under `@remix-run/ui/*` for accordion, breadcrumbs, checkbox, combobox, menu, and select. These are the package-owned implementations behind the `remix/ui/*` entrypoints.

- Added `tabs` and `tabs/primitives` exports for controlled and uncontrolled tab groups with toggle-slider active tabs, button-sized tab text, active-tab panels, keyboard activation, and bubbling tab change events.

  ```tsx
  import { Tabs, TabList, Tab, TabPanel } from '@remix-run/ui/tabs'
  ;<Tabs defaultActiveTab="overview">
    <TabList aria-label="Project sections">
      <Tab name="overview">Overview</Tab>
      <Tab name="activity">Activity</Tab>
    </TabList>
    <TabPanel name="overview">Project summary.</TabPanel>
    <TabPanel name="activity">Recent changes.</TabPanel>
  </Tabs>
  ```

- Added `toggle()` styles and `toggle/primitives` for boolean switch controls with medium and large sizes.

  ```tsx
  import toggle from '@remix-run/ui/toggle'
  import * as togglePrimitive from '@remix-run/ui/toggle/primitives'

  <input defaultChecked mix={toggle({ size: 'lg' })} />
  <button aria-label="Notifications" mix={[...toggle(), togglePrimitive.control({ defaultChecked: true })]} />
  ```

### Patch Changes

- Forward the frame's name as the resolve target when a named `<Frame>` is resolved on the client

  Only the reload and server resolve paths passed the frame's name; the client resolve path — a fresh client mount, or a `clientEntry`-wrapped frame remounted when a non-root ancestor reloads — called `resolveFrame` without it. Frames that branch on the target (for example via an `X-Remix-Target` header) now receive the correct content instead of the no-target response.

- Fixed hydration for multiple `clientEntry` components in the same module

- Adopt a Fragment-nested `<Frame>`'s server-rendered hydration marker at `clientEntry` boundaries

  A `<Frame>` that is the first child of a bare Fragment returned by a `clientEntry` now adopts its streamed hydration marker instead of taking the fresh-insert path, which previously re-fetched `src` on the client and duplicated the streamed subtree. A `<Frame>` wrapped in a host element already hydrated cleanly.

## v0.3.0

### Minor Changes

- BREAKING CHANGE: Remix UI component render functions no longer receive props as an argument. Type component props on `Handle<Props>` and read current values from `handle.props` in both setup and render code.

- Updated `anchor(floating, anchorTarget, options)` to accept either an `HTMLElement` or coordinate target via the new `AnchorPoint`/`AnchorTarget` types.

- Added `menu.contextTrigger()` so menus can open from right-click pointer locations while keeping existing keyboard navigation, submenus, and selection behavior.

### Patch Changes

- Fixed `css(...)` so nested selector objects render recursively instead of serializing deeper nested rules as `[object Object]` (see #11459).

- Dispatch reload events for nested frames when an ancestor frame reloads

- Prevent non-blocking frames from displaying their fallback when an ancestor frame is reloaded

## v0.2.0

### Minor Changes

- Add a `signal` option to `renderToStream()` so request aborts can cancel pending frame rendering without invoking `onError` (see #11431).

### Patch Changes

- Add explicit public API types for UI component, mixin, scheduler, stylesheet, animation, and theme helpers so generated declarations no longer depend on broad inference across helper factories (see #11433).

- Fix rendering and JSX types for booleanish string attributes so `contentEditable={false}`, `draggable={false}`, `spellCheck={false}`, and matching SVG attributes produce explicit `"false"` values instead of being omitted. The `translate` JSX type now accepts the HTML attribute values `"yes"` and `"no"` (see #11434).

- Fix hydrated `@remix-run/ui` components so non-rendering children inside fragments keep the correct DOM anchor when they later become renderable (see #11425).

- Ignore component updates scheduled after a frame reload has already removed that component, avoiding `Node.insertBefore` errors from stale updates after the frame renders replacement markup (see #11422).

## v0.1.2

### Patch Changes

- Fix a bug in Safari where cross-origin links to a new subdomain incorrectly set `event.canIntercept=true` and try to opt-into a `<Frame>` navigation which fails. Cross-origin links now correctly fall through to a document navigation in Safari.

- Keep streamed frame content in its template when a resolved frame stream starts with a doctype-only chunk.

- Emit the built-in theme reset in `rmx-reset` so generated Remix UI component styles can override it. Document where app layers should sit relative to Remix UI layers.

- Fixed layout animation interruptions so they restart from their current position and don't restart for updates that don't change their final position.

- Improved type inference for `on` mixin

  When defining a wrapper for `on`, use `target` generic on your handler type:

  ```ts
  import { on, type Dispatched } from '@remix-run/ui'

  const ACCORDION_CHANGE_EVENT = 'rmx:accordion-change' as const

  type AccordionChangeEvent = Event & {
    accordionType: 'single' | 'multiple'
    itemValue: string
    value: string | null | string[]
  }

  declare global {
    interface HTMLElementEventMap {
      [ACCORDION_CHANGE_EVENT]: AccordionChangeEvent
    }
  }

  type AccordionChangeHandler<target extends HTMLElement> = (
    event: Dispatched<AccordionChangeEvent, target>,
    signal: AbortSignal,
  ) => void | Promise<void>

  export function onAccordionChange<target extends HTMLElement>(
    handler: AccordionChangeHandler<target>,
    captureBoolean?: boolean,
  ) {
    return on(ACCORDION_CHANGE_EVENT, handler, captureBoolean)
  }

  let button = (
    <button
      mix={[
        onAccordionChange((event, signal) => {
          event
          // ^? Dispatched<AccordionChangeEvent, HTMLButtonElement>
          event.currentTarget
          //    ^? HTMLButtonElement
        }),
      ]}
    />
  )
  ```

- Preserve hydrated client entry instances and nested frame resolution during full-document root frame reloads.

- Document the `run()` `loadModule` and `resolveFrame` hooks so editor hints explain how to hydrate client entries and resolve browser-loaded frames.

- Optimize UI runtime hot paths.
  - Fast path for plain `on()` mixins that patches host listeners in place.
  - Lazy direct listener closures for event listeners managed by the runtime.
  - Lazy mixin scope signals to avoid unnecessary AbortController work.
  - Faster keyed reconciliation for in-order, append-only, single-removal, and pair-swap lists.
  - Property-level patching for object styles during updates.
  - Bulk clearing for removable child lists, with an innerHTML guard.

- Fix a flash of unstyled content when navigating between two pages whose hydrated client entries use different `css()` rules. Style adoption now releases prior-page server styles by refcount instead of resetting the adopted stylesheet, so DOM preserved across a reload (e.g. inside a still-hydrated client-entry boundary) keeps its rules until the new module finishes loading and replaces it.

- Fix server rendering for `<textarea value>`, `<textarea defaultValue>`, `<input defaultValue>`, and `<input defaultChecked>` so initial form control content matches client rendering, and disallow textarea children in JSX types.

## v0.1.1

### Patch Changes

- Improved runtime rendering performance by reducing child normalization, keyed reconciliation, mixin lifecycle, scheduler phase, and host insertion overhead.

- Stripped `<!DOCTYPE>` markup from server and client frame responses before rendering frame content.

## v0.1.0

### Minor Changes

- BREAKING CHANGE: Consolidated the deprecated `@remix-run/component` package into `@remix-run/ui`. Import component runtime APIs from `@remix-run/ui`, server rendering APIs from `@remix-run/ui/server`, JSX runtime APIs from `@remix-run/ui/jsx-runtime` and `@remix-run/ui/jsx-dev-runtime`, and animation APIs from `@remix-run/ui/animation`.

  Removed the deprecated `@remix-run/ui/on-outside-pointer-down` export. Use the popover, menu, or other component-level outside interaction APIs instead.

- BREAKING CHANGE: Components now receive props through a stable `handle.props` object using `Handle<Props, Context>` instead of receiving a separate `setup` argument and render callback props. Move initialization values that previously used `<Component setup={...} />` onto regular props, and read all props from `handle.props` in both the component function and render callback.

  Before:

  ```tsx
  function Counter(handle: Handle<CounterContext>, setup: { initialCount: number }) {
    let count = setup.initialCount

    return (props: { label: string }) => (
      <button>
        {props.label}: {count}
      </button>
    )
  }

  ;<Counter setup={{ initialCount: 10 }} label="Count" />
  ```

  After:

  ```tsx
  function Counter(handle: Handle<{ initialCount: number; label: string }, CounterContext>) {
    let count = handle.props.initialCount

    return () => (
      <button>
        {handle.props.label}: {count}
      </button>
    )
  }

  ;<Counter initialCount={10} label="Count" />
  ```

  The `handle.props` object keeps the same identity for the component lifetime while its values are updated before each render, so destructuring `let { props, update } = handle` remains safe. The `setup` prop is no longer special and is treated like any other prop.

  This also removes the old pattern where setup-scope helpers had to read from a mutable variable that was reassigned inside the render callback:

  ```tsx
  function Listbox(handle: Handle<ListboxContext>) {
    let props: ListboxProps

    function select(value: string) {
      props.onSelect(value)
    }

    handle.context.set({ select })

    return (nextProps: ListboxProps) => {
      props = nextProps
      return props.children
    }
  }
  ```

  Helpers can now read the current props directly from the stable handle:

  ```tsx
  function Listbox(handle: Handle<ListboxProps, ListboxContext>) {
    function select(value: string) {
      handle.props.onSelect(value)
    }

    handle.context.set({ select })

    return () => handle.props.children
  }
  ```

- BREAKING CHANGE: Removed the deprecated `keysEvents`, `pressEvents`, and `PressEvent` exports from `@remix-run/ui`. Use `on(...)` with native DOM keyboard, pointer, and click events directly instead.

## Unreleased
