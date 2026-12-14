# ui

Headless, accessible UI primitives and animation utilities for Remix components.

## Installation

`@remix-run/ui` is currently unstable and versioned independently. It is not available through the `remix` package.

```sh
npm i remix @remix-run/ui
```

## Usage

Compose behavioral primitives with your own markup and styles:

```tsx
import { css, on } from 'remix/component'
import type { Handle } from 'remix/component'
import * as popover from '@remix-run/ui/popover'

function ViewOptions(handle: Handle) {
  let open = false

  return () => (
    <popover.Context>
      <button
        mix={[
          popover.anchor({ placement: 'bottom-end' }),
          popover.focusOnHide(),
          on('click', () => {
            open = true
            handle.update()
          }),
          css({
            border: '1px solid #d1d5db',
            borderRadius: '6px',
            padding: '6px 10px',
          }),
        ]}
        type="button"
      >
        View options
      </button>
      <popover.Portal>
        <popover.SurfaceContext>
          <div
            mix={[
              popover.surface({
                open,
                onHide() {
                  open = false
                  handle.update()
                },
              }),
              css({
                background: 'white',
                border: '1px solid #d1d5db',
                borderRadius: '6px',
                padding: '8px',
              }),
            ]}
          >
            Panel content
          </div>
        </popover.SurfaceContext>
      </popover.Portal>
    </popover.Context>
  )
}
```

## Primitives

- [`@remix-run/ui/accordion`](https://github.com/remix-run/remix/blob/main/packages/ui/src/accordion/README.md)
- [`@remix-run/ui/anchor`](https://github.com/remix-run/remix/blob/main/packages/ui/src/anchor/README.md)
- [`@remix-run/ui/autocomplete`](https://github.com/remix-run/remix/blob/main/packages/ui/src/autocomplete/README.md)
- [`@remix-run/ui/button`](https://github.com/remix-run/remix/blob/main/packages/ui/src/button/README.md)
- [`@remix-run/ui/combobox`](https://github.com/remix-run/remix/blob/main/packages/ui/src/combobox/README.md)
- [`@remix-run/ui/dialog`](https://github.com/remix-run/remix/blob/main/packages/ui/src/dialog/README.md)
- [`@remix-run/ui/form`](https://github.com/remix-run/remix/blob/main/packages/ui/src/form/README.md)
- [`@remix-run/ui/listbox`](https://github.com/remix-run/remix/blob/main/packages/ui/src/listbox/README.md)
- [`@remix-run/ui/menu`](https://github.com/remix-run/remix/blob/main/packages/ui/src/menu/README.md)
- [`@remix-run/ui/popover`](https://github.com/remix-run/remix/blob/main/packages/ui/src/popover/README.md)
- [`@remix-run/ui/select`](https://github.com/remix-run/remix/blob/main/packages/ui/src/select/README.md)
- [`@remix-run/ui/tabs`](https://github.com/remix-run/remix/blob/main/packages/ui/src/tabs/README.md)
- [`@remix-run/ui/toast`](https://github.com/remix-run/remix/blob/main/packages/ui/src/toast/README.md)
- [`@remix-run/ui/toggle`](https://github.com/remix-run/remix/blob/main/packages/ui/src/toggle/README.md)
- [`@remix-run/ui/tooltip`](https://github.com/remix-run/remix/blob/main/packages/ui/src/tooltip/README.md)

## Utils

- [`@remix-run/ui/fast-click`](https://github.com/remix-run/remix/blob/main/packages/ui/src/fast-click/README.md) runs existing click behavior on mouse-down.
- [`@remix-run/ui/press`](https://github.com/remix-run/remix/blob/main/packages/ui/src/press/README.md) provides pressed feedback and long holds.

## Animation

Use the animation utilities for entrance, exit, layout, spring, and tween animation:

```tsx
import { animateEntrance, animateExit, spring } from '@remix-run/ui/animation'

function Toast() {
  return () => (
    <div
      mix={[
        animateEntrance({ opacity: 0, ...spring('snappy') }),
        animateExit({ opacity: 0, ...spring('snappy') }),
      ]}
    >
      Saved
    </div>
  )
}
```

See the [`animation` module README](https://github.com/remix-run/remix/blob/main/packages/ui/src/animation/README.md) for layout animation, CSS transitions, Web Animations API options, and imperative animation.

## License

See [LICENSE](https://github.com/remix-run/remix/blob/main/LICENSE).
