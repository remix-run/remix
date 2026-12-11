Fix three prefetch edge cases around link mutations, late-mounting named frames, and nested frame traversals:

- Pressing an intent-prefetched link whose destination (`href`, `data-rmx-src`, or `data-rmx-target`) changed while hovered or focused—or whose link became eligible after the initial intent delay—now prefetches the updated destination instead of skipping it as already prefetched.
- Visible `data-rmx-prefetch="viewport"` links targeting a named `<Frame>` now re-observe and prefetch when that frame registers after initial load, and in-flight anchor prefetches targeting a named frame are cancelled if the frame unmounts.
- Nested frame traversals in `defaultPrefetch()` no longer rejoin an unrelated later fetch for a frame already visited and completed in the same traversal.
