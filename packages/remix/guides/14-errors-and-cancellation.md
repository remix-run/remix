---
title: Errors and Cancellation
description: How expected HTTP failures, uncaught server errors, rendering failures, client runtime errors, and aborted work propagate through Remix.
---

This guide covers how Remix handles errors and cancelled work across the server, streaming renderer, frames, and browser runtime. You'll see when to return HTTP error responses directly, how to catch unexpected server and streaming failures, how to listen for browser runtime errors, and how to cancel in-flight work with [`AbortSignal`](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal).

## Return expected failures and 404s as responses

When input is invalid, a record is missing, or a user is not authorized, return a Web [`Response`](https://developer.mozilla.org/en-US/docs/Web/API/Response) with the matching status code directly. Do not `throw` a `Response` or `redirect()`. Remix treats any thrown value, including a `Response`, as an unexpected exception.

These examples render HTML with `context.render()` from [`remix/middleware/render`](../src/render-middleware/README.md) and read from a `context.db` attached by [database middleware](/data-and-validation/#give-actions-access-to-the-database):

```tsx filename=app/actions/albums/show/controller.tsx
// inside the show action for routes.albums.show:
let album = await context.db.find(albums, context.params.albumId);

if (album == null) {
  return context.render(
    <Document title="Album not found">
      <h1>Album not found</h1>
      <p>We could not find that album in the catalog.</p>
    </Document>,
    { status: 404 },
  );
}

return context.render(
  <Document title={album.title}>
    <AlbumDetails album={album} />
  </Document>,
);
```

Keep internal identifiers, SQL errors, and stack traces out of public response bodies.

For URLs that do not match any route in `app/routes.ts`, [`createRouter()`](../src/fetch-router/README.md) returns a plain-text `404` response by default. (A URL that matches under a different HTTP method returns `405 Method Not Allowed` with an `Allow` header instead.) Pass `defaultHandler` to render a custom app-wide `404` page, keeping JSX in a `.tsx` module:

```tsx filename=app/actions/not-found.tsx
import type { AppContext } from "../router.ts";
import { Document } from "./document.tsx";

export function notFound(context: AppContext) {
  return context.render(
    <Document title="Not found">
      <h1>Page not found</h1>
      <p>Check the URL or head back to the catalog.</p>
    </Document>,
    { status: 404 },
  );
}
```

```ts filename=app/router.ts
import { createRouter } from "remix/router";
import { render } from "remix/middleware/render";

import { notFound } from "./actions/not-found.tsx";
import { assets } from "./assets.ts";

export const router = createRouter({
  middleware: [render({ assets })],
  defaultHandler: notFound,
});
```

## Handle unexpected server errors {#uncaught-server-errors}

When an action or middleware throws an unexpected error, `router.fetch()` from [`remix/router`](../src/fetch-router/README.md) rejects with that error. Without an `onError` option, `serve()` from [`remix/node-fetch-server`](../src/node-fetch-server/README.md) logs the error with `console.error` and sends a plain-text `500` response (or `400` for an invalid `Host` header or literal backslash in the request path).

Pass `onError` to `serve()` (or `createRequestListener(handler, { onError })` with an existing `node:http` server) to forward errors to your logging service or return a custom error response:

```ts filename=server.ts
import { serve } from "remix/node-fetch-server";

import { router } from "./app/router.ts";

const server = await serve({
  port: Number(process.env.PORT ?? 44100),
  fetch: router.fetch,
  onError(error) {
    reportServerError(error);
    // Return undefined to keep the default 400/500 responses,
    // or return a Response to customize the body.
  },
});
```

Returning `undefined` preserves the adapter's `400` vs. `500` status selection. Once response bytes have started streaming to the client, the server cannot replace the status code with a `500` page.

On other Fetch runtimes such as Cloudflare Workers or Bun, wrap `await router.fetch(request)` in a `try`/`catch` at your server entry, skip logging when `request.signal.aborted` is true, and return a generic `500` response:

```ts
try {
  return await router.fetch(request);
} catch (error) {
  if (!request.signal.aborted) {
    reportServerError(error);
  }
  return new Response("Internal Server Error", { status: 500 });
}
```

## Report streaming render failures {#streaming-render-errors}

Pass `onError` to `render()` from [`remix/middleware/render`](../src/render-middleware/README.md) to observe errors thrown while rendering components or streaming [`<Frame>`](/streaming-ui-with-frames/) content:

```ts filename=app/router.ts
import { createRouter } from "remix/router";
import { render } from "remix/middleware/render";

import { assets } from "./assets.ts";

export const router = createRouter({
  middleware: [
    render({
      assets,
      onError(error) {
        reportRenderError(error);
      },
    }),
  ],
});
```

When a render error happens determines what the client sees:

- **Before the initial HTML shell flushes** (the root document or a blocking `<Frame>` without a `fallback`), `render()` reports the error to `onError` and rejects `router.fetch()` so the server adapter can return a `500`. Note that this fires both `render({ onError })` and `serve({ onError })`, so avoid double-alerting on the same error across both hooks.
- **After the initial HTML shell flushes**, the response status is already sent. If a non-blocking `<Frame>` fails before its replacement content arrives, Remix reports the error to `onError` and leaves its `fallback` in place.

Because `render()` throws shell errors itself, only middleware mounted _before_ `render()` sees the rejection. If an inner middleware mounted _after_ `render()` replaces or transforms the response body stream, `render()` loses shell tracking and the error is only reported to `onError` (the client receives a broken `200` stream). Mount [`compression()`](../src/compression-middleware/README.md) before `render()`, as covered in [middleware order](/request-handling/#middleware-order).

If you call `renderToStream()` from [`remix/component/server`](../src/component/server/README.md) directly without `render()` middleware, `onError` defaults to `console.error`, and pass `signal: request.signal` so disconnects cancel pending work.

## Handle frame-resolution failures {#frame-resolution-errors}

On the server, `render()` from [`remix/middleware/render`](../src/render-middleware/README.md) resolves `<Frame>` subrequests through your router. It renders HTML returned by the frame route, including `401` or `404` HTML fragments, rejects non-HTML frame responses (such as a plain-text `404`), and reports internal frame errors once through the enclosing render's `onError`.

In the browser, `run()` from [`remix/component`](../src/component/README.md) uses `defaultResolveFrame()` by default. It renders `2xx` and HTML `3xx`/`4xx` responses, and rejects `5xx` responses or non-HTML `3xx`/`4xx` responses (dispatching them on the app's `error` event).

To customize how failed frame requests are handled without losing form submissions, named-frame targeting, or streaming, wrap `defaultResolveFrame(src, options)`:

```ts filename=app/actions/public/entry.ts
import { defaultResolveFrame, run } from "remix/component";

let app = run({
  async loadModule(moduleUrl, exportName) {
    let mod = await import(moduleUrl);
    return mod[exportName];
  },
  async resolveFrame(src, options) {
    let response = await defaultResolveFrame(src, options);

    if (response.status === 401) {
      await response.body?.cancel();
      return "<p>Sign in to view this section.</p>";
    }

    return response;
  },
});
```

Because `defaultResolveFrame()` already rejects non-HTML `4xx` responses before returning, the `response.status === 401` branch above handles HTML `401` responses. Pass a custom `fetch` option to `defaultResolveFrame()` if a `401` endpoint returns JSON or plain text.

## Handle browser runtime errors with run()

The app runtime returned by `run()` from [`remix/component`](../src/component/README.md) is an [`EventTarget`](https://developer.mozilla.org/en-US/docs/Web/API/EventTarget) that dispatches `error` events for hydration, component render, scheduler, and frame failures. Attach one listener to your `app` instance in `app/actions/public/entry.ts` to report `event.error`:

```ts filename=app/actions/public/entry.ts
// using `app` returned by run(...) in your browser entry:
app.addEventListener("error", (event) => {
  reportClientError(event.error);
});
```

This listener covers runtime and render failures, not arbitrary rejected promises inside your own `on()` event handlers.

`app.ready()` also rejects if initial hydration fails, in addition to dispatching `error`. If you need to tear down the browser runtime completely (for example, before navigating to a static fallback page), call `app.dispose()`. Note that `app.dispose()` removes hydrated client-entry DOM, adopted `css()` stylesheets, and navigation interception rather than leaving hydrated components in place.

## Cancel server work with request.signal

When a client disconnects, `request.signal` aborts. [`remix/router`](../src/fetch-router/README.md) checks `request.signal` at three boundaries:

1. Before routing starts, `router.fetch()` rejects immediately with `request.signal.reason` if the signal is already aborted.
2. Before each middleware and action runs, the router stops the chain if the signal has aborted.
3. When an async middleware or action settles after the signal aborts, the router cancels the body of any returned `Response` and rejects with `request.signal.reason`, even if the handler threw its own error.

The router does not interrupt work that is already in progress. Pass `context.request.signal` into any API that accepts an `AbortSignal`, such as `fetch()`, and check `context.request.signal.aborted` between steps for work that does not:

```ts filename=app/actions/albums/show/controller.tsx
// inside an action that calls an upstream service:
let upstream = await fetch(`https://catalog.example/albums/${context.params.albumId}`, {
  signal: context.request.signal,
});
```

[`remix/node-fetch-server`](../src/node-fetch-server/README.md) recognizes request-abort rejections and closes out the request without calling `onError`, so normal client disconnects are not logged as `500` errors. If you write logging middleware around `await next()`, mount it before `render()` and check `context.request.signal.aborted` before reporting the error (remembering that internal `<Frame>` subrequests also pass through router middleware):

```ts filename=app/middleware/error-logger.ts
import type { Middleware } from "remix/router";

export function logErrors(): Middleware {
  return async (context, next) => {
    try {
      return await next();
    } catch (error) {
      if (!context.request.signal.aborted) {
        console.error(`${context.method} ${context.url.pathname} failed:`, error);
      }
      throw error;
    }
  };
}
```

## Cancel browser work with component signals

In the browser, [`remix/component`](../src/component/README.md) provides an `AbortSignal` for each kind of component work so a second click, a re-render, or an unmount cancels stale async work:

- **Event handlers:** `(event, signal)` in `on(...)` aborts when the event fires again or the component unmounts.
- **Post-render tasks:** `(signal)` in `handle.queueTask(...)` and the signal resolved by `await handle.update()` abort on the next render or unmount.
- **Element refs:** `(node, signal)` in `ref(...)` aborts when the element is removed.
- **Component lifetime:** `handle.signal` aborts when the component unmounts.

Pass the signal to `fetch()` or `addEventListener()`, and remember that an aborted `fetch()` rejects its promise. For timers, listen for `abort` and call `clearTimeout()` or `clearInterval()`. See [async work and cancellation](/interactivity/#optimistic-updates-and-cancellation-with-handle-signal) and [element refs](/interactivity/#refs-attrs-and-dom-lifecycle) for complete examples.
