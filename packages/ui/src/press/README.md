# Press

Use `press()` for pressed feedback across pointer and keyboard input. Use `longPress(duration?)` to recognise a hold.

## Usage

```tsx
import { press, onPressStart, onPressEnd } from '@remix-run/ui/press'
import type { Handle } from 'remix/component'

function PressFeedback(handle: Handle) {
  let pressed = false

  return () => (
    <button
      mix={[
        press(),
        onPressStart(() => {
          pressed = true
          handle.update()
        }),
        onPressEnd(() => {
          pressed = false
          handle.update()
        }),
      ]}
      data-pressed={pressed || undefined}
    >
      Press me
    </button>
  )
}
```

## `press()`

Emits `rmx:press-start` and `rmx:press-end` for mouse, touch, pen, Enter and Space presses. Click timing is unchanged. Disabled hosts, secondary buttons and modified presses are ignored. Focusable hosts that do not click natively can still emit press events.

Both events include `clientX`, `clientY` and `pointerType`. Keyboard presses report the host's center. `rmx:press-end` also includes `cancelled`, which is true after leaving the host, pointer cancellation, scrolling that cancels the pointer, losing focus, Escape, host removal, or a completed hold consuming the release click.

## `longPress(duration?)`

Emits `rmx:long-press` after holding for the configured duration in milliseconds. The default is 500ms. It also emits `rmx:press-start` and `rmx:press-end`, so it can replace `press()` when adding hold behaviour.

```tsx
import { longPress, onLongPress } from '@remix-run/ui/press'
;<button mix={[longPress(1000), onLongPress(showDetails)]}>Hold for details</button>
```

A completed hold consumes the release click. On native buttons, links, `summary` and button-like inputs, Enter waits for release. A short Enter press clicks the host and a completed hold consumes it. Space and assistive technology clicks keep their normal behaviour. Provide a useful click action or another way to perform the action for people who cannot hold a pointer or key.

You'll usually want `user-select: none` and `-webkit-user-select: none` on the control to prevent text selection during a hold.

`rmx:long-press` includes `duration`, the configured threshold. Multiple `longPress()` mixins emit one event per distinct duration, and listeners can filter by `event.duration`. Combining `press()` and `longPress()` does not duplicate `rmx:press-start` or `rmx:press-end`. New durations apply to the next press. Removing or changing a duration cancels its pending hold.

## Event listeners

Listen on the host or an ancestor with `onPressStart`, `onPressEnd` and `onLongPress`. Handlers receive the event and an abort signal. The optional `captureBoolean` defaults to false.

| Mixin                                    | Event             | Event class       |
| ---------------------------------------- | ----------------- | ----------------- |
| `onPressStart(handler, captureBoolean?)` | `rmx:press-start` | `PressStartEvent` |
| `onPressEnd(handler, captureBoolean?)`   | `rmx:press-end`   | `PressEndEvent`   |
| `onLongPress(handler, captureBoolean?)`  | `rmx:long-press`  | `LongPressEvent`  |

```tsx
import { longPress, onLongPress } from '@remix-run/ui/press'
;<div
  mix={onLongPress((event) => {
    console.log(event.duration)
  })}
>
  <button mix={longPress(1000)}>Hold for details</button>
</div>
```

Nested enabled hosts emit from the innermost host, and its events bubble to ancestors.

## Fast click

`fastClick()` from `@remix-run/ui/fast-click` clicks on primary mouse-down. It is independent of press detection. The order of the emitting mixin and `fastClick()` determines whether `rmx:press-start` or the early click occurs first.

Fast click does not wait for long press. Combining them can perform the click immediately and the hold action later. Omit fast click when the hold should be an alternative to the ordinary click.
