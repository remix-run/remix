Pressed feedback can follow mouse, touch, pen and keyboard input with `press()` from `@remix-run/ui/press`. It emits bubbling `rmx:press-start` and `rmx:press-end` DOM events without changing click timing. `rmx:press-end` includes `cancelled` to distinguish release from cancellation, such as dragging away or losing focus.

```tsx
import { longPress, onPressStart, onPressEnd, onLongPress } from '@remix-run/ui/press'
;<button
  mix={[
    longPress(800),
    onPressStart(startFeedback),
    onPressEnd(clearFeedback),
    onLongPress(showDetails),
  ]}
>
  Hold for details
</button>
```

`longPress(duration?)` also emits `rmx:press-start` and `rmx:press-end`, plus `rmx:long-press` after holding for the configured duration in milliseconds. The default is 500ms. `rmx:long-press` includes the configured `duration`, allowing listeners to distinguish multiple thresholds on one element. A completed hold prevents the release click. On native controls that normally click when Enter is pressed, the click waits for key release so holding Enter can perform the long-press action.

The `onPressStart`, `onPressEnd` and `onLongPress` helpers wrap `on(...)` and only listen for events. Callers can also use `on('rmx:press-start', handler)`, `on('rmx:press-end', handler)` and `on('rmx:long-press', handler)` directly, including on ancestors.

Long press does not delay an early click from `fastClick()`, so combining them can perform both actions. Provide an alternative for people who cannot hold a pointer or key.
