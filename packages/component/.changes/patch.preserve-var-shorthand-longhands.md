Fix regressions introduced in the `@layer rmx` stylesheet and `css()` runtime optimizations:

- Preserve untouched longhand sides of `var()` shorthands (such as `padding: var(--pad)` paired with `paddingTop` or `paddingLeft`) during server-style adoption and multi-rule client insertion by splitting raw CSS text instead of round-tripping through `CSSRule.cssText`.
- Identify `@layer rmx` server styles via `CSSLayerBlockRule` so `@keyframes rmx` rules are not unwrapped as layer blocks, and leave server `<style>` tags in place if rule adoption drops parsed rules.
- Guard duplicate `remove()` calls inside batched stylesheet removals and track per-rule deletion shifts accurately on partial failures.
- Snapshot unfrozen flat style objects in `css()` so in-place mutation followed by cloning updates styles reliably, and track `StyleManager` instance swaps.
- Restore direct `css()` class tracking when a child throws during host diffing before DOM props patch, avoid leaking direct `css()` refcounts if a custom mixin throws, and make `VirtualRoot.dispose()` idempotent for shared scheduler style batching.
