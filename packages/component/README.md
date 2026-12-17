# component

A component system built on JavaScript closures and DOM primitives. State lives in ordinary variables, components render again when you call `handle.update()`, and behavior attaches to elements through mixins.

For how components fit into a full Remix app, see the guides on [rendering UI](https://docs.remix.run/rendering-ui/), [interactivity](https://docs.remix.run/interactivity/), [streaming UI with frames](https://docs.remix.run/streaming-ui-with-frames/), and [animation](https://docs.remix.run/animation/).

## Features

- Components are closures. Setup runs once, and the returned render function runs on every update
- State is plain JavaScript, and `handle.update()` decides when the UI renders again
- `handle.queueTask()` for work that needs the committed DOM, and abort signals for cancelling stale async work
- Context keyed by the provider component
- Composable `mix` behaviors: `on`, `ref`, `link`, `attrs`, `css`, and your own `createMixin()` mixins
- Scoped `css()` styles with nesting and cascade layers
- Server rendering, selective hydration with `clientEntry()`, streaming `<Frame>` regions, and client navigation

## Installation

```sh
npm i remix
```

### JSX Configuration

Point TypeScript's JSX transform at `remix/component` in `tsconfig.json`:

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "remix/component"
  }
}
```

The transform imports from `remix/component/jsx-runtime`. Without JSX, build the same elements with `createElement(type, props, ...children)`.

## Usage

A component receives a `handle` and returns a render function. State is a variable in the outer function. Change it, then call `handle.update()` to render again:

```tsx
import { css, on } from 'remix/component'
import type { Handle } from 'remix/component'

export function LikeButton(handle: Handle<{ href: string; initialLikes: number }>) {
  let likes = handle.props.initialLikes
  let saving = false

  return () => (
    <button
      type="button"
      disabled={saving}
      mix={[
        on('click', async (_event, signal) => {
          likes++
          saving = true
          handle.update()

          try {
            let response = await fetch(handle.props.href, { method: 'POST', signal })
            if (!response.ok) throw new Error('Like failed')
            let data: { likes: number } = await response.json()
            likes = data.likes
          } catch {
            likes--
          }
          if (signal.aborted) return

          saving = false
          handle.update()
        }),
        css({
          padding: '8px 12px',
          borderRadius: '6px',
          '&:hover': { background: '#f3f0ff' },
          '&:disabled': { opacity: 0.6 },
        }),
      ]}
    >
      {likes} likes
    </button>
  )
}
```

The click handler updates `likes` and `saving` right away and renders, then renders again with the count from the server. If the button is removed mid-request, the handler's `signal` cancels the request.

Render components in the browser with [`createRoot()`](#browser-roots), or on the server with [`remix/component/server`](https://github.com/remix-run/remix/blob/main/packages/component/src/server/README.md). Wrap the components that need to be interactive on a server-rendered page in [`clientEntry()`](#client-entries).

## Components

The outer function is the setup scope. It runs once per component instance, so variables declared there persist for the instance's lifetime. The render function runs on the first render and again on every update:

```tsx
import type { Handle } from 'remix/component'

function Price(handle: Handle<{ amount: number; currency: string }>) {
  // Setup: runs once per instance
  let format = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: handle.props.currency,
  })

  // Render: runs on the first render and on every update
  return () => <span>{format.format(handle.props.amount)}</span>
}
```

Values read from `handle.props` during setup are the initial props. `Price` keeps its first `currency` even if the parent later passes a different one, while `amount` updates because render reads it. Read props inside render, or inside callbacks, whenever the component should follow changes.

### Children

JSX children arrive as `handle.props.children`. Type them as `RemixNode` and render them wherever they belong:

```tsx
import type { Handle, RemixNode } from 'remix/component'

function Card(handle: Handle<{ title: string; children?: RemixNode }>) {
  return () => (
    <section class="card">
      <h2>{handle.props.title}</h2>
      {handle.props.children}
    </section>
  )
}

function TrackList() {
  return () => (
    <Card title="Tracks">
      <ol>
        <li>Wanna Be Startin' Somethin'</li>
        <li>Baby Be Mine</li>
      </ol>
    </Card>
  )
}
```

A render function can return `handle.props.children` directly when a component only wraps its children, such as a [context](#context) provider.

### Lifecycle

1. **First render:** The runtime calls the component function with a handle whose `props` are already set, then calls the returned render function. After the result is committed to the DOM, tasks queued with `handle.queueTask()` run.
2. **Updates:** The runtime replaces the values on `handle.props` and calls the render function again. Setup does not run again. Tasks queued during the update run after the commit.
3. **Removal:** `handle.signal` is aborted, so listeners registered with `{ signal: handle.signal }` are removed. Queued tasks that haven't run yet still run, with an aborted signal.

A component renders again when its parent renders again, or when it calls `handle.update()` itself.

During server rendering, setup and render run, but `handle.update()` throws and `handle.queueTask()` does nothing. Start timers, read the DOM, and do other browser-only work in [queued tasks](#queued-tasks), event handlers, or mixin [lifecycle events](#lifecycle-events).

## Handle

| Member                   | Use                                                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `handle.props`           | The current props. The object stays the same across renders, and its values are replaced before each render.                             |
| `handle.update()`        | Schedules a render. Returns a promise that resolves with an [`AbortSignal`](#abort-signals) after the update commits.                    |
| `handle.queueTask(task)` | Runs `task` after the next commit, passing it an [`AbortSignal`](#abort-signals). See [Queued Tasks](#queued-tasks).                     |
| `handle.signal`          | Aborted when the component is removed. Use it to clean up work started in setup.                                                         |
| `handle.id`              | A stable ID for the instance, for `for`, `aria-controls`, and similar attributes.                                                        |
| `handle.context`         | Provides values to descendants and reads values from ancestors. See [Context](#context).                                                 |
| `handle.frame`           | The [frame](#frame-handles) that contains the component. Call `handle.frame.reload()` to fetch its content again.                        |
| `handle.frames`          | `handle.frames.top` is the root frame, and `handle.frames.get(name)` finds a mounted frame by name. See [Frame Handles](#frame-handles). |

### State and Updates

State is any variable in setup scope, like `likes` and `saving` in [Usage](#usage). Change it directly, then call `handle.update()` when the UI should reflect the change.

- The runtime doesn't compare state, so mutating arrays and objects in place works. It renders when you call `handle.update()`.
- Compute values that come from props or state inside render, such as `todos.filter((todo) => !todo.done).length`, instead of storing them in variables that have to be kept in sync.
- Several `handle.update()` calls in the same task are batched into one render.
- Call `handle.update()` from event handlers, queued tasks, timers, and subscriptions. Calling it during setup warns and skips the extra render, because the first render follows setup anyway. Calling it during render throws. Queue work that render discovers with [`handle.queueTask()`](#queued-tasks).
- To share state between components, keep it in a common parent and pass it down as props, or share a model object through [context](#context).

Await `handle.update()` when the next step needs the updated DOM:

```tsx
import { on, ref } from 'remix/component'
import type { Handle } from 'remix/component'

function Disclosure(handle: Handle) {
  let open = false
  let closeButton: HTMLButtonElement

  return () => (
    <div>
      <button
        type="button"
        mix={on('click', async () => {
          open = true
          await handle.update()
          closeButton.focus()
        })}
      >
        Show details
      </button>
      {open && (
        <div role="region">
          <button
            type="button"
            mix={[
              ref((node) => (closeButton = node)),
              on('click', () => {
                open = false
                handle.update()
              }),
            ]}
          >
            Close
          </button>
        </div>
      )}
    </div>
  )
}
```

### Queued Tasks

`handle.queueTask(task)` runs `task` after the next commit, once the rendered output is in the DOM. Queued tasks never run during server rendering, so they're where browser-only work goes, such as reading storage, starting timers, measuring layout, moving focus, or loading data.

Queue a task from setup for work that should start once, after the first render. The server renders the initial state, and the browser takes over after the component is in the DOM:

```tsx
import type { Handle } from 'remix/component'

function Clock(handle: Handle) {
  let now: Date | undefined

  handle.queueTask(() => {
    if (handle.signal.aborted) return

    let tick = () => {
      now = new Date()
      handle.update()
    }
    tick()
    let interval = setInterval(tick, 1000)
    handle.signal.addEventListener('abort', () => clearInterval(interval))
  })

  return () => <time>{now ? now.toLocaleTimeString() : '--:--:--'}</time>
}
```

Use `handle.signal` for work started this way, because it's only aborted when the component is removed. Pass it to `fetch()` for a one-time load that later renders shouldn't cancel.

Queue a task from render when post-commit DOM work depends on props. Guard it with the prop value it depends on so unrelated renders don't re-run it:

```tsx
import { ref, type Handle } from 'remix/component'

function ErrorSummary(handle: Handle<{ error?: string }>) {
  let banner: HTMLDivElement | undefined
  let lastError: string | undefined

  return () => {
    let { error } = handle.props

    if (error && error !== lastError) {
      handle.queueTask((signal) => {
        if (signal.aborted) return
        banner?.focus()
      })
    }
    lastError = error

    if (!error) return null
    return (
      <div mix={ref((node) => (banner = node))} role="alert" tabIndex={-1}>
        {error}
      </div>
    )
  }
}
```

A render-queued task's `AbortSignal` aborts when the component renders again or is removed, so it fits post-commit DOM work and short tasks that a newer render should supersede. For slower async work keyed by a prop, such as `fetch()`, keep an `AbortController` in setup scope and abort it when the prop changes or `handle.signal` aborts so unrelated parent renders don't cancel it. Catch errors inside async tasks, as described in [Abort Signals](#abort-signals).

### Abort Signals

Pass the signal with the narrowest lifetime to `fetch()` and other cancellable work:

| Signal                                   | Aborted when                                           |
| ---------------------------------------- | ------------------------------------------------------ |
| The second argument to an `on()` handler | The same handler runs again, or its element is removed |
| The argument to a queued task            | The component renders again, or is removed             |
| The signal resolved by `handle.update()` | The component renders again, or is removed             |
| `handle.signal`                          | The component is removed                               |

Remix doesn't handle a rejected async event handler or queued task, and aborting a `fetch()` rejects it. Catch errors inside async work, and check `signal.aborted` before using a result.

### Context

A provider declares its context type as the second `Handle` type parameter and calls `handle.context.set(value)`. Descendants read the value with `handle.context.get(Provider)`:

```tsx
import { on } from 'remix/component'
import type { Handle, RemixNode } from 'remix/component'

function Settings(handle: Handle<{ children?: RemixNode }, { compact: boolean }>) {
  let compact = false
  handle.context.set({ compact })

  return () => (
    <div>
      <button
        type="button"
        mix={on('click', () => {
          compact = !compact
          handle.context.set({ compact })
          handle.update()
        })}
      >
        Toggle density
      </button>
      {handle.props.children}
    </div>
  )
}

function Row(handle: Handle<{ label: string }>) {
  return () => {
    let { compact } = handle.context.get(Settings)
    return <li style={{ padding: compact ? '2px' : '8px' }}>{handle.props.label}</li>
  }
}
```

- Context is keyed by the provider component itself. `get(Settings)` reads the nearest ancestor rendered by exactly `Settings`, so a nested `Settings` shadows an outer one, and different providers never collide.
- `set()` replaces the value but doesn't schedule a render. Call `handle.update()` on the provider when descendants should render with the new value.
- Read context inside render when the provider replaces its value. A value read during setup stays the value from that setup call. A stable object that the provider never replaces, such as a `TypedEventTarget` from `remix/component`, can be read once in setup and subscribed to.
- At runtime, `get()` returns `undefined` when no matching provider is an ancestor.

A provider can share a model object instead of a plain value. Set it once, and let consumers subscribe to its changes, so only the components that listen render again:

```tsx
import { TypedEventTarget } from 'remix/component'
import type { Handle, RemixNode } from 'remix/component'

