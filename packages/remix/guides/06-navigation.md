---
title: Navigation
description: How Remix enhances links and forms with client navigation, prefetching, pending feedback, and optimistic UI.
---

Once `run()` starts the browser runtime, Remix enhances same-origin links and forms through the browser's [Navigation API](https://developer.mozilla.org/en-US/docs/Web/API/Navigation_API) without a separate client-side router. Pages stay standard HTML links and forms, while client navigation reconciles updated HTML in place and preserves hydrated component state.

## Client navigation {#client-navigation}

Keep using real anchors and forms. After [`run()`](/interactivity/#browser-entry-with-run) starts, Remix intercepts eligible same-origin navigations through the browser's Navigation API and updates the page without a full document reload. Because the browser still owns the URL bar, history, scroll restoration, and native tab loading spinner, seeing the favicon spin during a slow fetch is expected Navigation API behavior rather than a full reload. Cross-origin links, downloads, and browsers without JavaScript or Navigation API support fall back to standard multi-page navigation automatically.

```tsx filename=app/ui/album-link.tsx
import type { Handle } from "remix/component";

import { routes } from "../routes.ts";

function AlbumLink(handle: Handle<{ albumId: string; title: string }>) {
  return () => (
    <a href={routes.albums.show.href({ albumId: handle.props.albumId })}>{handle.props.title}</a>
  );
}
```

Plain `<form method="post">` submissions work the same way. Remix sends the form's `FormData`, follows `303` redirects, reconciles the rendered response in place, and replaces the history entry when posting to the current URL so Back returns to the previous page rather than the POST. On an in-place form such as a favorite toggle, add `data-rmx-reset-scroll="manual"` and `data-rmx-reset-focus="manual"` so submitting keeps the visitor's scroll position and focus where they are.

Use `navigate(href, options)` when navigation begins in code. Apply `link(href, options)` to any HTML host that should behave like a link, such as a card whose whole surface is interactive:

```tsx filename=app/ui/album-navigation.tsx
import { link, navigate, on } from "remix/component";
import type { Handle } from "remix/component";

import { routes } from "../routes.ts";

function AlbumNavigation(handle: Handle<{ albumId: string; title: string }>) {
  return () => {
    let href = routes.albums.show.href({ albumId: handle.props.albumId });

    return (
      <div>
        <article mix={link(href)}>{handle.props.title}</article>
        <button mix={on("click", () => navigate(href, { history: "replace" }))} type="button">
          Replace current album
        </button>
      </div>
    );
  };
}
```

On a non-anchor host, `link(...)` adds `role="link"`, makes the element keyboard-focusable when needed, handles Enter and mouse or modifier-key activation, and reflects a disabled host with `aria-disabled`. Prefer an anchor when its markup fits, and use `link(...)` when making another host act as a link is an intentional part of the UI.

Native anchors and forms can control frame-aware navigation with attributes that correspond to the `link(...)` and `navigate(...)` options:

| Attribute / Option                 | Behavior                                                                                                  |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `data-rmx-target` / `target`       | Names the mounted frame to reload instead of the top frame.                                               |
| `data-rmx-src` / `src`             | Provides the same-origin URL to fetch for `data-rmx-target` while `href` stays the browser's destination. |
| `data-rmx-history="push\|replace"` | Controls how navigation updates history, including overriding a form's default.                           |
| `data-rmx-reset-scroll="manual"`   | Preserves the current scroll position instead of resetting `"after-transition"` (the default).            |
| `data-rmx-reset-focus="manual"`    | Disables automatic focus reset instead of resetting `"after-transition"` (the default).                   |
| `data-rmx-document`                | Opts out of interception and lets the browser perform a full-document navigation.                         |

The top frame (the current page's top-level region) follows the browser URL. When `data-rmx-target` is omitted, an intercepted navigation reloads the top frame and reconciles the new HTML into the live DOM instead of replacing `<body>`, so unchanged DOM state (sidebar scroll position, draft input text, playing media, and hydrated client-entry state) survives across navigations while receiving updated server props. When switching between records should reset a container's DOM and component state instead of reusing it, give that container a `data-rmx-key` attribute such as `<article data-rmx-key={album.id}>`. If a target does not match a mounted frame, or if `data-rmx-src` is invalid or cross-origin, the browser falls back to a full document navigation. Native form navigation preserves method, body, files, and submitter overrides, and Back/Forward traversal reloads the destination document.

These attributes pair directly with [named frames](/streaming-ui-with-frames/#frames-and-partial-server-rendered-ui) and [forms that target a frame](/streaming-ui-with-frames/#navigate-a-frame-with-a-form).

## Pending and optimistic UI {#optimistic-ui}

For links and forms Remix handles as [client navigations](#client-navigation), listen for [`rmx:navigation`](../src/component/README.md#following-a-form-submission). The event dispatches on the triggering link, button, or form and bubbles up to `window`. It carries the submitted `formData`, and its `finished` promise resolves with an `AbortSignal` after rendering and navigation complete (including redirects) and rejects on failure. Cancellation resolves with an aborted signal. [Add pending feedback](/forms-and-mutations/#add-pending-feedback) shows a save button built on `rmx:navigation`.

Because `rmx:navigation` bubbles to `window`, a single listener can drive global pending UI such as a top progress bar:

```tsx filename=app/ui/public/navigation-progress.tsx
import { clientEntry } from "remix/component";
import type { Handle } from "remix/component";

export const NavigationProgress = clientEntry(
  import.meta.url,
  function NavigationProgress(handle: Handle) {
    let pending = 0;

    handle.queueTask(() => {
      window.addEventListener(
        "rmx:navigation",
        async (event) => {
          pending++;
          handle.update();
          await event.finished.catch(() => {});
          if (handle.signal.aborted) return;
          pending--;
          handle.update();
        },
        { signal: handle.signal },
      );
    });

    return () => (pending > 0 ? <div role="progressbar" aria-label="Loading page" /> : null);
  },
);
```

Optimistic UI renders the expected result before the request completes. A hydrated form can render what it just submitted and let the server response replace it once `event.finished` settles:

```tsx filename=app/actions/albums/public/favorite-form.tsx lines=[16-28]
import { clientEntry, on } from "remix/component";
import type { Handle } from "remix/component";

export const FavoriteForm = clientEntry(
  import.meta.url,
  function FavoriteForm(handle: Handle<{ action: string; favorite: boolean }>) {
    let submitted: boolean | undefined;
    let failed = false;

    return () => {
      let favorite = submitted ?? handle.props.favorite;
      return (
        <form
          method="post"
          action={handle.props.action}
          mix={on("rmx:navigation", async (event, signal) => {
            submitted = event.formData?.get("favorite") === "true";
            failed = false;
            handle.update();
            try {
              await event.finished;
            } catch {
              if (!signal.aborted) failed = true;
            }
            if (signal.aborted) return;
            submitted = undefined;
            handle.update();
          })}
        >
          <input type="hidden" name="favorite" value={String(!favorite)} />
          <button type="submit" aria-pressed={favorite ? "true" : "false"}>
            Favorite
          </button>
          <span role="status">{failed ? "Couldn’t save. Try again." : ""}</span>
        </form>
      );
    };
  },
);
```

Optimistic state works best for reversible, predictable changes such as toggles, reordering, and adding a known item. Wait for the response when the server chooses the final value, performs a destructive operation, or can reject the request in ways the user must resolve first. When a browser-side model owns the data, keep the optimistic operation and its recovery policy in that model, and keep UI concerns such as a pending label, open menu, or focused control in the component.

## Prefetch links before navigation

Opt into link prefetching on plain, server-rendered `<a>` tags with `data-rmx-prefetch="intent|viewport"` (no `clientEntry` required). Remix loads the destination HTML without running its code, discovers and deduplicates its critical assets (stylesheets, module preloads, and explicit `<link rel="preload" as="image">` hints such as a full-size cover image), and lets the browser's HTTP cache handle storage. Built-in safeguards respect `Save-Data` and slow connections and pause `viewport` prefetching in background tabs.

Use `intent` to prefetch on hover, focus, or pointer press, or `viewport` to prefetch links when they enter the viewport (including links visible on initial load):

```tsx
<a href={routes.albums.show.href({ albumId: handle.props.albumId })} data-rmx-prefetch="intent">
  {handle.props.title}
</a>
```

For custom prefetch triggers in code, call `prefetch(...)`:

```ts
import { prefetch } from "remix/component";

import { routes } from "../routes.ts";

prefetch(routes.albums.show.href({ albumId: "thriller" }));
```

Remix does not ship a proprietary client prefetch cache. Reuse is driven by standard HTTP caching:

- **Assets served through `remix/assets`** use the caching and [fingerprinting settings](../src/assets/README.md#production-asset-settings) configured on your asset server.
- **Destination HTML** is only reused on click when the route response sends a `Cache-Control` header that allows the browser to keep it fresh. Without `Cache-Control`, discovered sub-assets still cache, but clicking the link fetches the HTML again.

Leave mutation-heavy or user-specific pages such as carts and checkouts uncached, and use `Vary: Cookie` (or short freshness windows) when shared chrome like a header badge can change after a mutation.

Only prefetch links whose GET requests are safe to make speculatively. See the [prefetching reference](../src/component/README.md#prefetching) for more information, including customizing prefetch behavior through `run({ prefetch })`.

## Enhancing forms with fetch and navigation

Choose the synchronization boundary that matches the UI before writing a custom submit handler:

| Pattern                                    | Use it when                                                                                   |
| ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Native form + `rmx:navigation`             | Default for mutations. Server renders validation errors or redirects; UI needs pending state. |
| Named `<Frame>` reload                     | Only one route-owned region should update without navigating the whole document.              |
| Custom `submit` + `fetch()` + `navigate()` | Component must inspect a non-HTML or error response directly before deciding to navigate.     |
| JSON endpoint + browser model              | Client model owns the data and no server-rendered HTML needs to change.                       |

Write your own `submit` handler when you need behavior that frame navigation doesn't provide, such as reading a plain error response inside the component before deciding whether to navigate:

```tsx filename=app/actions/albums/edit/public/album-edit-form.tsx lines=[26-56]
import { clientEntry, navigate, on } from "remix/component";
import type { Handle } from "remix/component";

import { routes } from "../../../../routes.ts";

interface Album {
  artist: string;
  id: string;
  title: string;
  year: number;
}

export const AlbumEditForm = clientEntry(
  import.meta.url,
  function AlbumEditForm(handle: Handle<{ album: Album }>) {
    let error: string | undefined;
    let pending = false;

    return () => {
      let { album } = handle.props;

      return (
        <form
          action={routes.albums.edit.action.href({ albumId: album.id })}
          method="post"
          mix={on("submit", async (event, signal) => {
            let form = event.currentTarget;
            event.preventDefault();
            error = undefined;
            pending = true;
            handle.update();

            try {
              let response = await fetch(form.action, {
                body: new FormData(form),
                method: form.method,
                signal,
              });

              if (signal.aborted) return;
              if (!response.ok) {
                error = await response.text();
                if (signal.aborted) return;
                pending = false;
                handle.update();
                return;
              }

              await navigate(response.url, { history: "replace" });
            } catch (caught) {
              if (signal.aborted) return;
              error = caught instanceof Error ? caught.message : "Unable to save album";
              pending = false;
              handle.update();
            }
          })}
        >
          <label>
            Title
            <input defaultValue={album.title} name="title" required />
          </label>
          <label>
            Artist
            <input defaultValue={album.artist} name="artist" required />
          </label>
          <label>
            Year
            <input defaultValue={album.year} name="year" required type="number" />
          </label>
          <button disabled={pending} type="submit">
            {pending ? "Saving…" : "Save album"}
          </button>
          {error ? <p role="alert">{error}</p> : null}
        </form>
      );
    };
  },
);
```

The server action is the same one the plain form posts to. A non-enhanced submission still receives its redirect or error response, while the enhanced path consumes that response, shows an error locally when it fails, and follows the controller's redirect URL with `navigate(...)`. A mutation can also [reload one route-owned frame](/streaming-ui-with-frames/#coordinating-forms-fetches-frame-reloads-and-navigation) without navigating the whole document.
