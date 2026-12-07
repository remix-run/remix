# Fast click

Use `fastClick()` to run an element's existing click behavior on primary mouse-down instead of release. It works with native controls and mixins that already respond to clicks.

## Usage

```tsx
import { fastClick } from '@remix-run/ui/fast-click'
import * as tabs from '@remix-run/ui/tabs'

function AccountTabs() {
  return () => (
    <tabs.Context defaultActiveTab="account">
      <div mix={tabs.root()}>
        <div aria-label="Settings" mix={tabs.list()}>
          <button mix={[tabs.tab({ name: 'account' }), fastClick()]}>Account</button>
          <button mix={[tabs.tab({ name: 'security' }), fastClick()]}>Security</button>
        </div>
        <div mix={tabs.panel({ name: 'account' })}>Account settings</div>
        <div mix={tabs.panel({ name: 'security' })}>Security settings</div>
      </div>
    </tabs.Context>
  )
}
```

## `fastClick()`

Takes no options. Dispatches an untrusted click on mouse-down, then suppresses the browser's release click at that host. Existing click handlers, checkbox and radio state, label forwarding, links, form submission and reset run once. Touch, pen, keyboard and assistive technology retain native clicks. Secondary mouse buttons, modified presses and disabled hosts are ignored.

A plain label that wraps or points at a fast-click control also activates it on mouse-down. Dialog triggers and close buttons, and popover anchors with a `focusOnShow()` target, preserve the overlay's focus handling. Select and menu triggers already open on mouse-down without this mixin.

The duplicate release click is still suppressed if a rerender moves or removes the mixin after the early click.

## Behavior notes

Moving away before release cannot cancel an action that already ran on mouse-down. Choose early clicking per element where that behavior is appropriate.

The early click has `isTrusted: false`. Ancestor capture listeners can see both it and the later browser click before suppression at the host. This mixin cannot substitute a trusted browser event.
