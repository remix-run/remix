# %%RMX_APP_DISPLAY_NAME%% Agent Guide

This app was scaffolded with `remix new`. Use these conventions when continuing to build it out.

## Commands

```sh
npm i
npm run dev
npm run hmr
npm run start
npm test
npm run typecheck
```

Use `npm run hmr` for live server and browser updates; `npm run dev` only watches and restarts the server. `npm run start` runs in production mode without a separate build step.

## Building Features

Refer to `./.agents/skills/remix/SKILL.md` for the full Remix mental model and how to find guides and API READMEs through `node_modules/remix/INDEX.md`.

### Interactive Components

- Wrap browser-hydrated components in `clientEntry(import.meta.url, Component)` inside `app/**/public/*.tsx` (props passed from SSR must be JSON-serializable).
- A component's setup function runs once per instance and returns a render function. Store state in setup locals, mutate them, and call `handle.update()` to re-render; read changing props from `handle.props`.
- Event handlers use `mix={on('click', async (event, signal) => ...)}`. The handler `signal` aborts automatically on re-entry or unmount — pass `{ signal }` to `fetch()` and check `if (signal.aborted) return`.
- Schedule mount or post-commit browser work with `handle.queueTask((signal) => ...)`.

## Starter Layout

- `app/routes.ts` defines the shared route contract used by server and browser modules for type-safe hrefs
- `app/router.ts` wires routes to controllers and installs the standard Remix component renderer used by actions
- Put top-level route actions in `app/actions/controller.tsx`; add `app/actions/<route-key>/controller.tsx` for nested route maps. `app/actions/controller.test.ts` is the root controller's router smoke test
- `app/actions/document.tsx` renders the shared HTML shell (`<ImportMap>`, preloads, browser entry script) — keep and reuse across pages
- `app/actions/public/entry.ts` boots the browser hydration runtime — keep it; put browser-hydrated components under `app/**/public/`
- `app/actions/public/prompt-button.tsx` is a small starter `clientEntry` example (safe to delete once you replace the welcome page)
- `app/actions/home-page.tsx`, `public/remix-wordmark.svg`, and `public/welcome-icons.svg` are the decorative welcome page — safe to replace or delete without reading
- `app/assets.ts` owns the server-side asset pipeline used by the asset route and render middleware
- Root `public/` contains static files served unchanged from the app root

This starter intentionally begins small; add directories like `app/data/`, `app/middleware/`, `app/ui/`, and `test/` only when you need them.