class Cart extends TypedEventTarget<{ change: Event }> {
  count = 0

  add() {
    this.count++
    this.dispatchEvent(new Event('change'))
  }
}

function CartProvider(handle: Handle<{ children?: RemixNode }, Cart>) {
  handle.context.set(new Cart())
  return () => handle.props.children
}

function CartCount(handle: Handle) {
  let cart = handle.context.get(CartProvider)
  cart.addEventListener('change', () => handle.update(), { signal: handle.signal })

  return () => <span>{cart.count} items</span>
}
```

## Host Elements

Lowercase JSX tags render host elements. Props become attributes, with a few conveniences:

- HTML attribute names such as `class` and `for` work, and so do the DOM property names `className` and `htmlFor`. These examples use the HTML names.
- `style` accepts camelCase or kebab-case properties, including vendor prefixes. Numbers get a `px` unit, except for zero, unitless properties such as `opacity` and `zIndex`, and custom properties such as `'--accent'`. Custom property names keep their casing.
- Boolean attributes render when `true` and are omitted when `false`. ARIA attributes render `true` and `false` as strings.
- `<>…</>`, or `Fragment`, groups children without adding an element.

```tsx
<label for="volume" class="field" style={{ marginBlock: 8, '--accent': '#6d28d9' }}>
  Volume
</label>
```

`style` and `css()` use the same numeric conventions. When a property accepts both a number and a length, numbers select the unitless meaning: `tabSize: 4` means four spaces and `maskBorderWidth: 2` means twice the border width; use `'4px'` or `'2px'` for lengths. Numeric shorthands follow their CSS grammar: `animation: 2` sets the iteration count, and `borderImage: 2` sets the slice. Use strings with units for times and angles, such as `animationDuration: '200ms'` and `rotate: '45deg'`, and strings for multi-part values such as `hyphenateLimitChars: '6 3 2'`.

The unitless list includes standard, draft, and legacy properties; serializing a value does not add browser support or validate its allowed range. `null`, `undefined`, `NaN`, and infinite numbers are omitted.

### Raw HTML

Host raw-HTML props (`innerHTML` and iframe `srcDoc` / `srcdoc`) accept native `TrustedHTML` or an explicit value created with `unsafeHTML(...)`:

```tsx
import { unsafeHTML } from 'remix/component'
import type { Handle } from 'remix/component'

function ArticleBody(handle: Handle<{ html: string }>) {
  return () => <article innerHTML={unsafeHTML(handle.props.html)} />
}
```

When `innerHTML` is set, the element's `children` are ignored. `unsafeHTML()` permits raw insertion but does not sanitize the input or create native `TrustedHTML`. Only pass trusted or already-sanitized HTML. See [Trusted Types](#trusted-types) for enforcing CSP support.

### Form controls

Use `defaultValue` to initialize text inputs, textareas, and selects, or `defaultChecked` for checkboxes and radio buttons. These defaults also determine what native form reset restores:

```tsx
<form>
  <input name="name" aria-label="Name" defaultValue="Ada" />
  <textarea name="bio" aria-label="Bio" defaultValue="Building for the web." />
  <label>
    <input type="checkbox" name="updates" defaultChecked />
    Email updates
  </label>
  <select name="topics" aria-label="Topics" multiple defaultValue={['typescript', 'css']}>
    <option value="typescript">TypeScript</option>
    <option value="css">CSS</option>
    <option value="html">HTML</option>
  </select>
  <button type="reset">Reset</button>
</form>
```

To control the current value, supply `value` on a text input, textarea, or select, or `checked` on a checkbox or radio button. Update that prop from an [event handler](#events) and call `handle.update()` to accept edits; otherwise Remix restores the supplied value after interaction. Omitting the prop or setting it to `undefined` leaves that state uncontrolled.

For inputs and textareas, changing `defaultValue` updates the native reset default while preserving user edits. `defaultChecked` does the same for checkboxes and radio buttons.

#### Select values

Selects apply `defaultValue` only during initialization; later changes or removal are ignored. Changing `multiple` on an uncontrolled select reapplies its current `defaultValue`, or resets selection if no default is provided. Use `defaultValue={[]}` for an initially empty multiple select, or controlled `value={[]}` to clear the current selection.

Initial selection follows this precedence: select `value`, then `defaultValue`, then option `selected`. Selections render into option markup on the server, including options inside components and optgroups. Hydration preserves server-rendered reset defaults and user edits to uncontrolled selects.

A scalar controlled value selects the first matching option; arrays on multiple selects select every match. Options without an explicit value use their text children. When a select supplies `value` or `defaultValue`, using `innerHTML` on the select or its optgroups throws during server rendering; render options as JSX children instead. Individual options using `innerHTML` must supply an explicit `value` for server rendering when their select supplies `value` or `defaultValue`.

## Keys

Give each list item a stable `key` so Remix can reuse its DOM nodes and component state when the list changes. Here, `key={item.id}` keeps the text you type in each input with its item when you reverse the list.

```tsx
import { on } from 'remix/component'
import type { Handle } from 'remix/component'

function ReorderableList(handle: Handle) {
  let items = [
    { id: 'a', label: 'Item A' },
    { id: 'b', label: 'Item B' },
    { id: 'c', label: 'Item C' },
  ]

  return () => (
    <div>
      <button
        type="button"
        mix={on('click', () => {
          items = [...items].reverse()
          handle.update()
        })}
      >
        Reverse list
      </button>
      {items.map((item) => (
        <div key={item.id}>
          <input type="text" defaultValue={item.label} />
        </div>
      ))}
    </div>
  )
}
```

Keys can be strings, numbers, or bigints and must be unique among siblings. An array index identifies a position, so it can refer to a different item after an insertion, removal, or reorder. A key generated with `Math.random()` makes Remix recreate the item on every render.

`key` exists only in the component tree and isn't rendered to HTML. To keep server-rendered siblings matched to the same live elements when a frame reloads, add a `data-rmx-key` attribute. See [Preserving Client-Owned DOM](#preserving-client-owned-dom).

When keyed rendering or a frame reload moves a single matched element within its parent, Remix uses [`moveBefore()`](https://developer.mozilla.org/en-US/docs/Web/API/Element/moveBefore) where available. A focused input keeps focus and its selection, iframes keep their documents, CSS animations continue, and modal dialogs and popovers stay open. Remix reinserts multi-node fragments, frames, and hydration boundaries. It also uses insertion in browsers without `moveBefore()`. Reinsertion can reset browser state.

A custom element can define [`connectedMoveCallback()`](https://html.spec.whatwg.org/multipage/custom-elements.html#preserving-custom-element-state-when-moved) to skip its usual disconnect and connect callbacks during a native move. Keep DOM edits in that callback within the element. Remix manages the surrounding siblings and boundary markers.

## Events

`on(type, handler, capture?)` is a mixin that attaches a DOM event listener to its host. The event type is checked against the host element, and `event.currentTarget` is typed as that element:

```tsx
import { on } from 'remix/component'
import type { Handle } from 'remix/component'

function AlbumSearch(handle: Handle<{ searchHref: string }>) {
  let results: string[] = []
  let error: string | undefined

  return () => (
    <div>
      <input
        type="search"
        aria-label="Search albums"
        mix={on('input', async (event, signal) => {
          let url = new URL(handle.props.searchHref, window.location.href)
          url.searchParams.set('query', event.currentTarget.value)

          try {
            let response = await fetch(url, { signal })
            let data: { results: string[] } = await response.json()
            if (signal.aborted) return
            results = data.results
            error = undefined
          } catch {
            if (signal.aborted) return
            error = 'Search failed'
          }
          handle.update()
        })}
      />
      {error ? <p role="alert">{error}</p> : null}
      <ul>
        {results.map((result) => (
          <li key={result}>{result}</li>
        ))}
      </ul>
    </div>
  )
}
```

- The handler's second argument is an `AbortSignal` that is aborted when the same handler runs again or its element is removed. Pass it to `fetch()` so a newer event cancels the older work.
- Catch errors inside async handlers. See [Abort Signals](#abort-signals).
- Passing a new handler function on every render doesn't re-add the listener. Remix calls the latest handler and only rebinds when the event type or capture flag changes.
- Pass `true` as the third argument to listen during the capture phase.
- Several `on()` mixins for the same event run in `mix` order, so `event.stopImmediatePropagation()` in one handler skips the handlers after it.
- `on()` does nothing during server rendering.

To listen for your own events with full types, declare them on `HTMLElementEventMap`. See [Custom Events](#custom-events).

## Styling

`css(...)` turns a style object into a generated class and applies it through `mix`. The object mirrors CSS nesting:

```tsx
import { css, on } from 'remix/component'
import type { Handle } from 'remix/component'

function FavoriteToggle(handle: Handle) {
  let pressed = false

  return () => (
    <button
      type="button"
      aria-pressed={pressed}
      mix={[
        on('click', () => {
          pressed = !pressed
          handle.update()
        }),
        css({
          display: 'inline-flex',
          gap: '6px',
          padding: '8px 12px',
          border: '1px solid #d6d6d6',
          borderRadius: '6px',
          background: 'white',
          '&:hover': {
            borderColor: '#6d28d9',
          },
          '&[aria-pressed="true"]': {
            background: '#6d28d9',
            color: 'white',
          },
          '&::after': {
            content: '"✓"',
            visibility: 'hidden',
          },
          '&[aria-pressed="true"]::after': {
            visibility: 'visible',
          },
          '.label': {
            fontWeight: 600,
          },
          '@media (max-width: 40rem)': {
            padding: '12px 16px',
          },
        }),
      ]}
    >
      <span class="label">Favorite</span>
    </button>
  )
}
```

### Nested Selectors

- `&` refers to the element itself, as in `'&:hover'`, `'&::before'`, `'&[aria-pressed="true"]'`, and `'& h2'`.
- Class names nest directly. `'.label'` styles descendants with the `label` class.
- Any key with an object value is emitted as a nested rule, including bare element selectors such as `h2` and selectors that place `&` later such as `'ul:hover &'`.
- Keys are emitted as written and follow native CSS nesting, so a key without `&` applies to descendants. `':hover'` matches hovered descendants, while `'&:hover'` matches the element itself.
- Conditional and scoping at-rules (`@media`, `@supports`, `@container`, `@layer`, `@scope`, `@starting-style`) nest at any level and keep the element selector inside them.
- Other at-rules such as `@keyframes`, `@property`, `@font-face`, and `@page` are emitted before the class rule without wrapping the selector.

Prefer state selectors such as `'&:hover .label'` or `'&[aria-expanded="true"]'` over tracking hover or focus in JavaScript and rendering again. The browser applies them without a render, and they work before the page hydrates.

### Dynamic Values

Each distinct style object becomes its own class and rule. Use `css(...)` for styles that come from a small set of states, and the `style` prop for values that change continuously, such as progress, coordinates, or transforms:

```tsx
import { css } from 'remix/component'
import type { Handle } from 'remix/component'

