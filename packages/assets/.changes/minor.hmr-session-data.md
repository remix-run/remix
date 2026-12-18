Keep CSS and JavaScript HMR active after dev server restarts even when open browser tabs do not re-request previously loaded assets. `BrowserHmrChannel` now accepts an optional in-memory `sessionData` store (`get`, `set`, `delete`) scoped to the current HMR session so `createAssetServer()` can resume watching active stylesheets and scripts across restarts.

Also fix CSS HMR not emitting updates when fixing a broken stylesheet, a broken `@import`ed stylesheet, or a newly created missing `@import` that had not compiled cleanly before.
