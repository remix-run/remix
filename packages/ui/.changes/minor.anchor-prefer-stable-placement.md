`anchor()` from `@remix-run/ui/anchor` now accepts `preferStablePlacement: true` to keep a floating surface on its resolved placement across updates while it still fits, flipping again only if that side overflows. This prevents resizing surfaces such as filtered suggestion lists from jumping back and forth across their anchor while open. Calling cleanup and running `anchor()` again starts from the requested `placement`.

`@remix-run/ui/combobox` enables `preferStablePlacement` by default so filtering an open list near the bottom of the viewport no longer flips it back below the input.

```tsx
import { anchor } from '@remix-run/ui/anchor'

let cleanup = anchor(surface, input, {
  placement: 'bottom-start',
  preferStablePlacement: true,
})
```
