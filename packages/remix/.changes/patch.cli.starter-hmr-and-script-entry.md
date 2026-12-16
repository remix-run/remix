Updates to apps created with `remix new`:

- `hmr.ts` uses `browserHmrChannel: { mode: 'fetch' }` from `remix/node-hmr`, starts its HMR proxy with `serve()` from `remix/node-fetch-server` (forwarding `HMR_PROXY_PORT` when `PORT=0`), and reports `HMR_PORT` conflicts before starting the app server.
- Starter apps resolve `scriptEntry` per request via middleware so `watch` and `hmr` pick up asset graph updates without a server restart.

See the [`@remix-run/cli` changelog](https://github.com/remix-run/remix/blob/main/packages/cli/CHANGELOG.md) for details.
