An element's existing click behaviour can run on primary mouse-down instead of release with `fastClick()` from `@remix-run/ui/fast-click`. It works with native controls and other mixins that respond to clicks.

```tsx
import { fastClick } from '@remix-run/ui/fast-click'
import * as tabs from '@remix-run/ui/tabs'
;<button mix={[tabs.tab({ name: 'account' }), fastClick()]}>Account</button>
```

The utility dispatches an untrusted click and suppresses the browser's release click at the element. Ancestor capture listeners can still observe both events. Touch, pen, keyboard and assistive technology retain native clicks.

Once an action runs on mouse-down, dragging away before release cannot cancel it.
