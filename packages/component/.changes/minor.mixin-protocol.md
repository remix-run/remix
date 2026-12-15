Added the `toMixin` protocol symbol and `Mixable` interface so stateful objects and class instances can be passed directly to a host element's `mix` prop or returned from another mixin without mutating `MixinDescriptor` objects.

```tsx
import { createMixin, on, toMixin, type Mixable } from 'remix/component'

const countClicks = createMixin<HTMLButtonElement, [onClick: () => void]>(
  () => (onClick) => on('click', onClick),
)

class CounterButton implements Mixable<HTMLButtonElement> {
  count = 0
  #onChange: () => void

  constructor(onChange: () => void) {
    this.#onChange = onChange
  }

  [toMixin]() {
    return countClicks(() => {
      this.count++
      this.#onChange()
    })
  }
}

function App(handle: Handle) {
  let button = new CounterButton(() => handle.update())
  return () => <button mix={button}>Clicked {button.count} times</button>
}
```

`[toMixin]()` may return any `MixInput` (a single descriptor, an array of descriptors, a falsy value, or another `Mixable`) and works across client rendering, server rendering, hydration, and nested mixin composition.
