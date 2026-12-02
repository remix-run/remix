Added `@remix-run/ui/button` with the `button()` mixin for accessible button behavior on native `<button>` elements and non-native hosts.

`button()` detects the host element type to apply the right semantics and keyboard activation automatically, adds `data-disabled` for consistent styling, and supports `focusableWhenDisabled` so disabled buttons can stay in the tab order and receive hover events (such as during loading states or alongside tooltips) while blocking interaction.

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
