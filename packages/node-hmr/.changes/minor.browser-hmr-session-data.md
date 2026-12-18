Add an in-memory `sessionData` store (`get`, `set`, `delete`) to `BrowserHmrChannel` returned by `createBrowserHmrChannel()` in `@remix-run/node-hmr/runtime`. Data stored in `sessionData` survives child process restarts and hot reloads within the current `node-hmr` supervisor session and is cleared when the supervisor stops.

Also retain active watched directories across graceful child shutdowns and entry hot updates, and wait for in-flight `createBrowserHmrChannel()` calls before sending `server-ready` so restored watched files are registered before retained directories are cleared.