function ProgressBar(handle: Handle<{ value: number }>) {
  return () => (
    <div
      mix={css({ height: '4px', background: '#6d28d9', transformOrigin: 'left' })}
      style={{ transform: `scaleX(${handle.props.value})` }}
    />
  )
}
```

During server rendering, Remix collects the generated rules, deduplicates them, and puts them in `<style data-rmx-style>` tags in the document head, so server-rendered pages are styled before any JavaScript loads.

### Combining Styles

`mix` can hold several `css(...)` styles, and each one keeps its own class. When two of them set the same property, their order in `mix` does not decide which one wins. Each class takes its place in the cascade the first time it's added to the page, so the winner depends on which style rendered first:

```tsx
import { css } from 'remix/component'

const buttonStyle = css({ background: 'gray' })
const dangerStyle = css({ background: 'red' })

function DeleteButton() {
  // The background depends on which style the page inserted first, not on this order
  return () => <button mix={[buttonStyle, dangerStyle]}>Delete</button>
}
```

Combine styles that set different properties, such as layout and appearance. For variants, put the variant in one style behind a selector, or pass different values to a single `css(...)` call:

```tsx
import { css } from 'remix/component'
import type { Handle } from 'remix/component'

function Button(handle: Handle<{ label: string; variant?: 'danger' }>) {
  return () => (
    <button
      data-variant={handle.props.variant}
      mix={css({
        background: 'gray',
        '&[data-variant="danger"]': {
          background: 'red',
        },
      })}
    >
      {handle.props.label}
    </button>
  )
}
```

### Cascade Layers

The component runtime emits generated `css(...)` rules inside the `rmx` cascade layer.

Unlayered CSS outranks layered CSS, so use explicit layer order when mixing generated styles with global styles. Put layers that should lose to generated styles before `rmx`:

```css
@layer base, rmx;

@layer base {
  button,
  input,
  textarea,
  select {
    font: inherit;
    margin: 0;
    padding: 0;
  }
}
```

For imported stylesheets, assign the layer in the import when your build supports it:

```css
@layer base, rmx;
@import './base.css' layer(base);
```

## Mixins

Mixins add behavior, attributes, and styles to a single host element through the `mix` prop. Pass one mixin, or an array that runs in order:

```tsx
<button type="button" mix={[buttonStyle, on('click', save)]}>
  Save
</button>
```

Remix includes these mixins, and [`createMixin()`](#custom-mixins) creates your own:

| Mixin                         | Use                                                                                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `on(type, handler, capture?)` | Attaches an event listener. See [Events](#events).                                                                                                                                                      |
| `ref(callback)`               | Calls `callback(node, signal)` when the element is inserted and aborts `signal` when it's removed. It doesn't run again on later renders, or when a keyed element is reclaimed before removal finishes. |
| `attrs(defaults)`             | Supplies default props. Each default applies only while the element's own value for that prop is `undefined`.                                                                                           |
| `link(href, options?)`        | Adds client navigation to an element, with link semantics for elements that aren't anchors.                                                                                                             |
| `css(styles)`                 | Applies a generated class. See [Styling](#styling).                                                                                                                                                     |

### Custom Mixins

`createMixin(setup, options?)` creates a mixin factory. `setup` runs once per mixin slot on a host, and can return a render function that receives the factory's arguments followed by the host's current props:

```tsx
import { createMixin, on } from 'remix/component'

const clickCount = createMixin<HTMLElement, [label: string]>((handle) => {
  let count = 0

  return (label) => (
    <handle.element
      aria-label={`${label}: ${count} clicks`}
      mix={on('click', () => {
        count++
        handle.update()
      })}
    />
  )
})

function SaveButton() {
  return () => (
    <button type="button" mix={clickCount('Save')}>
      Save
    </button>
  )
}
```

- Return `<handle.element />` with the props to add or override. They're merged over the host's current props, so there's no need to spread them. Return `handle.element` itself to leave the props unchanged.
- Mixins run in order, and each one sees the props produced by the mixins before it.
- Create mixin factories at module scope, and keep the order of mixins stable. Changing the setup function in a slot disposes that mixin and sets up its replacement.
- Setup and render run during server rendering by default. Put DOM access in lifecycle listeners or `handle.queueTask()`, which only run in the browser.

Mixin setup receives its own handle:

| Member                    | Use                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------- |
| `handle.element`          | The host element to return from render, to forward props, patch attributes, or add nested mixins. |
| `handle.update()`         | Renders the host's mixins again without rendering the owner component.                            |
| `handle.queueTask(task)`  | Runs `task(node, signal)` after pending DOM updates and commit callbacks.                         |
| `handle.signal`           | Aborted when this mixin slot is disposed, even if the host stays mounted.                         |
| `handle.id`               | An ID shared by the mixins bound to this host.                                                    |
| `handle.context`          | Reads context provided by an ancestor component.                                                  |
| `handle.frame`            | The frame containing the host.                                                                    |
| `handle.addEventListener` | Registers [lifecycle event](#lifecycle-events) listeners.                                         |

### Browser-Only Mixins

For behavior that doesn't affect server HTML, pass `{ ssr: false }` to skip setup and render on the server. The browser still initializes the mixin as usual, including during hydration:

```tsx
import { createMixin } from 'remix/component'

const focusOnInsert = createMixin<HTMLElement>(
  (handle) => {
    handle.addEventListener('insert', ({ node }) => node.focus())
  },
  { ssr: false },
)
```

- Only use `ssr: false` when skipping the mixin still leaves correct server HTML. Keep server rendering for mixins that supply initial attributes, ARIA props, styles, or nested mixins that affect the HTML. A server-rendered mixin can still return browser-only mixins, and the server skips those too.
- Options are read when the factory is created.
- The module containing the mixin, and the arguments passed to its factory, still run on the server. `ssr: false` skips setup and render, not the module.
- The built-in `on` and `ref` mixins use this option, because their work only runs in the browser.

### Lifecycle Events

Register lifecycle listeners in the setup function:

```tsx
import { createMixin } from 'remix/component'

const observeSize = createMixin<HTMLElement>((handle) => {
  let observer: ResizeObserver | undefined

  handle.addEventListener('insert', (event) => {
    observer = new ResizeObserver(([entry]) => {
      console.log(entry.contentRect.width, entry.contentRect.height)
    })
    observer.observe(event.node)
  })

  handle.addEventListener('remove', () => {
    observer?.disconnect()
  })
})
```

| Event          | When it fires                                                                                                          | Event fields                     |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `insert`       | After the mixin binds to its host, in the commit phase. This also runs when adding a mixin to an already-mounted host. | `node`, `parent`, optional `key` |
| `beforeUpdate` | Before DOM changes in the host's update scope. Use it to measure the previous layout.                                  | `node`                           |
| `commit`       | After DOM changes in the host's update scope. Use it to measure the new layout.                                        | `node`                           |
| `beforeRemove` | When host removal begins, while a mixin can still defer it.                                                            | `persistNode(callback)`          |
| `reclaimed`    | When a persisted keyed host returns before removal completes.                                                          | `node`, `parent`, optional `key` |
| `remove`       | When the mixin is disposed. This also runs when the mixin is removed or replaced while its host stays mounted.         | Standard `Event` fields          |

`beforeUpdate` and `commit` concern the containing update scope, so they can run when another element's update affects this host's layout. They are not a notification that this mixin's arguments changed.

Register work that delays host removal in `beforeRemove`, and release resources in `remove`. `remove` marks final disposal of the mixin slot, which doesn't guarantee the host has already been detached. Removing only a mixin from `mix` does not remove its host or provide a `persistNode` opportunity.

### Deferring Removal with `persistNode`

For ordinary exit animations, use [`animateExit`](https://github.com/remix-run/remix/blob/main/packages/ui/src/animation/README.md) from `@remix-run/ui/animation`, part of the separate `@remix-run/ui` package. Custom mixins can use the same underlying lifecycle API when they need control over teardown:

```tsx
import { createMixin } from 'remix/component'

const fadeOut = createMixin<HTMLElement>((handle) => {
  let node: HTMLElement

  handle.addEventListener('insert', (event) => {
    node = event.node
  })

  handle.addEventListener('beforeRemove', (event) => {
    event.persistNode(async (signal) => {
      if (signal.aborted) return
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

      let animation = node.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 150,
        fill: 'forwards',
      })
      let cancel = () => animation.cancel()
      signal.addEventListener('abort', cancel, { once: true })

      try {
        await animation.finished
      } finally {
        signal.removeEventListener('abort', cancel)
        animation.cancel()
      }
    })
  })
})

function Notice() {
  return () => (
    <p key="notice" mix={fadeOut()}>
      Settings saved.
    </p>
  )
}
```

- `beforeRemove` fires while the node is still in the DOM. Call `event.persistNode(callback)` synchronously from the listener. Making the listener itself `async`, returning a promise, or calling `preventDefault()` doesn't defer removal.
- The callback can be async. Remix removes the host once every registered callback settles. A thrown error or rejected promise ends that callback's hold without blocking the others, so handle errors inside the callback if they matter.
- The callback's signal is aborted when the pending removal is canceled or the host is torn down. The signal doesn't stop your work by itself. Check it before starting, and use it to cancel unfinished animations.
- If a host with the same key and type returns under the same parent before removal finishes, Remix reuses the persisted node and dispatches `reclaimed` instead of `remove`. Persistence works without a key, but reclaiming needs one.
- Without reclaiming, `beforeRemove` fires, the callbacks settle, then Remix removes the host and dispatches `remove`.
- Persist the outermost element being removed. Persisting a descendant doesn't keep a removed ancestor's subtree mounted, and tearing down an ancestor can abort a descendant's pending removal.

### Custom Events

An event mixin turns several low-level events into one semantic event. Define an event class, declare its type on `HTMLElementEventMap` so `on()` can type it, and dispatch it from the host:

```tsx
import { createMixin, on } from 'remix/component'

export const dragReleaseType = 'myapp:drag-release' as const

declare global {
  interface HTMLElementEventMap {
    [dragReleaseType]: DragReleaseEvent
  }
}

export class DragReleaseEvent extends Event {
  velocityX: number
  velocityY: number

  constructor(init: { velocityX: number; velocityY: number }) {
    super(dragReleaseType, { bubbles: true })
    this.velocityX = init.velocityX
    this.velocityY = init.velocityY
  }
}

export const dragRelease = createMixin<HTMLElement>((handle) => {
  let tracking = false
  let velocityX = 0
  let velocityY = 0
  let lastX = 0
  let lastY = 0
  let lastTime = 0

  return () => (
    <handle.element
      mix={[
        on('pointerdown', (event) => {
          if (!event.isPrimary) return
          tracking = true
          lastX = event.clientX
          lastY = event.clientY
          lastTime = event.timeStamp
          velocityX = 0
          velocityY = 0
          event.currentTarget.setPointerCapture(event.pointerId)
        }),
        on('pointermove', (event) => {
          if (!tracking) return
          // Velocity in pixels per second
          let elapsed = Math.max(1, event.timeStamp - lastTime) / 1000
          velocityX = (event.clientX - lastX) / elapsed
          velocityY = (event.clientY - lastY) / elapsed
          lastX = event.clientX
          lastY = event.clientY
          lastTime = event.timeStamp
        }),
        on('pointerup', (event) => {
          if (!tracking) return
          tracking = false
          event.currentTarget.dispatchEvent(new DragReleaseEvent({ velocityX, velocityY }))
        }),
      ]}
    />
  )
})
```

Consumers listen for it like any DOM event:

```tsx
<div
  mix={[
    dragRelease(),
    on(dragReleaseType, (event) => {
      console.log(event.velocityX, event.velocityY)
    }),
  ]}
