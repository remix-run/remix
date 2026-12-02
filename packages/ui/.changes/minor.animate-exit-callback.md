`animateExit()` from `@remix-run/ui/animation` now accepts a callback `(node) => config` evaluated lazily when removal begins. This lets an exiting keyed element read updated parent state or measure the DOM at exit time instead of using potentially stale values from its last render, or return `false`, `null`, or `undefined` to skip the exit animation.

```tsx
import { animateExit } from '@remix-run/ui/animation'

function TabPanel() {
  return () => (
    <div
      key={activeTab}
      mix={animateExit((node) => {
        if (!shouldAnimate) return false
        return {
          opacity: 0,
          translate: `${direction * node.offsetWidth}px 0`,
          duration: 200,
          easing: 'ease-in',
        }
      })}
    />
  )
}
```
