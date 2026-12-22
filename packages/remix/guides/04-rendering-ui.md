---
title: Rendering UI
description: How to build pages from Remix components, props, context, document shells, styles, and first-party UI.
---

Remix pages are [`remix/component`](../src/component/README.md) trees. An action passes a tree to `context.render(...)`, and the render middleware streams it back as an HTML `Response` with component styles and an import map in `<head>`.

The component model is the same on the server and in the browser. Components render on the server by default and only ship their code to the browser when wrapped in a [hydration boundary](/interactivity/#cliententry) to handle events or use browser APIs.

## The Remix component model {#the-remix-component-model}

A Remix component is a setup function that returns a render function. Setup runs once when Remix
creates the component. Render runs immediately after setup and again whenever the component updates.

```tsx filename=app/ui/album-heading.tsx
import type { Handle } from "remix/component";

type AlbumHeadingProps = {
  artist: string;
  title: string;
};

export function AlbumHeading(handle: Handle<AlbumHeadingProps>) {
  // Setup: runs once for this component instance.

  return () => {
    // Render: runs for the initial render and every update.
    return (
      <header>
        <p>{handle.props.artist}</p>
        <h1>{handle.props.title}</h1>
      </header>
    );
  };
}
```

Render components with JSX, such as `<AlbumHeading artist="..." title="..." />`. Each JSX use
creates its own instance with its own setup scope.

The render function returns a `RemixNode`. That includes host elements such as `<main>`, other Remix
components, strings, numbers, booleans, `null`, `undefined`, and nested arrays of those values.
Fragments let you return siblings without adding another DOM element:

```tsx filename=app/ui/album-byline.tsx
import type { Handle } from "remix/component";

export function AlbumByline(handle: Handle<{ artist: string; year: number }>) {
  return () => (
    <>
      <span>{handle.props.artist}</span>
      <span>{handle.props.year}</span>
    </>
  );
}
```

```tsx
import { css, on } from "remix/component";
import type { Handle } from "remix/component";

export function ComponentModelDemo() {
  return () => (
    <div mix={css({ display: "flex", gap: "0.75rem" })}>
      <VoteButton album="Thriller" initialVotes={12} />
      <VoteButton album="Bad" initialVotes={9} />
    </div>
  );
}

function VoteButton(handle: Handle<{ album: string; initialVotes: number }>) {
  let votes = handle.props.initialVotes;

  return () => (
    <button
      type="button"
      mix={[
        on("click", () => {
          votes++;
          handle.update();
        }),
        css({
          display: "grid",
          gap: "0.25rem",
          minWidth: "9rem",
          padding: "1rem",
          border: 0,
          borderRadius: "12px",
          background: "light-dark(white, #2a2a30)",
          color: "light-dark(#151515, #f4f4f5)",
          font: "inherit",
          textAlign: "left",
          cursor: "pointer",
          transition: "box-shadow 150ms ease, transform 150ms ease",
          "&:hover, &:focus-visible": {
            boxShadow: "0 8px 24px light-dark(rgb(0 0 0 / 0.2), rgb(0 0 0 / 0.5))",
            transform: "translateY(-2px)",
          },
        }),
      ]}
    >
      <strong mix={css({ color: "light-dark(#d83a5a, #ff6b88)", fontSize: "2rem" })}>
        {votes}
      </strong>
      <span>{handle.props.album}</span>
    </button>
  );
}
```

## Props, local state, context, and updates {#handle-props-setup-render-and-updates}

Every component receives a `Handle` with its props and the methods that control rendering. The
[`Handle` reference](../src/component/README.md#handle) lists every member.

`handle.props` is a stable object whose property values are replaced before each render, so
callbacks and render output should read current values from it.
Destructuring the object is safe. Destructuring one of its properties in setup captures only the
initial value.

```tsx
import type { Handle } from "remix/component";

function AlbumTitle(handle: Handle<{ title: string }>) {
  let { props } = handle;
  let initialTitle = props.title;

  return () => <h1 title={`Originally ${initialTitle}`}>{props.title}</h1>;
}
```

Local state is ordinary JavaScript declared in setup scope. Store values that affect rendering and
derive everything else inside render:

```tsx filename=app/ui/album-list.tsx
import { on } from "remix/component";
import type { Handle } from "remix/component";

type Album = {
  id: string;
  title: string;
  year: number;
};

export function AlbumList(handle: Handle<{ albums: Album[] }>) {
  let filter = "";

  return () => {
    let visibleAlbums = handle.props.albums.filter((album) =>
      album.title.toLowerCase().includes(filter.toLowerCase()),
    );

    return (
      <div>
        <input
          aria-label="Filter albums"
          mix={on("input", (event) => {
            filter = event.currentTarget.value;
            handle.update();
          })}
          type="search"
        />
        <ul>
          {visibleAlbums.map((album) => (
            <li key={album.id}>{album.title}</li>
          ))}
        </ul>
      </div>
    );
  };
}
```

The input handler changes `filter`, then calls `handle.update()` to render with the new value.
Changing the variable alone doesn't render anything. Stable `key` values tell Remix which list items
are the same across renders, so their DOM, component state, focus, and typed input values survive
when the list changes order.

`handle.id` is a stable identifier for the component instance. It is useful when a reusable control
needs to connect a label, input, description, or ARIA relationship without requiring an `id` prop:

```tsx
import type { Handle } from "remix/component";

function AlbumSearch(handle: Handle) {
  return () => (
    <div>
      <label htmlFor={handle.id}>Search albums</label>
      <input id={handle.id} name="query" type="search" />
    </div>
  );
}
```

Use component context when descendants need a value that does not belong on every intermediate
component. The provider type is the context key, so `get()` remains typed:

```tsx filename=app/ui/catalog.tsx
import type { Handle, RemixNode } from "remix/component";

type CatalogContext = {
  currency: "USD" | "EUR";
};

export function Catalog(handle: Handle<{ children?: RemixNode }, CatalogContext>) {
  handle.context.set({ currency: "USD" });

  return () => handle.props.children;
}

export function AlbumPrice(handle: Handle<{ amount: number }>) {
  let catalog = handle.context.get(Catalog);

  return () => (
    <span>
      {catalog.currency} {handle.props.amount.toFixed(2)}
    </span>
  );
}
```

Calling `handle.context.set(...)` stores a value but does not schedule an update. For context that
changes in the browser, update the provider or share a
[`TypedEventTarget`](/interactivity/#saving-a-client-owned-document), a typed version of the DOM's
[`EventTarget`](https://developer.mozilla.org/en-US/docs/Web/API/EventTarget) exported from
[`remix/component`](../src/component/README.md). Then only consumers that listen for the change need to update.

When a provider sets a new value and updates, consumers must read the context inside their render
function to see it. A value read in setup stays the one from the first render.

## Server and browser work {#server-and-browser-work}

Setup and render run wherever the component renders, including on the server. Event handlers and the
parts of the handle that react to a live page only do work in the browser:

| API                      | On the server | In the browser                                    |
| ------------------------ | ------------- | ------------------------------------------------- |
| Setup and render         | Run           | Run                                               |
| `on(...)` event handlers | Not attached  | Run when the event fires                          |
| `handle.update()`        | Throws        | Schedules a render                                |
| `handle.queueTask(task)` | Does nothing  | Runs `task` after the next render reaches the DOM |
| `handle.signal`          | Never aborted | Aborted when the component is removed             |

Keep setup and render free of browser globals such as `window`, `document`, and `localStorage`.
Put browser-only work in event handlers or queued tasks. A component only runs in the browser when it
mounts in a [client-only root](/interactivity/#client-only-roots) or sits inside a
[hydration boundary](/interactivity/#cliententry).

Queue a task from setup for work that should start once the component is in the page, such as
reading browser storage:

```tsx filename=app/ui/recently-viewed.tsx
import type { Handle } from "remix/component";

export function RecentlyViewed(handle: Handle) {
  let titles: string[] | undefined;

  handle.queueTask(() => {
    let stored = localStorage.getItem("recently-viewed");
    titles = stored ? JSON.parse(stored) : [];
    handle.update();
  });

  return () => {
    if (!titles) return <p>Loading recently viewed albums…</p>;
    if (titles.length === 0) return null;

    return (
      <ul>
        {titles.map((title) => (
          <li key={title}>{title}</li>
        ))}
      </ul>
    );
  };
}
```

The server renders the loading message. In the browser, the queued task runs after the first render
reaches the DOM, reads `localStorage`, and renders the list.

Queued tasks also handle work that render discovers, such as
[loading data when a prop changes](../src/component/README.md#queued-tasks) or moving focus after an update.
Each task receives an [`AbortSignal`](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal)
that is aborted when the component renders again or is removed, so pass it to `fetch()` and check it
before using the result.

A timer or subscription that should last as long as the component should stop when `handle.signal`
aborts:

```tsx
// Inside setup:
handle.queueTask(() => {
  if (handle.signal.aborted) return;

  let interval = setInterval(() => handle.update(), 1000);
  handle.signal.addEventListener("abort", () => clearInterval(interval));
});
```

In hydrated components, these updates usually start in [event handlers](/interactivity/#events-with-on).
The Interactivity guide covers [when updates and queued tasks run](/interactivity/#state-updates-and-post-render-tasks)
relative to the DOM.

## Rendering pages through request context {#rendering-pages-through-request-context}

An action renders a page by returning `context.render(...)` with a component tree:

```tsx filename=app/actions/albums/controller.tsx
import { createController } from "remix/router";

import { routes } from "../../routes.ts";
import { getAlbum } from "./data.ts";
import { AlbumPage } from "./show-page.tsx";

export default createController(routes.albums, {
  actions: {
    async show(context) {
      let album = await getAlbum(context.params.albumId);

      if (album === undefined) {
        return new Response("Album not found", { status: 404 });
      }

      return context.render(<AlbumPage album={album} />);
    },
  },
});
```

`context.render(...)` comes from `render()` in
[`remix/middleware/render`](../src/render-middleware/README.md). Install it once in the
[router's middleware](/request-handling/#common-middleware), and every action can call
`context.render(...)` without importing a renderer. It also accepts a `ResponseInit` when a rendered
page needs a status or headers:

```tsx
return context.render(<AlbumPage album={album} />, {
  status: 404,
  headers: { "Cache-Control": "no-store" },
});
```

Most components do not need to know how the middleware turns their tree into a response. The
middleware
[streams the rendered tree](/streaming-ui-with-frames/#server-rendering-with-rendertostream-and-rendertostring),
and [frames](/streaming-ui-with-frames/#use-a-frame-for-route-owned-ui) let a page load route-owned
regions independently.

## Document shells, head content, and HTML responses {#document-shells-and-head-content}

Render every page inside one shared component that outputs the complete document, kept in a module
such as `app/actions/document.tsx`:

```tsx filename=app/actions/document.tsx lines=[24-28]
import type { Handle, RemixNode } from "remix/component";
import { ImportMap } from "remix/component/server";

import { getScriptEntry } from "../assets.ts";

export interface DocumentProps {
  children?: RemixNode;
  head?: RemixNode;
  title?: string;
}

export function Document(handle: Handle<DocumentProps>) {
  return () => {
    let { children, head, title = "Albums" } = handle.props;
    let { href, importMap, preloads } = getScriptEntry();

    return (
      <html lang="en">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
          <title>{title}</title>
          {head}
          <ImportMap value={importMap} />
          {preloads.map((preloadHref) => (
            <link key={preloadHref} rel="modulepreload" href={preloadHref} />
          ))}
          <script type="module" src={href}></script>
        </head>
        <body>{children}</body>
      </html>
    );
  };
}
```

`<ImportMap>` from [`remix/component/server`](../src/component/server/README.md) combines
the script entry's map with mappings from blocking client entries so the initial document contains
one complete [import map](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script/type/importmap).
An import map is a `<script type="importmap">` tag that tells the browser which URL to load for each
bare module specifier, such as [`remix/component`](../src/component/README.md).

Put `title`, `meta`, `link`, and `style` elements inside the document's explicit `<head>`, along with
global stylesheets, module preloads, icons, and the browser entry script. Load the
[entry href and its module graph](../src/assets/README.md#load-browser-scripts)
per request in router middleware and read it in `Document` with `getScriptEntry()`.

The renderer passes this tree to `createHtmlResponse()` from
[`remix/response/html`](../src/response/README.md). That helper preserves an existing doctype or
prepends `<!DOCTYPE html>`, sets `Content-Type: text/html; charset=UTF-8` unless the action supplied
one, and returns a normal Web `Response`.

## Styling with css and dynamic style values {#styling-with-css}

Use `css(...)` for static rules. It supports pseudo-selectors, pseudo-elements, descendant and
attribute selectors, and media queries with normal CSS nesting. Keep a style used at one JSX site
inline in that element's `mix`, with any explanatory comment beside the relevant rule:

```tsx filename=app/ui/album-card.tsx
import { css } from "remix/component";
import type { Handle } from "remix/component";

export function AlbumCard(handle: Handle<{ soldOut: boolean; title: string }>) {
  return () => (
    <article
      mix={css({
        border: "1px solid #d6d6d6",
        borderRadius: "12px",
        padding: "1rem",
        "&:hover": {
          borderColor: "#6d28d9",
        },
        "& .title": {
          marginBlock: "0 0.25rem",
        },
        "@media (max-width: 40rem)": {
          borderRadius: 0,
        },
      })}
      style={{ opacity: handle.props.soldOut ? 0.55 : 1 }}
    >
      <h2 class="title">{handle.props.title}</h2>
      <p>{handle.props.soldOut ? "Sold out" : "In stock"}</p>
    </article>
  );
}
```

The `css(...)` call creates a generated class and static rule, and the element's
[`mix` prop](/interactivity/#the-mix-prop) applies it. Name a style when multiple JSX sites share
it or when a variant map makes the supported choices clear. Keep named styles in the component's
module, and extract when the second use appears.

`css` also works as a template tag when you would rather write the rule in CSS syntax. The template
is the body of the generated class, so nested selectors and `@media` rules go inside it:

```tsx
<a
  href="/shows"
  mix={css`
    text-underline-offset: 3px;

    &:hover {
      text-decoration-thickness: 2px;
    }
  `}
>
  Upcoming shows
</a>
```

Interpolated strings and numbers are inserted as written, so include units and interpolate only
values you trust. Write declarations before nested rules, because browsers released before late
2024 apply a declaration that follows a nested rule as if it came first. Standalone rules such as
`@keyframes` and `@font-face` belong in a style object or a stylesheet.

The `style` prop is better for values such as progress, coordinates, opacity, or transforms that
can change on every update. Putting those values in `css(...)` would create another generated rule
for each value.

Prefer state selectors such as `"&:hover .title"` or `'&[aria-expanded="true"]'` over tracking hover
or focus in JavaScript. The browser applies them without a render, and they work before the page
hydrates. When two `css(...)` styles on one element set the same property, their order in `mix`
doesn't decide which one wins, so
[put variants behind a selector in a single style](../src/component/README.md#combining-styles).

All `css(...)` rules share one
[cascade layer](https://developer.mozilla.org/en-US/docs/Web/CSS/@layer), `rmx`, so the normal
cascade decides between them. The more specific selector wins, and between equally specific
selectors the rule the page inserted later wins. A parent's style is usually inserted before its
children's, so a child's own style wins over an equally specific parent rule. A nested selector in a
parent's style, such as `"&:hover .title"`, is more specific than the child's own class, so it does
override a property the child's style sets. To keep a child's look in one place, put that state
selector in the child's style instead. In the card below, the card's style changes the title color because the
title's style doesn't set `color`, while the button sets its own background and reacts to the
hovered card with `":where(article:hover) &"`.

During server rendering, Remix collects generated rules, deduplicates them, and inserts their
`<style data-rmx-style>` tags into the document head. A server-rendered page does not wait for browser
JavaScript to receive its component styles.

```tsx
import { css } from "remix/component";
import type { Handle } from "remix/component";

export function StylingCardDemo() {
  return () => (
    <ProductCard
      title="Noise-canceling headphones"
      price={199}
      description="Hover the card to let nested CSS selectors update the title and button."
    />
  );
}

type Product = { description: string; price: number; title: string };

function ProductCard(handle: Handle<Product>) {
  return () => (
    <article
      mix={css({
        display: "grid",
        gridTemplateColumns: "minmax(0, 10rem) minmax(0, 1fr)",
        maxWidth: "34rem",
        overflow: "hidden",
        border: "1px solid light-dark(#d6d6d6, #3f3f46)",
        borderRadius: "18px",
        background: "light-dark(white, #2a2a30)",
        color: "light-dark(#151515, #f4f4f5)",
        boxShadow: "0 12px 32px light-dark(rgb(15 17 21 / 0.08), rgb(0 0 0 / 0.4))",
        transition: "transform 180ms ease, box-shadow 180ms ease",
        // Hovering the card restyles the title inside its child component.
        "&:hover": {
          boxShadow: "0 18px 44px light-dark(rgb(15 17 21 / 0.14), rgb(0 0 0 / 0.6))",
          transform: "translateY(-3px)",
          "& .title": {
            color: "light-dark(#d83a5a, #ff6b88)",
          },
        },
        "@media (max-width: 560px)": {
          gridTemplateColumns: "1fr",
        },
      })}
    >
      <ProductImage />
      <ProductDetails {...handle.props} />
    </article>
  );
}

function ProductImage() {
  return () => (
    <div
      aria-hidden="true"
      mix={css({
        display: "grid",
        placeItems: "center",
        minHeight: "12rem",
        background:
          "linear-gradient(135deg, light-dark(#ffe5eb, #4a2733), light-dark(#f8fafc, #2a2a30))",
        color: "light-dark(#d83a5a, #ff6b88)",
      })}
    >
      <HeadphonesIcon />
    </div>
  );
}

function ProductDetails(handle: Handle<Product>) {
  return () => (
    <div
      mix={css({
        display: "flex",
        flexDirection: "column",
        gap: "0.75rem",
        padding: "1rem",
      })}
    >
      <h4
        class="title"
        mix={css({
          margin: 0,
          fontSize: "1.15rem",
          fontWeight: "800",
          letterSpacing: "-0.03em",
          transition: "color 180ms ease",
        })}
      >
        {handle.props.title}
      </h4>
      <p
        mix={css({
          margin: 0,
          color: "light-dark(#4f4f4f, #a1a1aa)",
          lineHeight: "1.6",
        })}
      >
        {handle.props.description}
      </p>
      <div
        mix={css({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "1rem",
          marginTop: "auto",
        })}
      >
        <span
          mix={css({
            fontSize: "1.5rem",
            fontWeight: "900",
            letterSpacing: "-0.06em",
          })}
        >
          ${handle.props.price}
        </span>
        <AddToCartButton />
      </div>
    </div>
  );
}

function AddToCartButton() {
  return () => (
    <button
      type="button"
      mix={css({
        border: "1px solid #d83a5a",
        borderRadius: "999px",
        background: "#d83a5a",
        color: "white",
        cursor: "pointer",
        font: "inherit",
        fontWeight: "700",
        padding: "0.7rem 1rem",
        transition: "background-color 180ms ease, transform 120ms ease",
        // Keep the button's hover background with the rest of its own styles instead of splitting
        // it into a descendant selector on the card.
        ":where(article:hover) &": {
          backgroundColor: "#b8324d",
        },
        "&:active": {
          transform: "scale(0.98)",
        },
      })}
    >
      Add to cart
    </button>
  );
}

function HeadphonesIcon() {
  return () => (
    <svg viewBox="0 0 120 80" fill="none" width="112">
      <path
        d="M30 43c0-18 12-31 30-31s30 13 30 31"
        stroke="currentColor"
        stroke-linecap="round"
        stroke-width="8"
      />
      <rect width="24" height="34" x="18" y="38" fill="currentColor" rx="12" />
      <rect width="24" height="34" x="78" y="38" fill="currentColor" rx="12" />
    </svg>
  );
}
```

## Cascade layers and app-owned design tokens {#theme-tokens-and-cascade-layers}

A [cascade layer](https://developer.mozilla.org/en-US/docs/Web/CSS/@layer) is a named group of CSS
rules declared with `@layer`. The order of layers decides which rules win, before selector
specificity is compared. Generated `css(...)` rules all live in one shared `rmx` layer. If your app uses its own layers, declare the complete order once:

```css filename=app/actions/public/app.css
@layer base, rmx, app;

@layer base {
  :root {
    --color-accent: #6d28d9;
    --space-page: clamp(1rem, 4vw, 3rem);
  }

  body {
    margin: 0;
    font-family: system-ui, sans-serif;
  }
}

@layer app {
  .album-grid {
    display: grid;
    gap: var(--space-page);
  }
}
```

Layers before `rmx` provide defaults that generated styles can override. Layers after `rmx` can
override generated styles deliberately. Unlayered CSS outranks every layer, including `rmx`, so an
unlayered rule overrides generated styles no matter how the layers are ordered. For `!important`
declarations the order is reversed, so a layered `!important` declaration beats an unlayered one.

Keep brand colors, spacing, typography, radii, and other design tokens in app-owned CSS custom
properties or TypeScript values.

## Optional headless UI primitives {#headless-ui-primitives}

`@remix-run/ui` is a separate package of headless, accessible interaction primitives. Install it when
an app needs reusable behavior for controls such as accordions, comboboxes, listboxes, menus,
popovers, selects, tabs, or toggles:

> [!WARNING]
> [`@remix-run/ui`](/api/ui/) is experimental, versioned independently from `remix`, and subject to breaking changes. It is not included in the `remix` package.

```sh
npm i @remix-run/ui
```

Import each primitive from its package subpath. For example:

```tsx
import { css } from "remix/component";
import * as accordion from "@remix-run/ui/accordion";
```

The primitives supply structural attributes, keyboard interaction, focus management, and state
coordination. Your app supplies the markup and all visual styling. Controls that handle browser
events must also be inside a [`clientEntry(...)` boundary](/interactivity/#cliententry), either
directly or through an interactive ancestor.

Use a native element when it covers the behavior you need. A custom select built from primitives
needs a provider, trigger, popover, list, options, and a hidden input if it participates in a form.

```tsx
import { css } from "remix/component";
import * as accordion from "@remix-run/ui/accordion";

/**
 * @name Accordion Primitives
 * @description Headless accordion behavior with minimal local styles.
 * @layout center
 */
export function AccordionPrimitives() {
  return () => (
    <accordion.Context defaultValue="shipping">
      <div
        mix={[
          accordion.root(),
          css({
            width: "24rem",
            maxWidth: "100%",
            border: "1px solid light-dark(#d6d6d6, #3f3f46)",
            borderRadius: "8px",
            background: "light-dark(white, #2a2a30)",
            color: "light-dark(#151515, #f4f4f5)",
          }),
        ]}
      >
        {items.map((item) => (
          <accordion.ItemContext key={item.value} value={item.value} disabled={item.disabled}>
            <div
              mix={[
                accordion.item(),
                css({
                  "& + &": {
                    borderTop: "1px solid light-dark(#e8e8e8, #3f3f46)",
                  },
                  "&[data-disabled]": {
                    opacity: 0.45,
                  },
                }),
              ]}
            >
              <h3 mix={css({ margin: 0, fontSize: "inherit" })}>
                <button
                  type="button"
                  mix={[
                    accordion.trigger(),
                    css({
                      display: "flex",
                      justifyContent: "space-between",
                      width: "100%",
                      padding: "0.75rem 1rem",
                      border: 0,
                      background: "none",
                      color: "inherit",
                      font: "inherit",
                      fontWeight: 600,
                      "&::after": {
                        content: '"+"',
                      },
                      '&[data-state="open"]::after': {
                        content: '"−"',
                      },
                    }),
                  ]}
                >
                  {item.label}
                </button>
              </h3>
              <div
                mix={[
                  accordion.content(),
                  css({
                    padding: "0 1rem 0.75rem",
                    color: "light-dark(#4f4f4f, #a1a1aa)",
                    '&[data-state="closed"]': {
                      display: "none",
                    },
                  }),
                ]}
              >
                {item.details}
              </div>
            </div>
          </accordion.ItemContext>
        ))}
      </div>
    </accordion.Context>
  );
}

const items = [
  {
    value: "shipping",
    label: "Shipping",
    details: "Default carrier, cutoff time, and delivery windows.",
  },
  {
    value: "billing",
    label: "Billing",
    details: "Invoice cadence, billing contact, and tax settings.",
  },
  {
    value: "archived",
    label: "Archived",
    details: "Unavailable settings.",
    disabled: true,
  },
];
```

## Raw HTML with unsafeHTML {#raw-html-with-unsafehtml}

When a component needs to insert pre-rendered HTML, pass `unsafeHTML(...)` to the element's `innerHTML` prop:

```tsx filename=app/ui/album-notes.tsx
import { unsafeHTML } from "remix/component";
import type { Handle } from "remix/component";

export function AlbumNotes(handle: Handle<{ notesHtml: string }>) {
  return () => <section innerHTML={unsafeHTML(handle.props.notesHtml)} />;
}
```

Raw strings are rejected on `innerHTML` and iframe `srcDoc` props so untrusted prop spreads cannot inject markup. When `innerHTML` is present, the element ignores its `children`.

> [!WARNING]
> `unsafeHTML(...)` marks the string as authorized without sanitizing it. Always sanitize user-supplied HTML before passing it to `unsafeHTML(...)`.

## Rendering a component to a string

Normal page responses should use `context.render(...)`, which streams the response, resolves client entries, and lets [frames with fallbacks](/streaming-ui-with-frames/#streaming-and-deferred-rendering) arrive after the initial HTML.

When code needs the complete HTML string before it can continue, such as an email preview or a small embedded fragment, use `renderToString()` from [`remix/component/server`](../src/component/server/README.md):

```tsx
import { renderToString } from "remix/component/server";

// After loading the album:
let html = await renderToString(<AlbumSummary album={album} />);
```

## Rendering HTML without the component runtime {#rendering-html-without-the-component-runtime}

Not every HTML response needs a component tree.
[`remix/html-template`](../src/html-template/README.md) produces escaped `SafeHtml`
values for feeds, email bodies, small fragments, and other string-oriented output:

```ts filename=app/actions/albums/feed.ts
import { html } from "remix/html-template";
import { createHtmlResponse } from "remix/response/html";

import { routes } from "../../routes.ts";

export function renderAlbumFeed(albums: Array<{ id: string; title: string }>) {
  let items = albums.map((album) => {
    let href = routes.albums.show.href({ albumId: album.id });
    return html`<li><a href="${href}">${album.title}</a></li>`;
  });

  return createHtmlResponse(html`
    <html lang="en">
      <head>
        <title>Album feed</title>
      </head>
      <body>
        <ul>
          ${items}
        </ul>
      </body>
    </html>
  `);
}
```

Interpolated strings are escaped, and nested `SafeHtml` fragments compose without being escaped a
second time.

> [!WARNING]
> `html.raw` is only for markup the application already trusts. Never pass user input to it.
