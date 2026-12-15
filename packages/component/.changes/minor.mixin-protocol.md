Added the `toMixin` protocol symbol and `Mixable` interface so stateful objects and class instances (such as DOM observers or headless UI parts) can be passed directly to a host element's `mix` prop or returned from another mixin without mutating `MixinDescriptor` objects.

```tsx
import { ref, toMixin, type Handle, type Mixable } from 'remix/component'

class ElementSize implements Mixable<Element> {
  width = 0
  height = 0
  #handle: Handle

  constructor(handle: Handle) {
    this.#handle = handle
  }

  [toMixin]() {
    return ref((node, signal) => {
      let observer = new ResizeObserver(([entry]) => {
        let { width, height } = entry.contentRect
        if (this.width === width && this.height === height) return
        this.width = width
        this.height = height
        this.#handle.update()
      })
      observer.observe(node)
      signal.addEventListener('abort', () => observer.disconnect(), { once: true })
    })
  }
}

function Chart(handle: Handle) {
  let size = new ElementSize(handle)

  return () => (
    <div mix={size}>{size.width > 0 && <Sparkline width={size.width} height={size.height} />}</div>
  )
}
```

`[toMixin]()` may return any `MixInput` (a single descriptor, an array of descriptors, a falsy value, or another `Mixable`) and works across client rendering, server rendering, hydration, and nested mixin composition.
