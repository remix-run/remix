# Press

Use `press()` to run an element's existing click behavior on mouse press instead of release. Use the separate `onPressStart`, `onPressEnd` and `onLongPress` mixins for pressed feedback and holds. All four come from `@remix-run/ui/press`.

## Usage

```tsx
import { press, onPressStart, onPressEnd } from '@remix-run/ui/press'
import { on, type Handle } from 'remix/component'

function SaveButton(handle: Handle<{ onSave(): void }>) {
  let holding = false

  return () => (
    <button
      type="button"
      data-holding={holding ? '' : undefined}
      mix={[
        press(),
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

Omit `press()` to keep normal click timing. The start and end handlers still run at the same points. There is no `activate` option.

## `press()`

Takes no options. A primary mouse button press dispatches an untrusted click on the host, then suppresses the browser's trailing click at that host. Existing click handlers, checkbox and radio state, label forwarding, links, form submission and reset run once. Touch, pen, keyboard and assistive technology keep their native clicks.

Compose it with the mixin that supplies the click behavior:

```tsx
<button mix={[tabs.tab({ name: 'account' }), press()]}>Account</button>
<input type="checkbox" mix={[toggle(), press()]} />
<button mix={[dialog.trigger(), press()]}>Edit</button>
```

A plain label that points at a `press()` control also activates it on mouse press. Dialog triggers and close buttons, and popover anchors with a `focusOnShow()` target, preserve the overlay's focus handling.

Early activation gives up dragging away before release to cancel. Choose it per element where that behavior is appropriate. Ancestor capture listeners can see both the early untrusted click and the later trusted click before suppression at the host. The mixin cannot substitute a trusted browser event.

Select and menu triggers already open on mouse press without this mixin. Their drag-and-release selection behavior is separate.

## `onPressStart(handler)` and `onPressEnd(handler)`

Work independently of `press()`. They follow primary mouse, touch and pen presses, and Enter or Space on the focused host. Modified presses, secondary buttons and disabled hosts are ignored. A focusable host that does not click natively can still report presses.

Both handlers receive `PressInfo` with `clientX`, `clientY` and `pointerType`. Keyboard presses report the host's center. Start handlers run before an early click regardless of mixin order. End handlers also receive `cancelled`:

- `false` when released over the host.
- `true` after leaving the host, pointer cancellation such as scrolling, losing focus, Escape, host removal, or a consumed long hold.

Removing an end mixin during a press reports a cancelled end to that handler. Handlers and hold durations are captured when the press starts. Updated handlers apply to the next press. Adding an end handler during a press does not give it the end of a press it did not observe.

Adding or removing a different kind of mixin does not interrupt a press. If you use several mixins of the same kind, they follow their order within that kind. For example, if two `onLongPress` mixins become one during a hold, the first captured handler and duration remain active. Keep both installed until release if the second handler must finish that hold.

## `onLongPress(handler, options?)`

Recognizes a hold without requiring another mixin. Pass `{ duration: 1000 }` to wait one second. The default is 500ms.

```tsx
import { onLongPress } from '@remix-run/ui/press'
;<button mix={onLongPress(showDetails, { duration: 1000 })}>Hold for details</button>
```

A completed hold consumes the release click and ends with `cancelled: true`. Adding `onLongPress` keeps mouse activation on release even alongside `press()`, since an early click could not be taken back. On native buttons, links, `summary` and button-like inputs, Enter also waits for release. A short Enter press clicks the host and a completed hold consumes it. Space and clicks without a preceding press keep native behavior.

The Enter release click is untrusted and relies on the browser retaining user activation from keydown. Avoid long durations when the click needs to open a popup or picker. Provide a useful click action or a separate control for people who cannot hold a pointer or key.

## Styling

These mixins use a default cursor and disable text selection in the `rmx` style layer. Text-entry controls on or inside the host keep their native cursor and selection. Application styles can override these rules.
