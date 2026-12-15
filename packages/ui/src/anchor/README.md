# anchor

`anchor` positions a floating element against an anchor element or viewport coordinates and keeps it constrained to the viewport. Use it for custom floating surfaces that need placement, flipping, offsets, and optional relative alignment.

## Usage

```tsx
import { anchor } from '@remix-run/ui/anchor'

let trigger = document.querySelector<HTMLButtonElement>('[data-trigger]')
let panel = document.querySelector<HTMLElement>('[data-panel]')

if (trigger && panel) {
  let cleanup = anchor(panel, trigger, {
    placement: 'bottom-end',
    offset: 8,
  })

  // Later, when the surface closes or unmounts:
  cleanup()
}
```

Use the returned cleanup function with the lifecycle that owns the floating element. For native popovers, position on open and clean up on close.

```tsx
import { anchor } from '@remix-run/ui/anchor'

let cleanupAnchor = () => {}

button.addEventListener('click', () => {
  popover.showPopover()
})

popover.addEventListener('beforetoggle', (event) => {
  let toggleEvent = event as ToggleEvent

  if (toggleEvent.newState === 'open') {
    cleanupAnchor()
    cleanupAnchor = anchor(popover, button, {
      placement: 'bottom-start',
      offset: 4,
    })
    return
  }

  cleanupAnchor()
  cleanupAnchor = () => {}
})
```

Anchor to coordinates when the surface should open at a pointer location.

```tsx
let cleanup = anchor(popover, { x: event.clientX, y: event.clientY }, { placement: 'bottom-start' })
```

Keep presentation app-owned when the anchored element is rendered by your component:

```tsx
import { on, ref, type Handle } from 'remix/component'
import { anchor } from '@remix-run/ui/anchor'
import { panelStyle } from './floating.styles.ts'

export function AnchoredPanel(handle: Handle) {
  let cleanup = () => {}
  let trigger: HTMLElement | null = null
  let panel: HTMLElement | null = null

  handle.signal.addEventListener('abort', () => cleanup(), { once: true })

  function position() {
    cleanup()
    if (trigger && panel) {
      cleanup = anchor(panel, trigger, { placement: 'bottom-start', offset: 8 })
    }
  }

  return () => (
    <>
      <button mix={[ref((node) => (trigger = node)), on('click', position)]} type="button">
        Open
      </button>
      <div data-panel mix={[panelStyle, ref((node) => (panel = node))]}>
        Panel
      </div>
    </>
  )
}
```

## `@remix-run/ui/anchor`

- `anchor(floatingElement, anchorTarget, options)`: positions `floatingElement` against an element or coordinate target, starts animation-frame polling for geometry changes, and returns a cleanup function.
- `AnchorOptions`: placement, inset, relative alignment, and offset options.
- `AnchorPoint`: viewport coordinate target with `x`, `y`, and optional `width`/`height`.
- `AnchorPlacement`: exported placement names for the main sides and top/bottom start/end alignment.
- `AnchorTarget`: an `HTMLElement` or `AnchorPoint`.

## Placements

Default placement is `bottom`. Use start/end variants to align an edge instead of centering the floating element on the anchor.

```tsx
anchor(panel, trigger, { placement: 'bottom' })
anchor(panel, trigger, { placement: 'bottom-start' })
anchor(panel, trigger, { placement: 'bottom-end' })
anchor(panel, trigger, { placement: 'top' })
anchor(panel, trigger, { placement: 'left' })
anchor(panel, trigger, { placement: 'right' })
```

The positioning logic can also handle left/right start/end placements through `AnchorOptions['placement']`.

```tsx
anchor(panel, trigger, { placement: 'right-start' })
anchor(panel, trigger, { placement: 'left-end' })
```

When the requested placement would overflow the viewport, `anchor` flips to the opposite side and writes the final placement to `data-anchor-placement`.

```tsx
let cleanup = anchor(panel, trigger, {
  placement: 'bottom-start',
})

panel.dataset.anchorPlacement
```

When a resizing surface such as a filtered suggestion list opens near the bottom of the viewport, it may flip above its anchor to fit. By default, `anchor` checks `placement` on every update, so shrinking the list can make it jump back below the anchor while the user is typing and flip above again when it grows. Pass `preferStablePlacement: true` to keep the resolved placement while it still fits and only flip again if that side overflows. Calling `cleanup()` and running `anchor()` again starts from `placement`.

```tsx
let cleanup = anchor(listbox, input, {
  placement: 'bottom-start',
  preferStablePlacement: true,
})
```

## Offsets

Use `offset` for distance along the placement axis. Use `offsetX` and `offsetY` for independent adjustment after placement is resolved.

```tsx
anchor(panel, trigger, {
  placement: 'bottom-start',
  offset: 8,
  offsetX: 4,
  offsetY: -2,
})
```

Offsets may be numbers or functions that receive the floating element.

```tsx
anchor(panel, trigger, {
  placement: 'bottom-start',
  offset: (floating) => floating.offsetHeight / 10,
  offsetX: (floating) => floating.offsetWidth / 20,
})
```

## Inset Positioning

Pass `inset: true` to align the floating element inside the anchor edge instead of outside it. This is useful for surfaces that should visually cover or line up with the trigger.

```tsx
anchor(panel, trigger, {
  placement: 'bottom-start',
  inset: true,
})
```

## Relative Alignment

Use `relativeTo` when a child inside the floating element should align to the anchor instead of the floating element's outer box. The value is a selector scoped to the floating element.

```tsx
anchor(listbox, trigger, {
  placement: 'bottom-start',
  relativeTo: '[role="option"][aria-selected="true"]',
})
```

Combine `relativeTo` with `inset` for selected-option popovers where the selected option should sit over the trigger.

```tsx
anchor(listbox, trigger, {
  placement: 'left',
  inset: true,
  relativeTo: '[aria-selected="true"]',
})
```

## Behavior Notes

- Default placement is below the anchor.
- Supported placements include top, bottom, left, right, top/bottom start/end variants, and left/right start/end placements through `AnchorOptions['placement']`.
- The floating element flips when the requested placement would overflow the viewport and records the final placement in `data-anchor-placement`.
- `preferStablePlacement` keeps the resolved placement across updates while it still fits instead of flipping back to `placement` when the surface shrinks or space opens up. A new `anchor()` call starts from `placement` again.
- Oversized floating elements are constrained with max dimensions and remain inside the viewport padding.
- Oversized inset surfaces with `relativeTo` preserve alignment by scrolling the nearest scrollable descendant when possible.
- `offset`, `offsetX`, and `offsetY` may be numbers or functions that receive the floating element.
- `relativeTo` lets a surface align to an inner element, which is useful for selected options inside popovers.
- `anchor` polls on animation frames for anchor target or floating geometry changes and repositions when either changes.
- The returned cleanup function cancels animation-frame polling and removes scroll and resize listeners. It leaves the last inline styles and `data-anchor-placement` attribute in place.
