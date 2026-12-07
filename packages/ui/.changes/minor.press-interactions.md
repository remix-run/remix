Pressed feedback can follow mouse, touch, pen and keyboard input with `onPressStart` and `onPressEnd` from `@remix-run/ui/press`. These mixins leave click timing unchanged. End handlers receive `cancelled` to distinguish release from cancellation, such as dragging away or losing focus.

```tsx
import { onPressStart, onPressEnd, onLongPress } from '@remix-run/ui/press'
;<button
  mix={[
    onPressStart(startFeedback),
    onPressEnd(clearFeedback),
    onLongPress(showDetails, 800),
  ]}
>
  Hold for details
</button>
```

`onLongPress(handler, duration?)` recognises a hold after 500ms, or the duration in milliseconds supplied as its second argument. A completed hold prevents the release click. On native controls that normally click when Enter is pressed, the click waits for key release so holding Enter can perform the long-press action.

Long press does not delay an early click from `fastClick()`, so combining them can perform both actions. Provide an alternative for people who cannot hold a pointer or key.
