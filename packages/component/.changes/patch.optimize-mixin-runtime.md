Custom `createMixin()` mixins allocate less memory and handle edge cases more reliably, with no changes to app code.

- Host mixin runtimes now use a prototype-backed class with lazy handle properties instead of allocating per-host closure bags and `Set` instances, and batch same-host `insert` and `reclaimed` dispatches into a single commit callback.
- Single-mixin hosts returning a passthrough or plain element patch now skip intermediate descriptor arrays and redundant prop copies.
- Reclaimed hosts now refresh their ancestor context lookup when moved under a new provider, setup failures clean up active slot state and abort signals cleanly, pre-aborted listener signals no longer flip lifecycle tracking flags, and queued `handle.update()` calls are skipped once a host begins removal.
