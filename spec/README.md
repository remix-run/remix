# Remix Wire Protocol v1

This [working draft](./wire-protocol-v1.md) describes how an HTTP server can drive a Remix frontend with HTML and plain JSON. The [plan](./production-plan.md) is to offer v1 in Remix 3 and make it the default in Remix 4. Current Remix packages do not yet speak v1.

## Start with one route

Serve a complete page for `GET /orders`. Put the list and its pagination links inside a named frame.

```html
<!-- rmx:f:f1 -->
<ul>
  <li>Order 101</li>
</ul>
<a href="/orders?page=2" data-rmx-target="orders">Next page</a>
<!-- /rmx:f -->
<script type="application/json" data-rmx-data>
  { "f": { "f1": { "status": "resolved", "name": "orders", "src": "/orders" } } }
</script>
```

With a v1 client running, the link requests `/orders?page=2` with `Remix-Version: 1`, `Remix-Frame: true` and `Remix-Target: orders`. Return just the new list and pagination links. Leave out the outer frame markers. For ordinary visits, return the whole page. Send `Content-Type: text/html; charset=utf-8` and `Vary: Remix-Version, Remix-Frame, Remix-Target` on both responses.

The server can use the same template for the list in both cases. No server-side JavaScript, manifest, bundler or streaming support is required. Without JavaScript the link still loads page two.

## Check the draft

From the repo root, run the static checks with the repo's Node version.

```sh
node spec/conformance/ratchet.ts --gaps
```

The [registry](./conformance/clauses.json) links selected spec text to numbered tests. The checker validates links, marked keywords, JSON examples and template delimiters. Coverage labels are human assessments. The command does not execute browser tests or prove that an assertion enforces the whole clause. Use `--json` for a report and `--tighten` to record improved bounds.

## Run the full example application tests

Use a dedicated server implementing the [fixture contract](./conformance/FIXTURES.md), including its test-only control endpoints, and a matching v1 browser client. This directory contains the tests only. An ordinary Remix app will not work as the fixture.

```sh
pnpm exec playwright install chromium firefox webkit
BASE_URL=http://127.0.0.1:3000 pnpm exec playwright test --config spec/conformance/playwright.config.ts
```

Chromium runs the full suite. Firefox and WebKit also run the JavaScript-disabled scenario. Use `--project=chromium` for a shorter run. The tests share server state and run one at a time. Do not point them at a live app.

A passing run describes the tested pair. In particular, the subrequest fixture reports its own results. Test the actual HTTP resolver separately before relying on its redirect, cancellation or destination checks.
