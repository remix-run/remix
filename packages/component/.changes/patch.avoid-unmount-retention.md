Fixed a memory retention issue where unmounted components and detached DOM subtrees could remain pinned in memory after removal.

- `sharedAbortedSignal`, `sharedAbortError`, and `reentryError` are now initialized at module scope instead of lazily inside component removal, mixin teardown, or event re-entry paths, preventing V8's `DOMException` stack capture from retaining live component closures, vnodes, or DOM elements for the lifetime of the page.
- `ComponentInstance.remove()` now clears internal vnode, parent, queue, render function, and context references after aborting lifecycle signals so a retained component `handle` does not pin its unmounted subtree.
