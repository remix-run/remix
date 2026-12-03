Updates to apps created with `remix new`:

- `server.ts` now uses `serve()` from `remix/node-fetch-server`, closing idle and speculative connections immediately on `SIGINT` or `SIGTERM` and draining active production requests for up to 30 seconds before shutting down.
- `hmr.ts` reports HMR port conflicts without starting the app server, avoiding secondary `EPIPE` errors.
- The starter welcome page moves inline SVGs into `public/`, simplifies the starter CSS and `PromptButton` component, clarifies `AGENTS.md`, and updates the bundled Remix agent skill with modern browser UI guidance.

See the [`@remix-run/cli` changelog](https://github.com/remix-run/remix/blob/main/packages/cli/CHANGELOG.md) for details and the `hmr.ts` diff to apply the port-conflict fix to an existing app.
