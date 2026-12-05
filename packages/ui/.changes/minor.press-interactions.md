Activate controls on primary mouse press with the new `press()` mixin from `@remix-run/ui/press`. Compose it with a native control or Remix UI primitive to opt in:

```tsx
import { press } from '@remix-run/ui/press'
;<button type="button" mix={[tabs.tab({ name: 'account' }), press()]}>
  Account
</button>
```

The early click carries the pointer's coordinates and activates checkboxes, radios, labels, links, and submit/reset buttons once. Touch, pen, keyboard, and assistive technology keep native click activation. The early click is untrusted; document and window capture listeners can also see the trailing trusted click. Early activation gives up drag-off-to-cancel, so keep actions that need cancellation on the native click.

Use the independent `onPressStart(handler)`, `onPressEnd(handler)`, and `onLongPress(handler, { duration })` mixins to follow pointer and keyboard presses, including cancellation. Start and end handlers work without `press()` and leave click timing alone. `onLongPress` defers activation until release and consumes a press held for `duration` (500ms by default), even when combined with `press()`. Enter on a native button, link, `summary`, or button-like input is also deferred to release when a long-press handler is supplied. Its untrusted release click retains the submitter and relies on the keydown's transient user activation. Provide an alternative for people who cannot hold a pointer or key.

Select and menu triggers now open on primary mouse press. Hold, move at least 10px, and release over an enabled item to select it in one gesture. In an open list, pressing one item and releasing over another selects the item under the release. Releasing outside selects nothing. Items still activate on click unless composed with `press()`. Touch, pen, and keyboard activation are unchanged.

Popover anchors with an initial focus target keep a mouse press from taking focus back.

Listbox options highlight on mouse and pen `pointermove`, including held drags. Options, menu items, `press()` hosts, and `form.label()` labels now use a default cursor and disable text selection. Text-entry controls on or inside press hosts and labels keep their native cursor and selection. Application styles can override these structural styles.