/>
```

- Namespace event names, such as `myapp:drag-release`, to avoid collisions.
- Put the data consumers need on the event object.
- Keep state the gesture needs in setup scope, and clean up timers and global listeners in a `remove` listener.

### Mixin Protocol

Objects that hold state, methods, or child helpers alongside a mixin — such as DOM observers or headless UI parts — can implement the `[toMixin]()` protocol (`Mixable`) so callers can pass them directly to `mix`:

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
    <div mix={size}>{size.width > 0 && <Sparkline width={size.width} height={size.height} />}</div>
  )
}
```

- `[toMixin]()` may return any `MixInput`: a single descriptor, an array of descriptors, a falsy value to attach nothing, or another `Mixable`.
- `[toMixin]()` runs each time the element renders, so it can return updated mixins or a falsy value as state changes.
- `toMixin` is backed by `Symbol.for('remix.toMixin')`, so libraries and apps share the same protocol key across module boundaries.

## Rendering

The same component can render in the browser, on the server, or both:

- [`createRoot()`](#browser-roots) renders a tree in the browser.
- [`remix/component/server`](https://github.com/remix-run/remix/blob/main/packages/component/src/server/README.md) renders a tree to HTML with `renderToString()` or `renderToStream()`. Event handlers, queued tasks, and browser-only mixins don't run there.
- [`clientEntry()`](#client-entries) and [`run()`](#client-runtime) hydrate selected components of a server-rendered page, leaving the rest as plain HTML.

### Browser Roots

`createRoot(container)` renders a component tree into an element:

```tsx
import { createRoot } from 'remix/component'

import { SupportWidget } from './support-widget.tsx'

let root = createRoot(document.getElementById('support-widget')!)
root.render(<SupportWidget />)

window.addEventListener('pagehide', () => root.dispose(), { once: true })
```

| Member              | Use                                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `root.render(node)` | Renders a tree, reusing existing DOM and component instances. The first render hydrates any content already in the container. Pass `null` to remove the tree. |
| `root.reconcile()`  | Renders the most recently supplied tree again.                                                                                                                |
| `root.flush()`      | Applies pending DOM work and tasks synchronously, mainly for tests and integrations.                                                                          |
| `root.dispose()`    | Removes the tree and releases its listeners and component resources.                                                                                          |
| `error` event       | Dispatched when a component render or queued task fails.                                                                                                      |

`createRangeRoot([start, end])` works the same way, but owns only the nodes between two sibling boundary nodes instead of a whole container.

Both root functions accept a `trustedTypesPolicy` option for applications using an enforcing Trusted Types CSP. See [Trusted Types](#trusted-types) for policy creation and inheritance.

### Client Entries

`clientEntry(entryId, component)` marks a component that should hydrate in the browser when it appears in server-rendered HTML. To make the `LikeButton` from [Usage](#usage) interactive on a server-rendered page, wrap it and export the result:

```tsx
import { clientEntry } from 'remix/component'
import type { Handle } from 'remix/component'

export const LikeButton = clientEntry(
  import.meta.url,
  function LikeButton(handle: Handle<{ href: string; initialLikes: number }>) {
    // Same setup and render function as in Usage
  },
)
```

On the server, a client entry renders like any other component. Remix also serializes its props into the page, so [`run()`](#client-runtime) can load its module in the browser and hydrate the existing DOM in place.

- An entry ID has the form `moduleUrl#ExportName`. When it has no `#ExportName`, as with `import.meta.url`, Remix uses the component function's name, so give the function the same name as its export. Rendering throws when it can't determine an export name.
- The server renderer maps entry IDs to the URLs the browser loads. See `resolveClientEntry` in [`remix/component/server`](https://github.com/remix-run/remix/blob/main/packages/component/src/server/README.md).
- Each client entry hydrates on its own. A client entry inside another one can read its ancestor's context, but sibling client entries don't share context.
- Hydration adopts the server-rendered DOM. Remix patches mismatched attributes and adds missing ones, but leaves extra attributes alone. When an element's type doesn't match, Remix skips one node to look for a match, then recreates the element.
- Client entries inside a `data-rmx-preserve-dom` element hydrate normally, but stop receiving new server props on frame reloads. See [Preserving Client-Owned DOM](#preserving-client-owned-dom).

Client entry props cross from the server to the browser, so they must be serializable:

- strings, numbers, booleans, `null`, and `undefined`
- plain objects and arrays of serializable values
- JSX elements, including `<Frame>` elements, which are serialized as frame descriptors

Functions and class instances are rejected by the types. Pass plain data and URLs instead of database records or request objects.

Plain objects keep their data meaning even when they contain keys such as `$rmx`, `$rmxFrame`, `$rmxFragment`, or `$rmxMixin`. Create elements with JSX or `createElement()`; an object with the same fields as an element is still data. Object properties whose values are `undefined` are omitted during serialization, and `undefined` array entries become `null`, following JSON behavior.

Elements in props may use `css()` mixins. Other mixins, such as `on()`, `ref()`, animation mixins, and custom mixins from `createMixin()` (even ones that return `css()`), can't be serialized, and the client entry reports an error when it renders them. Render those elements inside the client entry instead.

### Client Runtime

`run()` starts the browser runtime. It hydrates every client entry in the document by calling `loadModule` for each component module, and handles [frames](#frames), [navigation](#navigation), and [prefetching](#prefetching). Call it once from your browser entry:

```tsx
import { run } from 'remix/component'

let app = run({
  async loadModule(moduleUrl, exportName) {
    let mod = await import(moduleUrl)
    return mod[exportName]
  },
})

app.addEventListener('error', (event) => {
  console.error(event.error)
})

await app.ready()
```

| Option                       | Use                                                                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `loadModule`                 | Required. Loads a client entry's module and returns the named export. Remix passes each module specifier unchanged.                                                            |
| `processClientEntryPreloads` | Receives module preloads discovered in frame responses before they're added to the document. Return the URLs that should stay as native `<link rel="modulepreload">` elements. |
| `resolveFrame`               | Fetches frame content for navigations and reloads. See [Resolving Frames](#resolving-frames).                                                                                  |
| `prefetch`                   | Replaces the default prefetch for `data-rmx-prefetch` links and `prefetch()` calls. See [Prefetching](#prefetching).                                                           |
| `trustedTypesPolicy`         | Application policy for HTML and script sinks in this runtime, its hydrated roots, nested frames, and default prefetching. See [Trusted Types](#trusted-types).                 |

The returned runtime emits `error` events for component errors, and has these members:

| Member          | Use                                                                                 |
| --------------- | ----------------------------------------------------------------------------------- |
| `app.ready()`   | Resolves after the document finishes hydrating.                                     |
| `app.flush()`   | Applies pending component updates synchronously, mainly for tests and integrations. |
| `app.dispose()` | Stops the runtime's listeners and disposes the top-level frame.                     |
| `app.frames`    | The top-level and named frames, like [`handle.frames`](#frame-handles).             |

### Trusted Types

To use `require-trusted-types-for 'script'` without a default policy, pass `trustedTypesPolicy` to `run()`, `createRoot()`, or `createRangeRoot()`. The application creates the policy, chooses its name, and lists that name in its CSP `trusted-types` directive. Remix uses it to approve strings before writing them to HTML and script sinks; it does not create a policy or sanitize application HTML.

This configuration approves only frame and prefetch HTML from sources the application already trusts, and import map JSON. It rejects raw HTML props and other script writes:

```ts
import { run } from 'remix/component'

let policy = window.trustedTypes?.createPolicy('app-runtime', {
  createHTML(html, purpose) {
    if (purpose === 'frame' || purpose === 'prefetch') return html
    throw new TypeError('Use a separate policy for raw HTML props')
  },
  createScript(json, purpose) {
    if (purpose !== 'import-map') throw new TypeError('Script text is not approved')
    JSON.parse(json)
    return json
  },
})

run({
  trustedTypesPolicy: policy,
  async loadModule(url, exportName) {
    return (await import(url))[exportName]
  },
})
```

The runtime's hydrated roots and nested frames inherit this policy. Independent browser roots accept their own policy:

```ts
import { createRoot, createRangeRoot } from 'remix/component'

let root = createRoot(container, { trustedTypesPolicy: policy })
let rangeRoot = createRangeRoot([start, end], { trustedTypesPolicy: policy })
```

A root created with `{ frame: app.frames.top }` inherits that frame's policy unless it supplies its own `trustedTypesPolicy`. A root created independently does not inherit the policy from `run()` or another root in the document.

The default prefetch strategy started by `run()` uses its policy for `prefetch()` and `data-rmx-prefetch` links. `defaultPrefetch()` also uses the active runtime's default strategy, including when called from a custom `run({ prefetch })` callback. Its overrides do not accept a policy, and it does not inherit policies from independent roots. Without an active `run()` under an enforcing Trusted Types CSP with no default policy, HTML can still be fetched, but parsing fails and asset discovery and `processFrame` are skipped.

Send an enforcing response header that permits the application policy:

```http
Content-Security-Policy: require-trusted-types-for 'script'; trusted-types app-runtime;
```

The example relies on the [frame content trust contract](#trusted-content-and-module-loading). Same-origin user content still needs validation or sanitization before the resolver returns it. Frame input includes parser chunks and internal inert SVG script shells. A sanitizer that removes scripts, styles, import maps, or streaming markers changes application behavior; applying `setHTML()` to every frame is not a compatible replacement. Initial server HTML is parsed by the browser without calling the policy. Policies do not replace `script-src`, `style-src`, or nonce checks.

Frame updates to iframe `srcdoc` or protected script attributes request the `'raw-html'` or `'script'` purposes too. Extend the example's policy when your trusted frame responses need those updates.

Native trusted values are passed to their sinks without converting them back to strings or asking the configured policy to approve them again. For example, pass a `TrustedHTML` produced by your application's sanitizer policy directly:

```tsx
function RichText(handle: Handle<{ html: TrustedHTML }>) {
  return () => <article innerHTML={handle.props.html} />
}
```

Equivalent native values of the same trusted type avoid repeated DOM writes. Switching between `unsafeHTML(string)` and native `TrustedHTML` still applies the new value and any required policy conversion.

Raw HTML props also include iframe `srcDoc` and `srcdoc`. `unsafeHTML(string)` remains supported, but under enforcement its string needs approval through `createHTML(value, 'raw-html')`. Native `TrustedScriptURL` values are accepted by a script's `src` prop.

HTML script data blocks with a non-JavaScript MIME type, such as `application/json` or `application/ld+json`, keep ordinary text rendering. Active script types still request `createScript` approval, including when a data block changes to an active type without changing its text.

Use a single string child for active script text. Other children are not converted, so Remix logs a warning when a policy is configured. The `text` and `textContent` props do not use the configured script conversion.

| Method            | Purpose        | Input                                                     |
| ----------------- | -------------- | --------------------------------------------------------- |
| `createHTML`      | `'raw-html'`   | Raw HTML props and reconciled iframe `srcdoc` attributes. |
| `createHTML`      | `'frame'`      | Frame/document parser input and inert SVG script shells.  |
| `createHTML`      | `'prefetch'`   | Inert HTML parsed for prefetch discovery.                 |
| `createScript`    | `'import-map'` | Import map JSON installed before loading client entries.  |
| `createScript`    | `'script'`     | Active script text and copied script-valued attributes.   |
| `createScriptURL` | `'script'`     | Script source attributes.                                 |

You can pass a native `TrustedTypePolicy` directly or provide a `TrustedTypesPolicy` object whose methods delegate to separate native policies. Every conversion must return the corresponding native trusted value. Exceptions remain effective: rendering or frame loads fail, and speculative prefetching skips a rejected response. Missing optional script conversions leave their sinks subject to the browser's enforcement. Client-entry module imports remain controlled by `loadModule`.

Each runtime or root keeps the policy passed at creation. Applications can share a policy or give independent roots different policies. Without a policy, string writes remain subject to the document's CSP. Browsers without the Trusted Types API retain the existing string behavior and do not call these conversions. They do not gain Trusted Types enforcement from this option.

If you use `remix/multiple-import-maps-polyfill`, its maintained loader has a separate named policy, `remix/multiple-import-maps-polyfill`. Permit that name in `trusted-types` as well. It does not consume the `trustedTypesPolicy` option; its policy handles its own feature detection and module-loader sinks.

### Trusted Content and Module Loading

The initial document and HTML returned by `resolveFrame` are trusted application content. They can select client entry modules and contribute import maps, styles, and nested frames. Only return HTML from sources the application trusts to run code in the current page. The default resolver restricts requests and redirects to the document origin, but Remix does not sanitize the returned HTML, and same-origin user-generated content is not implicitly safe.

Remix passes each serialized module specifier unchanged to `loadModule`. The loader decides how to resolve it, so client entries can use CDN URLs, development server URLs, or bare specifiers resolved through import maps. With `import(moduleUrl)`, relative specifiers resolve from the module containing that import, subject to the document's import map. Applications that restrict module sources should enforce that policy in their loader before importing code.

Client entries introduced after the initial document may depend on import maps added at runtime. When targeting browsers without native support for multiple import maps, use `remix/multiple-import-maps-polyfill` to load these modules and process their preloads:

```tsx
import {
  detectMultipleImportMapSupport,
  importModule,
  preloadShim,
} from 'remix/multiple-import-maps-polyfill'
import { run } from 'remix/component'

let app = run({
  async loadModule(moduleUrl, exportName) {
    let module = await importModule(moduleUrl)
    let Component = module[exportName]
    if (typeof Component !== 'function') {
      throw new Error(`Unknown component: ${moduleUrl}#${exportName}`)
    }
    return Component
  },
  async processClientEntryPreloads(preloads) {
    if (await detectMultipleImportMapSupport()) return preloads

    preloadShim(preloads)
    return []
  },
})
```

## Frames

`<Frame>` renders the HTML of another route into the current page. By default, without a `fallback`, the frame blocks until its content resolves. With one, the fallback renders first and the frame's content streams in when it's ready:

```tsx
import { Frame } from 'remix/component'
import type { Handle } from 'remix/component'

function AlbumPage(handle: Handle<{ albumId: string }>) {
  return () => (
    <main>
      <h1>Album</h1>
      <Frame
        name="recommendations"
        src={`/albums/${handle.props.albumId}/recommendations`}
        fallback={<p>Loading recommendations…</p>}
      />
    </main>
  )
}
```

| Prop       | Use                                                                               |
| ---------- | --------------------------------------------------------------------------------- |
| `src`      | Required. The URL whose HTML the frame renders and reloads.                       |
| `name`     | Lets links, forms, and `handle.frames.get(name)` target the frame.                |
| `loading`  | `'eager'` (default) loads immediately. `'lazy'` waits until near the viewport.    |
| `fallback` | Content to render while pending. Lazy loading observes its rendered elements.     |
| `on`       | Event handlers for events dispatched from the frame element, keyed by event type. |

Frame content can contain other frames and client entries.

- **Server render:** The server renderer fetches frame content through its `resolveFrame` option and streams it into the HTML. See [`remix/component/server`](https://github.com/remix-run/remix/blob/main/packages/component/src/server/README.md).
- **In the browser:** `run()` hydrates the client entries inside each frame and waits for frames that are still streaming. A `<Frame>` first rendered in the browser fetches its content through the [frame resolver](#resolving-frames).
- **Reload:** `frame.reload()` fetches the frame's `src`, reconciles the new content into the DOM, and passes updated props to the client entries inside it.
- **Removal:** When a frame is removed, its client entries are cleaned up and nested frames are disposed.

With `renderToStream()`, a non-blocking frame's resolved HTML arrives in a `<template>`. The browser runtime swaps it in, so the fallback stays visible when JavaScript cannot run. Render content that must appear without scripts directly in the page or in a blocking frame.

### Lazy Loading

Use `loading="lazy"` for content farther down the page. The server renders only the fallback, and the browser resolves the frame when it approaches the viewport:

```tsx
<Frame
  src="/albums/recommendations"
  loading="lazy"
  fallback={<section mix={css({ minHeight: '20rem' })}>Loading recommendations…</section>}
/>
```

The loading boundary extends one viewport height above and below the viewport and one viewport width to either side. It updates when the viewport resizes.

To defer loading until near the viewport, provide a fallback that renders at least one DOM element for the browser to observe. Give it enough space to represent the pending content and reduce layout shifts. If the fallback renders only text or nothing, the browser logs a warning and loads the frame immediately. The runtime does not insert a placeholder element.

Lazy loading requires `run()` in the browser, and deferred frames do not delay `app.ready()` or ancestor navigation completion. Browsers without `IntersectionObserver` load them immediately.

Once loaded, the content stays mounted when it leaves the viewport. Ancestor reloads refresh loaded lazy frames in the background, keeping their content visible until the new response arrives. Changing `loading` to `'eager'` starts a deferred load immediately. Explicit `frame.reload()`, `frame.replace()`, and targeted navigations also take effect immediately.

If a navigation cancels an unresolved lazy load, the frame resumes observing the viewport so it can load again when nearby. The fallback stays mounted until replacement content starts rendering. Initial viewport loads and viewport retries do not start a new `reloadStart`/`reloadComplete` pair.

### Nested Frames

Frames can nest. Each frame owns its own region of the DOM and hydrates its client entries independently:

```tsx
import { Frame } from 'remix/component'

function App() {
  return () => <Frame src="/outer" fallback={<div>Loading outer...</div>} />
}

// The /outer route renders:
function OuterFrame() {
  return () => (
    <div>
      <h2>Outer</h2>
      <Frame src="/inner" fallback={<div>Loading inner...</div>} />
    </div>
  )
}
```

Nested frames stream independently. The outer frame can resolve and render while the inner frame is still loading.

### Frame Handles

Components reach frames through `handle.frame`, the frame that contains the component, and `handle.frames`. Each frame handle has these members:

| Member                   | Use                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `frame.src`              | The source the next reload uses. Assigning it alone doesn't load content or change history.                                               |
| `frame.reload(options?)` | Fetches the frame's source through the resolver and reconciles the result. See [Reloading Frames](#reloading-frames).                     |
| `frame.replace(content)` | Renders trusted HTML, a byte stream, or a Remix node directly, without calling the resolver or changing the source. HTML isn't sanitized. |
| `reloadStart` event      | Dispatched when a direct or ancestor-driven reload starts, as a `FrameReloadStartEvent`. See [Following a Reload](#following-a-reload).   |
| `reloadComplete` event   | Dispatched when the active reload ends, including cancellation or failure. Superseded requests don't emit it.                             |

Use `handle.frames.top` when a nested component needs to reload the whole page instead of only its nearest frame:

```tsx
import { on } from 'remix/component'
import type { Handle } from 'remix/component'

function RefreshAllButton(handle: Handle) {
  return () => (
    <button
      type="button"
      mix={on('click', async () => {
        await handle.frames.top.reload()
      })}
    >
      Refresh everything
    </button>
  )
}
```

`handle.frames.get(name)` finds a mounted frame by name. If several mounted frames share a name, it returns the most recently mounted one.

### Reloading Frames

`frame.reload()` fetches the frame's source again. Pass options to reload another source or send a request body without changing browser history:

```tsx
// Inside an event handler
await handle.frame.reload({ src: '/account/edit' })

let body = new FormData()
body.set('displayName', 'Ada')
await handle.frame.reload({
  src: '/account/edit',
  method: 'post',
  body,
})
```

- `src` becomes the source for later reloads.
- Pass `FormData` as `body` to submit fields. Omitting `body` sends no request body, including on later reloads after a POST.
- The method defaults to GET. For GET reloads, the fields replace the source's query. Repeated fields and the URL fragment are preserved, and the resulting URL becomes the source for later reloads.
- POST defaults to `application/x-www-form-urlencoded`. Use `encType` to select `multipart/form-data` or `text/plain`. For `multipart/form-data`, Fetch generates the boundary. URL-encoded and plain-text submissions use file names in place of file contents and normalize line breaks to CRLF.
- Methods and encodings are case-insensitive, and unsupported values use the defaults.
- Each reload makes one resolver request. Custom resolvers receive the requested `src`, `method`, and `signal`, plus `formData` and a normalized `encType` for POST.
- Redirect responses render their final content without changing the frame's requested source or the browser URL.
- A newer reload cancels earlier client work for that frame, including pending requests and streamed content. Cancelling client work can't undo a mutation the server has already performed.

Reloads don't run constraint validation or dispatch a submit event. To reload with a form's values, validate and build the form data yourself:

```tsx
// `form` is the form element, and `saveButton` is its submit button
if (form.reportValidity()) {
  await handle.frame.reload({
    src: form.action,
    method: form.method,
    encType: form.enctype,
    body: new FormData(form, saveButton),
  })
}
```

### Following a Reload

`reloadStart` is a `FrameReloadStartEvent`, which describes the effective request and how the reload ends. Its request fields correspond to `frame.reload()` options, with `body` exposed as `formData` and GET fields included in `src`:

| Property    | Value                                                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src`       | The initiating reload's source, including any GET submission query. Relative values use the document base URL, as with `frame.reload()`.                                 |
| `method`    | The effective request method in lowercase: `get` or `post`.                                                                                                              |
| `encType`   | The effective POST encoding: `application/x-www-form-urlencoded` (default), `multipart/form-data`, or `text/plain`. `null` for GET.                                      |
| `formData`  | The submitted entries for a non-GET form submission or a POST `reload()`, otherwise `null`.                                                                              |
| `element`   | The initiating `HTMLAnchorElement`, `HTMLAreaElement`, `SVGAElement`, or `HTMLFormElement`. `null` for `frame.reload()`, programmatic navigation, and history traversal. |
| `submitter` | The actual submit button, or `null` when there is no submitter.                                                                                                          |
| `finished`  | A `Promise<AbortSignal>` that follows this reload like `frame.reload()`. Rejects on failure.                                                                             |

`event.finished` follows the same contract as `frame.reload()`:

| Outcome                               | `finished`                         |
| ------------------------------------- | ---------------------------------- |
| Content rendered                      | Resolves with the reload's signal. |
| Reload failed                         | Rejects with the original failure. |
| Cancelled, replaced, or frame removed | Resolves with an aborted signal.   |

For a direct reload, `await event.finished` and `await frame.reload()` return the same signal. It can become aborted later when another reload starts or the frame is disposed. Catch failures with `try`/`catch`; cancellation does not reject, so no error-name check is needed.

Rendering a validation response counts as a completed reload. The response carries its field errors.

Descendant frames inherit the initiating request and origin details while their `finished` promises track their own reloads. A replaced reload gets no `reloadComplete`, so follow `finished` to learn how a particular reload ended. Use `reloadStart` for every reload of a frame, or `rmx:navigation` for a link's or form's own navigations.

### Following a Navigation

<a id="following-a-form-submission"></a>

`on('rmx:navigation', handler, captureBoolean?)` follows links and form submissions that start Remix frame reloads. Its handler receives a typed `NavigationEvent`, with the host inferred as `event.currentTarget`. Listen on an HTML or SVG link, an image-map area, a submit button, or a form. A listener on an ancestor also receives bubbling navigations from those elements.

To display submitted values while a save is pending:

```tsx
import { clientEntry, on } from 'remix/component'
import type { NavigationEvent, Handle } from 'remix/component'

export const TitleForm = clientEntry(
  import.meta.url,
  function TitleForm(handle: Handle<{ action: string; title: string }>) {
    let submission: NavigationEvent | undefined
    let failed = false

    return () => (
      <form
        method="post"
        action={handle.props.action}
        mix={on('rmx:navigation', async (event, signal) => {
          submission = event
          failed = false
          handle.update()
          try {
            await event.finished
          } catch {
            if (!signal.aborted) failed = true
          }
          if (signal.aborted) return
          submission = undefined
          handle.update()
        })}
      >
        <input name="title" aria-label="Title" defaultValue={handle.props.title} />
        <button type="submit">Save</button>
        <p role="status">
          {submission
            ? `Saving ${submission.formData?.get('title')}…`
            : failed
              ? 'Couldn’t save. Try again.'
              : ''}
        </p>
      </form>
    )
  },
)
```

The handler's signal aborts on the host's next navigation event or removal, so the check prevents stale updates. A cancelled navigation resolves `finished` with an aborted signal, letting this example clear pending state without showing a failure. For success-only behavior such as announcing “Saved!”, use `let navigationSignal = await event.finished` and check `navigationSignal.aborted` first. If submitting removes the form itself, listen on an ancestor that stays mounted.

The event extends `Event` with the [initiating reload request details](#following-a-reload). Its `to` is the initial browser destination and stays unchanged through redirects. Its `finished` promise waits through rendering, followed redirects, and navigation scroll and focus handling. It resolves with an aborted signal on cancellation or replacement and rejects on failure. On success, the signal returned by `finished` stays active after later navigations; `reloadStart.finished` tracks only the frame reload and can finish earlier. `element` identifies the initiating `HTMLAnchorElement`, `HTMLAreaElement`, `SVGAElement`, or owning `HTMLFormElement`, including when its submitter is external or detached, and is `null` for programmatic navigation and history traversal. `submitter` is present when a form has an actual submit button. `formData` and `encType` are optional and only present for POST submissions; GET values are encoded in `frameSrc`, the source passed to the initiating `resolveFrame` call (`src` on `reloadStart`).

- Remix dispatches the event when it accepts the navigation, before `reloadStart`. Redirects do not dispatch another event. It starts on the link or submit button and bubbles, or starts on the form when there is no submitter, including `requestSubmit()` and `form.submit()` without one.
- An external or detached submitter receives a non-bubbling event, followed by a separate bubbling event on its owning form. Capture listeners on shared ancestors can receive both; bubbling listeners receive the form's event once.
- The event is noncancelable. Cancel through native `click` or `submit`; `stopPropagation()` still controls delivery of `rmx:navigation`.
- Navigations without a triggering element, such as `navigate()` and Back/Forward, dispatch directly on `window` with `element: null`. Listen on `window` in capture mode to observe all frame navigations.
- Independent `frame.reload()`, `updateUrl()`, initial hydration, and links or forms that load a new document don't dispatch it.

For a link-adjacent loading indicator, use the same pattern on an anchor:

```tsx
<a
  href="/products"
  mix={on('rmx:navigation', async (event, signal) => {
    pending = true
    handle.update()
    try {
      await event.finished
    } catch {
      // The runtime reports navigation failures.
    }
    if (signal.aborted) return
    pending = false
    handle.update()
  })}
>
  Products {pending ? 'Loading…' : ''}
</a>
```

### Resolving Frames

Pass a custom `resolveFrame` to `run()` and delegate to `defaultResolveFrame(src, options?, overrides?)` to customize requests without copying form encoding or response handling. For example, use the browser HTTP cache for Back/Forward navigations:

```ts
import { defaultResolveFrame, run } from 'remix/component'

run({
  async loadModule(moduleUrl, exportName) {
    let mod = await import(moduleUrl)
    return mod[exportName]
  },
  resolveFrame(src, options) {
    return defaultResolveFrame(src, options, {
      fetch(url, init) {
        return fetch(url, {
          ...init,
          cache: options?.navigationType === 'traverse' ? 'force-cache' : 'default',
        })
      },
    })
  },
})
```

`force-cache` can reuse stale responses and falls back to the network on a cache miss. The server must allow storage with suitable `Cache-Control` and `Vary` headers. Decide when to bypass the cache after mutations or changes to the signed-in user.

`options.navigationType` is the original navigation's effective `push`, `replace`, `traverse`, or `reload` behavior. `options.from` is the native `NavigationHistoryEntry` being left when it started. Client frames loaded while rendering the response inherit both fields. Independent loads and `frame.reload()` leave both undefined, even while another navigation is active. Redirects preserve the original metadata; the commit callback's `to` identifies the resolved destination.

The `fetch` override receives an absolute URL string without a fragment and an always-present `RequestInit`, including the encoded form body, frame headers, abort signal, and `same-origin` mode. Relative sources resolve against `document.baseURI`. Forward these settings as in the example to preserve the default request behavior. The resolver validates the returned response. Custom fetch implementations own any changes to request and redirect policies.

For application-managed storage with the Cache API, construct `new Request(url, init)` as a cache key and return a stored `Response`. The app owns cache writes, invalidation, and partitioning by user.

#### Default Resolver Behavior

`run()` uses `defaultResolveFrame` unless you supply `resolveFrame`. It resolves client-created frames, lazy frames approaching the viewport, `frame.reload()`, and intercepted link and form navigations. Pending eager frames from the server are filled by streamed HTML; normal document loads do not use the resolver.

Every request sends `X-Remix-Frame: true`. Named frames also send `X-Remix-Target`; top-frame and unnamed frame requests omit it. The route decides whether to return a document or a fragment. Include any context about the containing page in the frame's `src`.

- GET form values are already encoded in `src`. POST submissions use `URLSearchParams` for `application/x-www-form-urlencoded`, CRLF-delimited text for `text/plain`, or `FormData` for `multipart/form-data`. Fetch generates multipart boundaries.
- The resolver accepts `2xx` responses and HTML `3xx` or `4xx` responses, matching `text/html` case-insensitively. It rejects other `3xx` or `4xx` responses and all `5xx` responses with their status and status text.
- The default fetch uses `same-origin` mode, which rejects cross-origin sources and redirects even when the destination allows CORS.

To use another body encoding or response policy, provide `resolveFrame` without delegating. It can return frame content directly or a `Response` with any status to stream its body. When Fetch follows a redirect, frames other than the top frame render the final content without changing the frame source or browser URL.

#### Wrapping Frame Commits

Use the `commit` override to wrap rendering in a same-document view transition. This example assumes every subframe has a nonempty name, so a missing `target` identifies the top frame. It animates push, replace, and Back/Forward navigations, while reloads and independent frame updates commit immediately:

```ts
import { defaultResolveFrame, run } from 'remix/component'

run({
  async loadModule(moduleUrl, exportName) {
    let mod = await import(moduleUrl)
    return mod[exportName]
  },
  resolveFrame(src, options) {
    let navigationType = options?.navigationType
    let animate = !options?.target && navigationType !== undefined && navigationType !== 'reload'

    return defaultResolveFrame(src, options, {
      async commit(commitFrame, { signal }) {
        if (
          !animate ||
          !document.startViewTransition ||
          matchMedia('(prefers-reduced-motion: reduce)').matches ||
          signal.aborted
        ) {
          return commitFrame()
        }

        let viewTransition = document.startViewTransition(commitFrame)
        let skip = () => viewTransition.skipTransition()
        signal.addEventListener('abort', skip, { once: true })
        void viewTransition.ready.catch(() => {})

        try {
          await viewTransition.finished
        } finally {
          signal.removeEventListener('abort', skip)
        }
      },
    })
  },
})
```

The `fetch` and `commit` overrides can be supplied together. Return the response from `defaultResolveFrame` directly; cloning or replacing it loses the commit callback.

`commit(commitFrame, { to, response, signal })` runs before the response body is consumed. `to` is the frame destination after redirects, including application-managed redirects whose response has no URL. Without a redirect, it is the requested source. Use `to` for destination-specific animation decisions; `options.navigationType` and `options.from` still describe the original navigation.

`commitFrame()` starts rendering once. Its promise waits for rendering and, for navigation-driven loads, the enclosing navigation's URL, scroll, and focus handling, including a followed redirect's replacement navigation. Independent frame loads wait only for their own rendering. Navigation does not wait for the callback's post-commit animation.

The callback's `signal` aborts when the update is superseded or disposed, including during an animation. Cancellation releases a pending `commitFrame()` and prevents a late call from rendering stale content.

Returning or throwing without calling `commitFrame()` falls back to the default commit. Callback errors are reported on the runtime; rendering failures reject `commitFrame()`. A callback that stays pending without calling `commitFrame()` holds the update until cancellation.

Shared elements need a unique `view-transition-name` within each captured page. An outgoing card and its destination image share a name, but two cards on the same page cannot. If a product appears more than once, name only the participating card before starting the transition and leave the others unnamed (`view-transition-name: none`). Duplicate names cause the browser to skip the animation; `view-transition-class` shares styles across elements with different names. See [the browser's naming rules](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/view-transition-name).

To wait for destination images before capturing the new snapshot, replace `document.startViewTransition(commitFrame)` inside the example's `commit` callback with the following. Keep its abort listener and cleanup:

```ts
let viewTransition = document.startViewTransition(async () => {
  await commitFrame()
  if (signal.aborted) return

  let images = document.querySelectorAll<HTMLImageElement>('img[data-view-transition-image]')
  await Promise.allSettled(Array.from(images, (image) => image.decode()))
})
```

Add the application-defined `data-view-transition-image` attribute only to images needed for the snapshot, such as the destination's main product image. `Promise.allSettled()` handles decode failures. Preloading can reduce the wait but does not guarantee decoding has finished.

Response bodies remain streamed. A slow body or image decode can delay the snapshot or cause the browser to skip the animation. Avoid awaiting `requestAnimationFrame` inside the update callback: rendering is paused and may prevent it from running.

### Preserving Client-Owned DOM

Use `data-rmx-preserve-dom` on the smallest element whose live DOM should belong to client code after the initial render, such as a custom element or third-party widget:

```tsx
<pagefind-ui data-rmx-key="search" data-rmx-preserve-dom>
  <button type="button">Search</button>
</pagefind-ui>
```

- The runtime still renders the element's children during server rendering and hydrates any initial client entries inside it. The attribute only affects later frame reloads. When incoming frame HTML has `data-rmx-preserve-dom` on a matched element, the runtime keeps that element's current attributes and children instead of applying incoming changes below it.
- Add `data-rmx-key` when the element can move among siblings, so reloads match the same live element before falling back to matching by position.
- Avoid wrapping Remix-owned UI that should keep receiving server-driven frame updates. A client entry inside `data-rmx-preserve-dom` hydrates from the initial HTML, but later frame reloads won't patch new server-rendered children or props through the preserved element. Put the client entry outside the preserved element when it needs future frame data, or put `data-rmx-preserve-dom` inside the client entry around only the imperative DOM.

### Preserving Client-Owned Attributes

Use `data-rmx-preserve-attrs` when client code owns only specific attributes, such as a theme set on `<html>`:

```html
<html lang="en" data-rmx-preserve-attrs="data-theme"></html>
```

- On frame reloads, the space-separated attribute names in the incoming HTML keep their live values, or their absence. Other attributes and children reconcile normally.
- Each listed attribute is preserved as a whole, so listing `class` keeps all of its current tokens without merging server classes.
- Removing a name from the incoming list returns that attribute to normal reconciliation immediately. An empty or omitted list uses normal reconciliation.
- It works on any matched element, but doesn't prevent removal or replacement, and doesn't preserve descendants. Initial rendering and hydration are unchanged.

## Navigation

The runtime represents the current document as `app.frames.top` and intercepts eligible same-origin links and forms through the browser's Navigation API. Those navigations fetch HTML with the frame resolver and update the existing document in place instead of loading a new document. This applies even when the page only uses `clientEntry()` and doesn't render an explicit `<Frame>`.

Frame navigation requires both `window.navigation` and `NavigateEvent.sourceElement`. Browsers missing either capability use document navigation for links, forms, and `navigate()`. Hydration and explicit frame reloads still work.

### Links and Forms

Links and forms remain ordinary HTML elements before the runtime starts. These attributes change how the runtime handles them:

| Attribute                        | Effect                                                                                                                                                                |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `data-rmx-target="name"`         | Loads the destination into the named frame instead of the whole page. The address bar still moves to `href`, and an unmatched name falls back to document navigation. |
| `data-rmx-src="url"`             | Fetches a different same-origin URL for the targeted frame, while `href` or `action` stays the browser destination.                                                   |
| `data-rmx-document`              | Leaves the navigation to the browser as a full document load.                                                                                                         |
| `data-rmx-history`               | `push` or `replace`. Controls how the navigation updates history, and can override the automatic replacement used for non-GET form submissions to the current URL.    |
| `data-rmx-reset-scroll="manual"` | Disables the automatic scroll reset.                                                                                                                                  |
| `data-rmx-reset-focus="manual"`  | Disables the automatic focus reset.                                                                                                                                   |
| `data-rmx-prefetch`              | `intent` or `viewport`. Starts loading the destination early. See [Prefetching](#prefetching).                                                                        |

```tsx
import { Frame } from 'remix/component'

function AccountPage() {
  return () => (
    <>
      <Frame name="account" src="/account/edit" />
      <form action="/account/edit" method="post" data-rmx-target="account">
        <label for="display-name">Display name</label>
        <input id="display-name" name="displayName" required />
        <button type="submit">Save</button>
      </form>
    </>
  )
}
```

- Every `data-rmx-src` override must resolve to the document origin, using `document.baseURI` for relative URLs.
- Links with an explicit `referrerpolicy`, and links or forms with `rel="noreferrer"`, use document navigation so the browser applies their referrer restrictions.
- Browsers ignore `data-rmx-history` without the client runtime and use their normal history behavior.
- Scroll and focus controls accept the Navigation API values `"after-transition"` (the default) and `"manual"`. The equivalent options for `navigate()` and `link()` are `resetScroll: 'manual'` and `resetFocus: 'manual'`. Boolean options and `"true"`/`"false"` attribute values are still supported, where `true` means `"after-transition"` and `false` means `"manual"`.

Forms keep native behavior:

- Constraint validation still runs before submission.
- Submitter overrides such as `formmethod`, `formenctype`, and `formtarget` take precedence over the form's attributes.
- Cross-origin submissions, `method="dialog"`, and `target="_blank"` are left to the browser.
- GET form values arrive in `src`. Non-GET forms pass `formData`, `method`, and `encType` to the resolver.
- Non-GET `FormData` is used only for the active request and isn't kept in history.

### Navigating from Code

Call `navigate(href, options?)` to navigate from a script, and add the `link(href, options?)` mixin to make an element that isn't an anchor behave like a link:

```tsx
import { link, navigate, on } from 'remix/component'
import type { Handle } from 'remix/component'

function AlbumCard(handle: Handle<{ href: string; title: string }>) {
  return () => (
    <article mix={link(handle.props.href)}>
      <h2>{handle.props.title}</h2>
    </article>
  )
}

function SortSelect(handle: Handle<{ hrefs: Record<string, string> }>) {
  return () => (
    <select
      aria-label="Sort albums"
      mix={on('change', (event) => {
        navigate(handle.props.hrefs[event.currentTarget.value], { history: 'replace' })
      })}
    >
      <option value="title">Title</option>
      <option value="year">Year</option>
    </select>
  )
}
```

- Both accept the same options: `target` and `src` to load a named frame, `history` (`'push'` or `'replace'`), and `resetScroll` and `resetFocus`. They match the `data-rmx-*` attributes above.
- `navigate()` returns a promise that settles when the Navigation API transition finishes. Invalid or cross-origin destinations, and targets that don't match a mounted frame, fall back to document navigation. Both `navigate()` and `link()` accept relative or external URLs, so validate any user-supplied destinations before passing them.
- On anchors and `<area>` elements, `link()` sets `href` and the matching `data-rmx-*` attributes. On other elements it adds `role="link"`, makes the element focusable, sets `type="button"` on buttons, handles Enter, and opens the destination in a new tab for Ctrl-click, Cmd-click, and middle clicks.

### Updating the URL

Use `updateUrl(href, options?)` to reflect state the page already displays, such as a selected product variant:

```ts
import { updateUrl } from 'remix/component'

let signal = await updateUrl('/products/shirt?color=blue')
await updateUrl('/products/shirt?color=red', { history: 'push' })
```

The update replaces the current history entry by default; `history: 'push'` adds one. It preserves scroll, focus, and history state without fetching or rendering, and keeps the top-frame source in sync for later reloads.

Calls wait for active navigation. Only the latest waiting call applies, and its captured browser URL must remain current. The promise resolves with an `AbortSignal`, aborted if the update was canceled, superseded, or invalidated by navigation; otherwise it stays non-aborted. Actual failures reject. Pass `{ signal: handle.signal }` to cancel stale work without aborting navigation.

Native interception of these URL updates is unsupported (`NotSupportedError`) and may still commit the URL. Don't await `updateUrl()` inside the active transition's interception handler. Without frame navigation, applications restore displayed state on Back/Forward themselves.

### Opting Out

To keep every link and form as a document navigation while still hydrating client entries and using explicit frames, register a listener before calling `run()`:

```ts
window.navigation?.addEventListener('navigate', (e) => e.stopImmediatePropagation())
```

This prevents Remix from intercepting Navigation API events. Explicit frame reloads such as `handle.frame.reload()` still use the frame resolver.

### Prefetching

Add `data-rmx-prefetch` to a link to load its destination before navigation:

```html
<a href="/products/shirt" data-rmx-prefetch="intent">Shirt</a>
<a href="/products/hat" data-rmx-prefetch="viewport">Hat</a>
```

`intent` starts after 100ms of hover or focus, or immediately on press. `viewport` starts once per mounted link and destination, after scrolling has stopped for 150ms and the link is still visible. Pending viewport triggers pause while the document is hidden and recheck visibility when it returns.

For application triggers, import `prefetch` from `remix/component` and call `prefetch(src, { target, signal })` or `prefetch(anchor, { signal })`. Anchor calls use the link's navigation source and frame target; they require no prefetch marker and accept no destination overrides. `prefetch()` returns `void`.

Remix skips document-navigation links, downloads, links with an explicit `referrerpolicy` or `rel="noreferrer"`, targets other than `_self`, and named-frame links whose frame isn't mounted. Automatic triggers also honor Save-Data and `slow-2g` or `2g` connections; imperative calls bypass that network check.

HTML requests are same-origin `GET`s with low priority, frame navigation headers, and `X-Remix-Prefetch: true`. Remix skips unsuccessful or non-HTML responses and waits for browser idle time before parsing, with a one-second timeout and a timer fallback.

#### Discovered Assets

Remix scans the inert HTML and nested template contents for these declarations:

| Declaration in frame HTML                                                 | Generated hint (same URL)           |
| ------------------------------------------------------------------------- | ----------------------------------- |
| `<link rel="modulepreload" href="…">`                                     | `<link rel="prefetch" as="script">` |
| `<link rel="stylesheet" href="…">`                                        | `<link rel="prefetch" as="style">`  |
| `<link rel="preload" as="script" href="…">`                               | `<link rel="prefetch" as="script">` |
| `<link rel="preload" as="style" href="…">`                                | `<link rel="prefetch" as="style">`  |
| `<link rel="preload" as="image" href="…">` without nonblank `imagesrcset` | `<link rel="prefetch" as="image">`  |
| `<link rel="preload" as="font" href="…">`                                 | `<link rel="prefetch" as="font">`   |
| `<link rel="preload" as="fetch" href="…">`                                | `<link rel="prefetch" as="fetch">`  |

Declarations need a nonblank, valid HTTP(S) `src` or `href`, resolved against the response URL and its first `<base href>`. Cross-origin assets are allowed.

All generated hints set `fetchpriority="low"` and preserve applicable CORS, integrity, and referrer settings. Assets already in the current document or being prefetched are deduplicated when their URL, destination, CORS, integrity, and referrer settings match. Preloads with unmatched `media` are discovered but generate no hint; stylesheet links aren't filtered by media. Hints don't execute scripts, apply styles, or follow module imports. Pending hints survive head reconciliation and are removed on load, error, or cancellation by all owners.

Responsive image preloads with nonblank `imagesrcset`, track preloads, inline scripts, and other unsupported declarations are excluded from `assets` but remain in the fragment. Remix doesn't discover ordinary images or inspect CSS and JavaScript imports.

`<script src>` elements are also excluded. A frame navigation never loads scripts from fetched HTML, so prefetching them would compete with the stylesheets and modules it does load. If the destination loads a script another way, declare it: use `<link rel="modulepreload" href="…">` for a module that client code imports, so the request matches the import, and `<link rel="preload" as="script" href="…">` for a classic script. A preload for a script that only appears as a `<script src>` tag is downloaded on frame navigation but still never runs. Declare important nonresponsive images and fonts the same way:

```html
<link rel="preload" as="image" href="/images/product-hero.jpg" />
<link rel="preload" as="font" href="/fonts/body.woff2" type="font/woff2" crossorigin />
```

Include `crossorigin` on font preloads, even for same-origin URLs, to match CSS font requests. Applications can handle responsive images in the [`processFrame` hook](#customizing-prefetching).

Remix discards completed HTML. Navigation fetches it through the frame resolver and browser HTTP cache, so reuse requires caching headers such as `Cache-Control: private, max-age=30`. Assets have independent cache policies and can benefit even when HTML is `no-store`. If HTML varies by frame target or prefetch status, include `X-Remix-Target` or `X-Remix-Prefetch`, respectively, in `Vary`.

#### Customizing Prefetching

Delegate to `defaultPrefetch` from `run({ prefetch })` to keep HTML fetching and discovery while handling assets yourself:

```ts
import { defaultPrefetch, run } from 'remix/component'
import { loadModule } from './load-module.ts'
import { prefetchImages } from './prefetch-images.ts'

run({
  loadModule,
  prefetch(src, options) {
    return defaultPrefetch(src, options, {
      async processFrame(prefetchReferences, { src, response, fragment, signal }) {
        let baseURL = response.url || src
        let base = fragment.querySelector('base[href]')?.getAttribute('href')
        if (base != null) {
          try {
            baseURL = new URL(base, baseURL).href
          } catch {
            // Retain the response URL when the base is invalid.
          }
        }
        let images = fragment.querySelectorAll(
          'img[data-prefetch], link[rel~="preload"][as="image"][imagesrcset]',
        )
        await Promise.all([prefetchReferences(), prefetchImages(images, { baseURL, signal })])
      },
    })
  },
})
```

`loadModule` and `prefetchImages` are application helpers. The image helper can create and retain `Image` instances using the declarations' source sets, sizes, CORS, and referrer settings. Resolve raw `src` and `href` attributes against the computed base URL; DOM URL properties would use the current document. This query covers the fragment itself; inspect nested template contents separately when needed.

The `processFrame` hook runs for each parsed response. Its `ProcessFrameContext` contains the requested `src` and `target`, triggering `element`, cancellation `signal`, consumed `response`, inert `fragment`, original `assets` with their attributes, and same-origin nested `frames`. Remix never mounts the fragment. Custom asset loading can also use `fetch(url, { priority: 'low', signal })`; applications own its queue, deduplication, and cache policy.

Call `prefetchReferences()` to prefetch discovered assets without fetching nested sources. Passing an object overrides only the fields supplied; omitted fields keep their defaults:

- `assets` defaults to the discovered asset declarations. Pass `assets: []` to skip asset hints.
- `frames` defaults to `[]`. Pass frame references to opt into nested fetches.

For example, `prefetchReferences({ frames: [] })` still prefetches discovered assets, just like `prefetchReferences()`. To fetch nested sources with or without those assets:

```ts
prefetchReferences({ frames }) // Discovered assets and selected nested frames
prefetchReferences({ assets: [], frames }) // Selected nested frames only
```

Pass `{ assets: selected }` to filter asset hints. Only supported original fragment elements are accepted, including those inside templates and manually selected `<script src>` and nonresponsive `<img src>` elements; newly created elements, responsive images, and track preloads are ignored. Selected scripts need a valid HTTP(S) `src` and a type that is empty, `module`, `text/javascript`, or `application/javascript`. See [prefetching nested frames](#prefetching-nested-frames) for selecting frame references.

Returning without delegation skips native asset and nested-frame work. Call the continuation while the hook is active; after it settles or is cancelled, further calls do nothing. Repeated calls deduplicate references. `defaultPrefetch()` awaits the hook and all delegated work, even when the hook doesn't return that work's promise. Speculative failures don't affect navigation.

An optional `fetch(url, init)` hook replaces HTML fetching. Forward `init` to retain the prepared request settings and return an unconsumed `Response`. The hook can queue requests, retry, or return cached responses. Automatic retries and `Retry-After` handling, including for `503` responses, belong to the application.

Automatic triggers and anchor calls supply `options.element` to the `run({ prefetch })` handler; string calls have no element. Forward `options` to retain that context and caller cancellation. Pending HTML is shared by source and target, with the first caller supplying both hooks. Capture `options.element` in the fetch hook's closure; `processFrame` receives it as `context.element`. Nested requests inherit the hooks and element, but have their own URL, target, and shared signal. Read the current request's target from `new Headers(init.headers).get('X-Remix-Target')`, since it can differ from the outer `options.target`. Apps that need every trigger can record elements in the handler before deduplication.

Anchor callers cancel when their link disconnects, its effective source or target changes, it becomes ineligible, or an explicit signal aborts. Removing or disabling `data-rmx-prefetch` also cancels declarative callers; imperative anchor calls don't depend on that marker. Hash-only changes, document moves, viewport exit, and switching between `intent` and `viewport` retain work.

The signals have different scopes:

- `options.signal` cancels one caller's interest. For anchor calls, it includes the anchor lifetime conditions above; for string calls, it is the optional caller-supplied signal.
- The fetch hook's `init.signal` cancels the shared frame request when all callers cancel or the runtime is disposed. Remix always supplies it. Use it for fetch queues, retries, and body consumption.
- `ProcessFrameContext.signal` is the same signal as that frame request's `init.signal`. Use it for custom asset queues and loaders.

If two anchors share a request and the first disconnects, its `options.signal` aborts while `init.signal` stays active for the second caller. The captured element and `context.element` still refer to the first anchor. Honor the shared signal for shared work; the initiating element's connection state and caller signal can no longer tell you whether that work is needed.

#### Prefetching Nested Frames

The default discovers assets in embedded nested HTML without fetching nested sources separately. `context.frames` exposes each discovered same-origin source as `{ src, target, loading, fallback }`: an absolute source without a hash, optional frame name, initial loading mode (`'eager'` or `'lazy'`), and whether fallback content was declared. `loading` defaults to `'eager'`. `fallback` stays true even if streamed content has already resolved.

Within a `defaultPrefetch` override, select sources to fetch explicitly:

```ts
processFrame(prefetchReferences, { frames }) {
  return prefetchReferences({
    frames: frames.filter((frame) => frame.loading === 'lazy'),
  })
}
```

Pass `{ frames }` to select every source while retaining default asset hints, or `{ assets: [], frames }` to fetch only the nested sources. Nested requests inherit hooks, the triggering element, and cancellation, preserve named-frame headers, and avoid repeated references and cycles. Prefetching can warm a source's cache, but doesn't guarantee navigation will avoid showing fallback content; resolved HTML may already have streamed in the containing response.

#### Scheduling and Retaining Frame HTML

Remix has no numeric concurrency limit or batch API. Viewport triggers dispatch synchronously per intersection callback; an application queue can flush in a `queueMicrotask()` to collect and sort that callback's candidates. Later arrivals can reorder pending work.

The following example uses an application queue with three slots, cancellation, and dynamic link scoring, and shares prefetched HTML with `resolveFrame`. Since `fetch()` resolves at headers, drain a response clone before releasing the slot. Keep the original response for the cache and return a separate clone for Remix's parser:

```ts
import { defaultPrefetch, defaultResolveFrame, run } from 'remix/component'
import { loadModule, frameQueue, scoreLink } from './frame-loading.ts'

let prefetched = new Map<string, Response>()

function frameKey(src: string, target?: string) {
  let url = new URL(src, document.baseURI)
  url.hash = ''
  return JSON.stringify([url.href, target])
}

run({
  loadModule,
  prefetch(src, options) {
    return defaultPrefetch(src, options, {
      fetch(url, init) {
        let signal = init.signal
        if (!signal) throw new Error('Expected prefetch signal')
        let target = new Headers(init.headers).get('X-Remix-Target') ?? undefined
        return frameQueue.run(
          async () => {
            signal.throwIfAborted()
            let response = await fetch(url, init)
            if (
              response.ok &&
              response.headers.get('Content-Type')?.toLowerCase().includes('text/html')
            ) {
              await response.clone().body?.pipeTo(new WritableStream(), { signal })
              signal.throwIfAborted()
              prefetched.set(frameKey(url, target), response)
              return response.clone()
            }
            return response
          },
          {
            signal,
            score: () => (options?.element ? scoreLink(options.element) : 0),
          },
        )
      },
    })
  },
  resolveFrame(src, options) {
    return defaultResolveFrame(src, options, {
      async fetch(url, init) {
        let isGet = !init.method || init.method.toUpperCase() === 'GET'
        let target = new Headers(init.headers).get('X-Remix-Target') ?? undefined
        let cached = isGet ? prefetched.get(frameKey(url, target)) : undefined
        return cached ? cached.clone() : fetch(url, init)
      },
    })
  },
})
```

`loadModule`, `frameQueue`, and `scoreLink` are application helpers. `defaultResolveFrame` retains request encoding and response validation when serving cached HTML. The application owns cache expiry, invalidation, and eviction. Clones preserve response metadata but can buffer and copy body chunks; draining avoids another whole-body `ArrayBuffer`, and each reader needs an unconsumed clone.

Use a separate queue in `processFrame` for asset limits and scoring, forwarding `context.signal`. A loop is sufficient for imperative anchor scheduling:

```ts
import { prefetch } from 'remix/component'

for (let anchor of document.querySelectorAll<HTMLAnchorElement>('a[data-prefetch]')) {
  prefetch(anchor)
}
```

## Single-Page Applications

When every route runs in the browser and returns a component tree instead of an HTTP response, use `render()` and `run()` from [`remix/spa`](https://github.com/remix-run/remix/blob/main/packages/spa/README.md). Routes keep the router's standard `Request` to `Response` contract, and the runtime reuses frame navigation for links, forms, history traversal, redirects, cancellation, and `data-rmx-target`.

## Portals

`Portal` renders children into `document.body`, letting content escape an ancestor's clipping or stacking context. Import it from `remix/component`:

```tsx
import { Portal } from 'remix/component'

function SaveStatus() {
  return () => (
    <Portal>
      <p role="status" class="save-status">
        All changes saved
      </p>
    </Portal>
  )
}
```

Pass an `HTMLElement` as `container` to choose another destination in the same document. Use `ref()` to capture the destination and wait until it is available before rendering the Portal:

```tsx
import { clientEntry, Portal, ref } from 'remix/component'
import type { Handle } from 'remix/component'

export const Preview = clientEntry(import.meta.url, function Preview(handle: Handle) {
  let container: HTMLElement | undefined

  return () => (
    <>
      <div
        mix={ref((node) => {
          container = node
          handle.update()
        })}
      />
      {container && (
        <Portal container={container}>
          <input aria-label="Draft title" defaultValue="Untitled" />
        </Portal>
      )}
    </>
  )
})
```

DOM events bubble through the destination's ancestors. Inherited styles, form ownership, and keyboard navigation also follow the destination DOM. `Portal` only changes placement. Apply positioning and any interaction behaviour to its content.

`Portal` renders nothing on the server and does not render its child components. Inside a [client entry](#client-entries), portal children render in the browser during hydration and subsequent updates. Without a client entry, its content stays absent.

## Related Packages

- [`remix/component/server`](https://github.com/remix-run/remix/blob/main/packages/component/src/server/README.md) - Server rendering with `renderToStream()` and `renderToString()`, including client entry and frame resolution
- [`remix/component/test`](https://github.com/remix-run/remix/blob/main/packages/component/src/test/README.md) - Render and interact with components in tests
- [`render-middleware`](https://github.com/remix-run/remix/tree/main/packages/render-middleware) - `context.render()` for route actions, with frame and client entry asset resolution
- [`fetch-router`](https://github.com/remix-run/remix/tree/main/packages/fetch-router) - The router that serves pages and frame requests
- [`assets`](https://github.com/remix-run/remix/tree/main/packages/assets) - Serves and builds client entry modules, import maps, and preloads
- [`spa`](https://github.com/remix-run/remix/tree/main/packages/spa) - Browser-only routing on the component runtime
- [`multiple-import-maps-polyfill`](https://github.com/remix-run/remix/tree/main/packages/multiple-import-maps-polyfill) - Loads client entries that depend on import maps added at runtime
- [`component-hmr`](https://github.com/remix-run/remix/tree/main/packages/component-hmr) - Hot module replacement for components
- [`ui`](https://github.com/remix-run/remix/tree/main/packages/ui) - Accessible primitives and animation mixins built on this runtime

## Related Work

- [Navigation API](https://developer.mozilla.org/en-US/docs/Web/API/Navigation_API) - The browser API behind link and form navigation
- [CSS nesting](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_nesting) and [cascade layers](https://developer.mozilla.org/en-US/docs/Web/CSS/@layer) - The CSS features behind `css()`
- [Turbo Frames](https://turbo.hotwired.dev/handbook/frames) and [htmx](https://htmx.org/) - Server-rendered HTML fragments swapped into the page
- [Astro islands](https://docs.astro.build/en/concepts/islands/) - Partial hydration of interactive components

## License

See [LICENSE](https://github.com/remix-run/remix/blob/main/LICENSE)
