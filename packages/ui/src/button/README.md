# button

`button` provides headless button behavior for native `<button>` elements and other elements. Use it when a button needs to stay focusable and hoverable while disabled (such as loading states or disabled actions paired with a tooltip), or when a non-button element must behave like an accessible button.

## Usage

Keep a disabled button focusable and hoverable with `focusableWhenDisabled`:

```tsx
import { css, on } from 'remix/component'
import type { Handle } from 'remix/component'
import { button } from '@remix-run/ui/button'

export function SaveButton(handle: Handle) {
  let pending = false

  return () => (
    <button
      disabled={pending}
      mix={[
        button({ focusableWhenDisabled: true }),
        on('click', () => {
          pending = true
          handle.update()
        }),
        css({
          '&[data-disabled]': { opacity: 0.5 },
        }),
      ]}
    >
      {pending ? 'Saving…' : 'Save'}
    </button>
  )
}
```

For non-button elements, `button()` automatically detects the element type and adds `role="button"`, `tabIndex`, and keyboard activation:

```tsx
import { on } from 'remix/component'
import { button } from '@remix-run/ui/button'

export function ReleaseCard() {
  return () => (
    <div mix={[button(), on('click', createDraft)]}>
      <h3>Create release draft</h3>
      <p>Start a new draft from the latest tag</p>
    </div>
  )
}
```

## `@remix-run/ui/button`

- `button(options?)`: wires button semantics, `data-disabled`, disabled event suppression, and keyboard activation.
  - `disabled`: disables the button. Also respects the element's `disabled` and `aria-disabled` props.
  - `focusableWhenDisabled`: keeps the button in the tab order and hoverable when disabled by using `aria-disabled="true"` instead of the native `disabled` attribute (default `false`).
  - `tabIndex`: overrides the resolved `tabIndex` when focusable.
- `ButtonOptions`: option type for `button()`.

## Behavior Notes

- Native `<button>` elements default `type` to `'button'` when `type` is omitted. Specify `type="submit"` explicitly for submit buttons.
- When disabled with `focusableWhenDisabled: false` (default), native `<button>` elements keep the native `disabled` attribute and omit `aria-disabled`; non-button elements set `aria-disabled="true"` and omit `tabindex` (or set `tabindex="-1"` on `<a href>`).
- When a native `<button>` sets `aria-disabled="true"` directly without `disabled`, `focusableWhenDisabled` defaults to `true` unless `focusableWhenDisabled: false` is passed.
- When disabled with `focusableWhenDisabled: true`, native `<button>` elements strip the native `disabled` attribute and set `aria-disabled="true"`, so keyboard focus (`:focus-visible`) and pointer hover (`pointerenter` / `pointerleave`) continue to work.
- `data-disabled` is always present while disabled so CSS can target `&[data-disabled]` consistently across native and focusable-disabled states.
- Disabled buttons suppress `click`, `pointerdown`, `mousedown`, and form `submit` events targeting the button in the capture phase (blocking sibling `on('click', ...)` listeners regardless of `mix` order), and call `preventDefault()` on `Enter` and `Space` while letting `keydown` and `keyup` events fire normally for all keys on a focused button.
- Non-button elements activate on `Enter` (`keydown`) and `Space` (`keyup`, preventing page scroll on `keydown`), dispatching a bubbling `click` event that preserves modifier keys.
- Prefer `<a>` (or `link()`) for navigation rather than styling a link as a button.
- When pairing a focusable disabled button with a visual-only tooltip explaining why it is disabled, also expose that explanation to screen readers (for example with `aria-describedby` pointing to visually hidden text).
