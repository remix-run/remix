Fix frame reload lifecycle edge cases around disposal, pre-aborted signals, and synchronous re-entrancy:

- Calling `frame.reload()` on a disposed frame now returns an aborted `AbortSignal` immediately without dispatching `reloadStart`/`reloadComplete` events or invoking `resolveFrame()`.
- Synchronous `reload()` or `dispose()` calls triggered inside `abort` or `reloadStart` listeners no longer allow an older or disposed reload to overwrite a newer reload, leave stale inherited reload state behind, or call `resolveFrame()` with an already-aborted signal.
- Switching a client `<Frame>` to a new `src` while an ancestor reload is inherited now settles the superseded inherited reload cleanly instead of leaving it active, and `dispose()` clears active reload state before aborting request signals.
