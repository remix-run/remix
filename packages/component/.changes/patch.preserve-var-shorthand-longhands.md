Fix regressions introduced in the `@layer rmx` stylesheet and `css()` runtime optimizations:

- Preserve untouched longhand sides of `var()` shorthands (such as `padding: var(--pad)` paired with `paddingTop` or `paddingLeft`) during server-style adoption and multi-rule client insertion by splitting raw CSS text instead of round-tripping through `CSSRule.cssText`.
- Identify `@layer rmx` server styles via `CSSLayerBlockRule` so `@keyframes rmx` rules are not unwrapped as layer blocks, and leave server `<style>` tags in place if rule adoption drops parsed rules.
- Snapshot unfrozen flat style objects in `css()` so in-place mutation followed by cloning updates styles reliably, and track `StyleManager` instance swaps.
- Ensure `css()` class updates and removals still apply to the DOM on retry after a child component throws during rendering, and avoid leaking `css()` rules if a custom mixin throws.
