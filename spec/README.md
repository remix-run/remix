# Remix Wire Protocol v1

The Remix Wire Protocol lets any HTTP server drive a Remix frontend with HTML and plain JSON. The server can stream parts of a page and attach browser behavior to HTML without running JavaScript or using a bundler.

V1 is a working draft. The [specification](./wire-protocol-v1.md) defines the wire format and includes [example requests and responses](./wire-protocol-v1.md#appendix-b-end-to-end-wire-traces). The [production plan](./production-plan.md) describes how to offer v1 in Remix 3 and make it the default in Remix 4.

## Check the draft

Run this from the repository root to check the examples, verify links between [spec clauses](./conformance/clauses.json) and tests, and list known coverage gaps.

```sh
node spec/conformance/ratchet.ts --gaps
```

This is a static check. It does not run the browser tests.

## Run the conformance suite

Start a dedicated test server that implements the [fixture contract](./conformance/FIXTURES.md) and serves a v1 browser client. This directory includes the tests only. The suite resets server state, so never point it at a live app.

```sh
pnpm exec playwright install chromium firefox webkit
BASE_URL=http://127.0.0.1:3000 pnpm exec playwright test --config spec/conformance/playwright.config.ts
```

Chromium runs the full suite. Firefox and WebKit also run the scenario with JavaScript disabled.

The results apply to the client and server tested together. The fixture reports its own subrequest results, so verify redirects, cancellation and destination checks separately with the actual HTTP resolver.
