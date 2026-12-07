# Press

Use `onPressStart` and `onPressEnd` for pressed feedback across pointer and keyboard input. Use `onLongPress` to respond to a hold. Start and end mixins leave click timing unchanged.

## Usage

```tsx
import { onPressStart, onPressEnd } from '@remix-run/ui/press'
import { on, type Handle } from 'remix/component'

function SaveButton(handle: Handle<{ onSave(): void }>) {
  let holding = false

  return () => (
    <button
      type="button"
      data-holding={holding ? '' : undefined}
      mix={[
        onPressStart(() => {
          holding = true
          handle.update()
        }),
        onPressEnd(() => {
          holding = false
          handle.update()
        }),
        on('click', () => handle.props.onSave()),
      ]}
    >
      Save
    </button>
  )
}
```

## `onPressStart(handler)` and `onPressEnd(handler)`

Follow primary mouse, touch and pen presses, and Enter or Space on the focused host. Modified presses, secondary buttons and disabled hosts are ignored. A focusable host that does not click natively can still report presses.

Both handlers receive `PressInfo` with `clientX`, `clientY` and `pointerType`. Keyboard presses report the host's center. End handlers also receive `cancelled`:

- `false` when released over the host.
- `true` after leaving the host, pointer cancellation such as scrolling, losing focus, Escape, host removal, or a consumed long hold.

The press mixins on an element share tracking. The first press mixin to receive the press starts tracking and calls the group's start handlers.

Removing an end mixin during a press reports a cancelled end to that handler. Handlers and hold durations are captured when the press starts. Updated handlers apply to the next press. Adding an end handler during a press does not give it the end of a press it did not observe.

Adding or removing a different kind of mixin does not interrupt a press. If several mixins of the same kind become one during a hold, the first captured handler and duration remain active. Keep both installed until release if the second handler must finish that hold.

## `onLongPress(handler, duration?)`

Recognizes a hold without requiring another mixin. Pass `1000` as the second argument to wait one second. The default is 500ms.

```tsx
import { onLongPress } from '@remix-run/ui/press'
;<button mix={onLongPress(showDetails, 1000)}>Hold for details</button>
```

You'll usually want `user-select: none` and `-webkit-user-select: none` on the control so holding does not select its label.

A completed hold consumes the release click and ends with `cancelled: true`. On native buttons, links, `summary` and button-like inputs, Enter waits for release. A short Enter press clicks the host and a completed hold consumes it. Space and clicks without a preceding press keep native behavior.

The Enter release click is untrusted and relies on the browser retaining user activation from keydown. Avoid long durations when the click needs to open a popup or picker. Provide a useful click action or a separate control for people who cannot hold a pointer or key.

## Composing with fast click

Use [`fastClick()`](https://github.com/remix-run/remix/blob/main/packages/ui/src/fast-click/README.md) to run existing mouse-click behavior on mouse-down. Put the press mixins before fast click when feedback should start before the click.

Fast click does not wait for `onLongPress`. Combining them can perform the click immediately and the hold action later. Omit fast click when the hold should be an alternative to the ordinary click.
