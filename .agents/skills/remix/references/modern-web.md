# Modern Browser UI in Remix

Remix recommends Google Chrome's [Modern Web Guidance](https://github.com/GoogleChrome/modern-web-guidance) skill (`npx modern-web-guidance@latest install`) as the companion reference for modern web platform best practices. Rather than vendoring that corpus into Remix or making web fetches on every task, use it directly when installed — and use this reference to translate its vanilla HTML/CSS/JS patterns (or any MDN/Chrome docs example) into idiomatic Remix. Check the installed Remix guides and API READMEs through `node_modules/remix/INDEX.md` first — they define the contract for the app's version.

Check feature support against the app's supported browser versions rather than assuming a Baseline label covers older clients, and keep a working fallback when a native feature is an enhancement. Prefer existing Remix primitives when they already cover the behavior.

## Translate Web-Platform Examples to Remix

Remix components are not React. Keep server-rendered content intact and place browser work in the smallest `clientEntry` that owns the interaction.

| Web-platform pattern   | Remix implementation                                                                                                                                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native attributes      | Check the installed JSX declarations for supported spellings (such as `popover`, `popovertarget`, `commandfor`, `fetchPriority`/`fetchpriority`) instead of casting with `as any`. A type assertion does not add browser or framework support. |
| Control and label IDs  | Use `handle.id` instead of React's `useId()`, adding distinct suffixes when an instance needs multiple IDs.                                                                                                                                    |
| Event listeners        | Use `on()` from `remix/component`. Pass its `signal` to async or DOM work that should stop when the handler re-runs or the element is removed.                                                                                                 |
| Element-owned DOM work | Use `ref((node, signal) => ...)` from `remix/component` after insertion. Disconnect observers and clean up element-owned work when `signal` aborts.                                                                                            |
| DOM work after render  | Use `handle.queueTask((signal) => ...)` or await `handle.update()` before reading committed DOM. Check `signal.aborted` before continuing; setup and render can also run on the server.                                                        |
| Component styles       | Use `css()` from `remix/component`. Self-selectors require `&` (such as `&:modal`, `&::backdrop`, `&[open]`; `:modal` alone matches descendants). Nest relevant `@media`, `@supports`, and `@starting-style` rules beside their styles.        |

Match cleanup to the work's lifetime: a queued task's signal aborts on the next render or removal, while `handle.signal` lasts until the component unmounts.

Document-wide theme rules (`:root`) and standalone at-rules (`@property`, `@position-try`, `@view-transition`) belong in a stylesheet rather than inside a component `css()` mixin.

## Overlays, Motion, and Verification

- **Overlays:** Decide whether the overlay blocks the page before choosing `<dialog>` (`showModal()`) vs. a non-modal `popover`. Preserve trigger, dismissal (including Escape where expected), and focus return. When animating to/from the top layer, verify live open state across component updates and frame reloads — native DOM state and JSX attributes do not always change together.
- **Motion:** Keep a usable final state under `prefers-reduced-motion: reduce`. Use CSS media queries for CSS motion. If the app uses `@remix-run/ui/animation`, note that `prefersReducedMotion()` reads the current preference without subscribing and animation mixins do not check it automatically — check it at render or playback.
- **Verification:** Exercise the real user path in the browser rather than relying on screenshots or internal state setters alone. For modals, test Tab/Shift+Tab, background interaction, and focus restoration; for reduced motion, observe the moving property under both preferences; for themes, test explicit stored preferences separately from OS `prefers-color-scheme`; for layout shifts, inspect element positions or `layout-shift` entries during the interaction (CLS ignores shifts with `hadRecentInput`).
