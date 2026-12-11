# Remix Wire Protocol Specification — Version 1.0

> **Status**: Working draft for v1. See the [production plan](./production-plan.md) for differences from Remix 3.
>
> **Scope**: Normative Browser ↔ Server HTTP/HTML wire protocol for Remix applications, Server ↔ Server frame subrequest rules, Remix 3.x backwards-compatibility rules, companion Asset Manifest (`manifest.json`), and Conformance Test Matrix.  
> **Conventions**: The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHOULD**, **SHOULD NOT**, and **MAY** are to be interpreted as described in RFC 2119.

---

## 1. Overview & Design Principles

The Remix Wire Protocol defines an **HTML-over-the-wire** contract between a browser runtime (`remix/client` is an example import-map name) and any HTTP server (JavaScript/TypeScript, Rust, Ruby, PHP, Go, Python, etc.).

1. **Two core primitives**: **Streaming Frames** (server-owned HTML regions backed by URLs) and **Client Mixins** (`data-rmx-mixin`, browser behaviors attached to live Light-DOM elements—including compiled client components mounted via `mount()`).
2. **Zero server-side JS requirement**: Every wire construct is standard HTTP, HTML, and plain JSON. No virtual DOM AST serialization, no proprietary binary framing, and no embedded JS runtime on non-JS backends.
3. **Stateless HTTP**: Standard HTTP methods, redirects, status codes, `Cache-Control`, `ETag`, and `Vary` are authoritative. The client maintains no proprietary HTML response cache.
4. **Progressive enhancement**: Links, forms, redirects, native controls, fallbacks, and accessible server HTML work before JavaScript executes.
5. **Deploy-skew safe**: Incompatible protocol versions (`Remix-Version`) or conflicting ES module import maps automatically trigger a clean full-document reload.

---

### What a backend needs to implement

Start with a working HTML document. A link or form points to a URL that works on its own. For a named frame, the same handler can return just the region when it receives `Remix-Frame: true` and the matching `Remix-Target`. Send the same `Vary` fields on both representations. A buffered response with no nested frames or mixins needs no envelope, flush marker, manifest, or build step.

Add §5 when a page contains frames and §6 when it needs browser behavior. A server only emits the descriptors it uses. It can render a region by calling a function or reading a database directly. §3.2 applies only if it makes HTTP subrequests. The JavaScript lifecycle in §6.3 and DOM ownership in §7.3 belong to the browser. The managed resources in §8 and build artifact in Appendix A are optional. Plain module URLs and ordinary stylesheets work on their own.

## 2. Terminology

| Term         | Definition                                                                                                                                                             |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Document** | A full HTML payload (`<!DOCTYPE html>` / `<html>`) with `<head>` and `<body>`.                                                                                         |
| **Fragment** | A partial HTML payload targeting a `<Frame>` region. May begin with a leading `<head>...</head>` carrying generated resources (`importmap`, `modulepreload`, `style`). |
| **Frame**    | An independently addressable HTML region backed by a URL (`src`), bounded by `<!-- rmx:f:<id> -->` and `<!-- /rmx:f -->`. The root document is the **top frame**.      |
| **Shell**    | The initial committable HTML batch preceding `<!-- rmx:flush ... -->`, containing complete renderable markup and fallbacks for any `pending` or `lazy` frames.         |
| **Mixin**    | A client-side ES module behavior bound to a live DOM element via `data-rmx-mixin` and configured with plain JSON `props` in `data-rmx-data`.                           |

---

## 3. HTTP Transport & Versioning

### 3.1 Browser → Server Request Headers

Every browser-initiated frame reload, soft navigation, intercepted form submission, and prefetch **MUST** send:

| Header           | Value         | When sent                                                                         |
| ---------------- | ------------- | --------------------------------------------------------------------------------- |
| `Accept`         | `text/html`   | Always                                                                            |
| `Remix-Version`  | `1`           | Always                                                                            |
| `Remix-Frame`    | `true`        | Always on Remix-initiated fetches (absent on browser full-document loads)         |
| `Remix-Target`   | `<frameName>` | Present when targeting a named frame; omitted for top-frame requests              |
| `Remix-Prefetch` | `true`        | Present only on speculative prefetch requests (sent with Fetch `priority: "low"`) |

**Request rules**:

- HTTP requests **MUST** strip URL hash fragments (`url.hash = ''`), while top-frame browser URL/history **MUST** preserve the destination hash fragment on non-redirected navigations (note: `fetch()` strips URL fragments from `response.url` per the Fetch Standard).
- The default browser resolver **MUST** use `mode: 'same-origin'` (rejecting cross-origin redirects).
- Navigation-initiated requests **SHOULD** set `referrer` to the URL of the page being left (preserving accurate referrers when using the Navigation API, which commits the destination URL before fetching), except when the initiating link or form specifies `rel~="noreferrer"` or `referrerpolicy="no-referrer"`.
- Form submissions **MUST** follow standard HTML encoding rules:
  - `GET`: replace the action URL query with the encoded form entries, preserving order and repeated names.
  - `POST` (use the effective submitter overrides and include its name and value):
    - `multipart/form-data`: send `FormData` body directly (browser sets boundary).
    - `text/plain`: normalize line breaks (`\r\n|\r|\n` → `\r\n`), serialize `name=value\r\n`, set `Content-Type: text/plain`.
    - Default (`application/x-www-form-urlencoded`): encode as `URLSearchParams`, set `Content-Type: application/x-www-form-urlencoded`.

### 3.2 Server → Server Internal Frame Subrequest Headers

These rules describe application headers before the HTTP stack adds transport fields such as `Host`. Derive the outer URL from trusted request context. Never trust a browser-supplied top-frame URL for authorization or routing. Follow only destinations allowed by §9, including each redirect hop. Only inline HTML from origins trusted to supply active content to this document.

When a server resolves an eager `<Frame>` by issuing an internal HTTP subrequest:

- Internal frame subrequests **MUST** use `GET` and **MUST NOT** forward the outer request body.

1. **Same-origin subrequests**:
   - **MUST** strip all `sec-fetch-*` headers, any header names listed in the outer `Connection` header (RFC 9110 §7.6.1), proxy headers (`Proxy-Authenticate`, `Proxy-Authorization`, `Proxy-Connection`), and the following 19 hop-by-hop, conditional, and body headers:  
     `Connection`, `Content-Encoding`, `Content-Language`, `Content-Length`, `Content-Location`, `Content-Type`, `Expect`, `Host`, `If-Match`, `If-Modified-Since`, `If-None-Match`, `If-Range`, `If-Unmodified-Since`, `Keep-Alive`, `Range`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade`.
   - **MUST** set:
     - `Accept: text/html`
     - `Accept-Encoding: identity`
     - `Remix-Version: 1`
     - `Remix-Frame: true`
     - `Remix-Top-Frame-Src: <outerDocumentUrl>`
     - `Remix-Target: <frameName>` (if named; otherwise **MUST** delete `Remix-Target`)
   - **MAY** forward cookies, authorization headers, and application headers.
   - **SHOULD** propagate the enclosing render’s CSP nonce to trusted same-origin subrenders and forward the outer request’s abort/disconnect signal.
2. **Cross-origin subrequests (including cross-origin redirects)**:
   - **MUST** discard all other headers and send **ONLY**: `Accept`, `Accept-Encoding`, `Remix-Version`, `Remix-Frame`, and (if named) `Remix-Target`.
   - **MUST NOT** forward `Cookie`, `Authorization`, or `Remix-Top-Frame-Src` (which may contain private paths or query parameters).
3. **Redirects**:
   - For allowed destinations, servers **MUST** follow redirect statuses `301`, `302`, `303`, `307`, `308` up to a bounded cap (**RECOMMENDED**: 20), comparing origins strictly by `(scheme, host, port)` and re-applying cross-origin header stripping whenever a redirect leaves the outer request’s origin. Once a redirect chain leaves the outer origin, stripped credentials (`Cookie`, `Authorization`, `Remix-Top-Frame-Src`) **MUST NOT** be re-attached even if a later redirect returns to the outer origin.

### 3.3 Server → Client Response Headers

| Header                    | Value                       | Semantics                                                                                                                                                                          |
| ------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Content-Type`            | `text/html; charset=utf-8`  | **REQUIRED.** Media type **MUST** be `text/html`.                                                                                                                                  |
| `Remix-Version`           | `1`                         | Recommended on frame responses. If present and not equal to `1`, the client **MUST** abort soft commit and perform a full browser document navigation to the final `response.url`. |
| `Remix-Target`            | `_top` \| `<frameName>`     | Overrides the target frame where the response commits. When `_top`, the client commits to the top document and updates browser URL/history to the final `response.url`.            |
| `Remix-Document`          | `true`                      | Instructs the client to skip DOM diffing and perform a full browser document load at the final `response.url`.                                                                     |
| `Vary`                    | `Remix-Frame, Remix-Target` | Servers **MUST** include `Remix-Target` when response HTML varies by target, and `Remix-Frame` when full-document vs fragment HTML differs.                                        |
| `Cache-Control` / `ETag`  | Standard HTTP directives    | Authoritative browser HTTP cache policy.                                                                                                                                           |
| `Content-Security-Policy` | Standard CSP header         | Consulted for CSP nonce continuity (§8.4). `Content-Security-Policy-Report-Only` is consulted **only** when `Content-Security-Policy` is absent.                                   |

### 3.4 Status Codes, Redirects & Single-Frame Scope

Apply these rules to the final response after Fetch handles redirects and HTTP cache revalidation. Compare the parsed media type case-insensitively, ignoring parameters. A missing type or a substring match is insufficient. Send an empty `200 text/html` to clear a frame. A bodyless `204` or `205` leaves the DOM unchanged and ends the request without a commit. A raw `304` has no representation to commit. Reject it unless the HTTP cache supplied the revalidated response.

Check supersession before any commit, history change or hard navigation. If a response names a target that no longer exists, discard the response. Never silently apply it to the top frame. A hard navigation uses a fresh document GET. Never replay a mutation on version skew, map conflict or network failure. For mutations that need a new document, use a `303` to a GET destination. Prefetch never navigates or commits.

- **`2xx`** (except `204` and `205`) with `text/html`: commits into target frame (empty body clears frame content).
- **`3xx` / `4xx`** (except raw `304`) with `text/html`: commits into target frame (e.g., `422` validation errors, `404` pages).
- **Non-HTML responses** (except `204` and `205`) or **any `5xx`**: **MUST** reject frame resolution, leave live DOM untouched, and dispatch an error event.
- **HTTP Redirects**: Followed via standard `fetch`; when `response.redirected` is true, `response.url` becomes the frame’s new `src` (and updates browser history if committing to the top frame).
  - _Named-frame breakout pattern_: A named-frame POST (`Remix-Target: activity`) can return `303 See Other` with `Location: /login`; the `/login` response returns `200 OK` with `Remix-Target: _top` (and optionally `Remix-Document: true`), working cleanly for both Remix clients and non-JS browsers.
- **Single-frame scope**: Each HTTP response updates one frame (plus its own nested streamed `<template data-rmx-frame>` chunks). Out-of-band updates to unrelated sibling frames are excluded from v1.

---

## 4. HTML Payload Layout & Stream Framing

### 4.1 Document vs. Fragment Layout

- **Document responses (`flushKind === "document"`)**:
  - **SHOULD** begin with `<!DOCTYPE html>`.
  - Generated head resources (`meta[name="rmx-nonce"]`, `script[data-rmx-import-map]`, `link[data-rmx-module-preload]`, `style[data-rmx-style]`) **MUST** appear inside `<head>`.
  - `<script type="application/json" data-rmx-data>` **SHOULD** appear before `</body>` (or `</html>`).
- **Fragment responses (`flushKind === "fragment"`)**:
  - When a fragment includes generated head resources (`importmap`, `modulepreload`, `style`), the server **MAY** wrap them in a leading `<head>...</head>` prefix before the fragment body.
  - **Blocking sub-frame head hoisting**: When a server inlines a blocking sub-frame whose HTML begins with `<head>...</head>`, it **SHOULD** hoist any `<script data-rmx-import-map>` and `<link data-rmx-module-preload>` tags into the enclosing render’s `<head>` (re-stamping the enclosing render’s CSP nonce) and leave any remaining head nodes (such as `<style data-rmx-style>`) in place.

### 4.2 Stream Flush Markers

Streaming responses **SHOULD** append one flush marker immediately after the complete shell:

```html
<!-- rmx:flush document -->
<!-- rmx:flush fragment -->
```

- Decode UTF-8 incrementally. Network reads can split a code point, marker, tag or sentinel, or combine the shell and several templates. Keep incomplete input until the next read. Process every complete unit in order.
- Reserve the flush pattern for the shell boundary. Producers escape literal matches in text, attributes, JSON, CSS and other raw text using the encoding for that context. After the boundary only whitespace and complete frame templates are allowed. A buffered response has no pending tail. Proxies must preserve protocol comments.
- Client matching pattern: `/<!--\s*rmx:flush\s+(document|fragment)\s*-->/`.
- During streaming, the client **MUST** split the shell at the first complete flush boundary marker and commit the shell while keeping the HTTP stream open for subsequent `<template>` chunks.
- Clients **MUST NOT** splice out flush markers with an empty string `""` across raw interior HTML (which can coalesce split tag fragments such as `</st<!-- rmx:flush document -->yle>` into `</style>`); any remaining flush comment nodes **MUST** be removed as DOM comment nodes after HTML parsing.
- When no flush marker is present (e.g., buffered responses), the client **MUST** infer `document` vs `fragment` via `/^\s*(?:<!doctype\b|<html\b)/i`.

### 4.3 HTML Comment Delimiters

Readers **MUST** trim surrounding whitespace on comment payloads except where noted:

| Marker                             | Format                                     | Notes                                                                                      |
| ---------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Frame start                        | `<!-- rmx:f:<id> -->`                      | Opens a frame region; layout-transparent; nestable as a stack                              |
| Frame end                          | `<!-- /rmx:f -->`                          | Closes the matching frame region                                                           |
| Template end                       | `<!--rmx:template-end-->`                  | Exact comment (`node.data === 'rmx:template-end'`) placed immediately before `</template>` |
| Portal markers _(client-internal)_ | `<!--rmx:portal-->` / `<!--/rmx:portal-->` | Live client portal ranges; excluded during `diff-dom` and mixin/frame walks                |

---

## 5. Streaming Frames & Out-of-Order Resolution

### 5.1 Frame Modes

| Mode                      | Server Shell Output                                                                                    | `data-rmx-data.f[id]`                               | Client Behavior                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Blocking (`resolved`)** | Awaits content; writes inline between `<!-- rmx:f:<id> -->` and `<!-- /rmx:f -->`.                     | `{ status: "resolved", src, name? }`                | Adopts inline DOM; activates nested frames & mixins immediately.                                                                                    |
| **Streaming (`pending`)** | Writes fallback between markers; flushes shell; streams `<template data-rmx-frame="<id>">` when ready. | `{ status: "pending", src, name?, fallback: true }` | Displays fallback; swaps template content in as soon as it arrives.                                                                                 |
| **Lazy (`lazy`)**         | Writes fallback between markers; does **not** resolve on server.                                       | `{ status: "lazy", src, name?, fallback: true }`    | Observes fallback element(s) via `IntersectionObserver`; fetches `src` when approaching viewport (or immediately if fallback contains no elements). |

### 5.2 Out-of-Order Streamed Templates

Frame IDs are opaque, nonempty strings of ASCII letters and digits, unique across the shell and all chunks of one response. Allocate a fresh scope per response, even when concurrent responses both use `f1`. A template settles only a still-pending frame introduced by that response. Ignore unknown, duplicate, removed or superseded targets before installing resources or activating mixins. Emit parents before chunks for their nested frames. A later reload retires the old target and its descendants. Named targets are unique within the live document and `_top` is reserved.

As each `pending` frame resolves (in any order), the server appends a `<template>` element to the HTTP response stream:

<!-- prettier-ignore -->
```html
<template data-rmx-frame="f1">
  <ul>
    <li data-rmx-key="evt-1">Alice commented</li>
  </ul>
  <script type="application/json" data-rmx-data>
    { "m": {} }
  </script>
  <!--rmx:template-end--></template>
```

- **Framing & nested `<template>` safety**:
  - Clients **MUST** delimit streamed chunks on the exact sentinel `<!--rmx:template-end--></template>` (not the first `</template>`), so valid nested `<template>...</template>` elements inside a streamed frame are preserved intact.
  - Servers **MUST NOT** mangle nested `</template>` tags; servers **MUST** neutralize any literal `<!--rmx:template-end-->` occurring inside untrusted frame content without naive empty-string deletion (e.g., rewrite to `<!--rmx:template-end\-->` so nested occurrences cannot re-form the sentinel).
  - During initial document streaming, clients **MUST** observe `template.content` (`DocumentFragment`) mutations (as well as document mutations) so out-of-order templates deliver immediately while the HTTP stream remains open.
- **Nested streams**: A streamed template **MAY** contain nested `resolved`, `pending`, or `lazy` frames, `data-rmx-mixin` bindings, `<script data-rmx-data>`, `<script data-rmx-import-map>`, `<link data-rmx-module-preload>`, and `<style data-rmx-style>`. Subsequent chunks from nested pending frames **MAY** be appended directly to the outer response stream.

### 5.3 Late Streaming Frame Errors

1. **Explicit error template**: If a `pending` frame fails on the server after the shell has flushed, the server **SHOULD** stream:

   <!-- prettier-ignore -->
   ```html
   <template data-rmx-frame="f1" data-rmx-error>
     <p role="alert">Could not load activity.</p>
     <!--rmx:template-end--></template>
   ```

   - If the template contains non-whitespace HTML, the client **MUST** swap it into the `f1` region; if empty, the client leaves the fallback in place.
   - In both cases, the client **MUST** mark `f1` settled and dispatch an error event.

2. **Unresolved stream EOF**: If the HTTP stream (or initial document load) closes while any `pending` frame introduced by that response has not received a matching `<template data-rmx-frame="<id>">`, the client **MUST** stop waiting on that frame and dispatch an error event.

---

## 6. Metadata Envelope (`data-rmx-data`) & Client Mixins (`data-rmx-mixin`)

### 6.1 Metadata Envelope

```html
<script type="application/json" data-rmx-data>
  {
    "f": {
      "f1": { "status": "pending", "src": "/activity", "name": "activity", "fallback": true }
    },
    "m": {
      "m1": {
        "module": "/assets/tabs-a1b2.js",
        "export": "root",
        "props": { "defaultTab": "billing" }
      },
      "m2": { "module": "/assets/tabs-a1b2.js", "export": "tab", "props": { "name": "billing" } }
    }
  }
</script>
```

Combine the maps in all envelopes of a chunk before activation. Use unique keys within each map. Treat keys as data and look up only own entries. Props are JSON objects. Nested values can be any JSON value. Resolve frame and module URLs against the document base, using the destination document for a top navigation. Prefer root-relative URLs. Only trusted application code chooses modules and exports.

**Rules**:

1. **Multiple tags**: A document or fragment **MAY** include multiple `<script type="application/json" data-rmx-data>` tags (e.g., one per shell and one per streamed `<template>`). The client **MUST** remove each consumed `<script data-rmx-data>` element from the DOM.
2. **Per-chunk `m` scoping**: Binding IDs (`m1`, `m2`, …) are scoped to the response/template chunk that emitted them. Clients **MUST** resolve `[data-rmx-mixin]` IDs against that chunk’s own parsed `m` map so an `m1` inside a streamed `<template>` **NEVER** overwrites an outer chunk’s `m1`.
3. **XSS escaping**: Servers **MUST** escape `<` inside the JSON payload as `\u003c` so user data containing `</script>`, `<script>`, or `<!--` cannot break out of the `<script>` element.
4. **Plain JSON only**: `props` **MUST** be standard JSON (omitted `props` defaults to `{}`). No custom VNode/AST revival tags exist in v1.

### 6.2 Schema

```ts
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

interface RemixDataEnvelope {
  f?: Record<string, FrameDescriptor>
  m?: Record<string, MixinDescriptor>
}

interface FrameDescriptor {
  status: 'resolved' | 'pending' | 'lazy'
  src: string
  name?: string
  fallback?: boolean
}

interface MixinDescriptor {
  /** Browser-resolvable ES module URL or bare specifier mapped in an import map. */
  module: string
  /** Name of a mixin export created by `createMixin()` or `mount()`. */
  export: string
  /** Optional plain JSON props object (defaults to `{}`). */
  props?: Record<string, JsonValue>
}
```

### 6.3 Mixin Markup, Activation & Reload Reconciliation

- **Attribute**: `data-rmx-mixin="<id>"` or whitespace-separated `data-rmx-mixin="<id1> <id2>"` on any HTML element.
- **Activation**:
  - Activated **eagerly** on initial boot, streamed `<template>` commit, and frame reload commit (use `<Frame loading="lazy">` for viewport deferral).
  - Modules **SHOULD** be fetched in parallel, while `setup(handle)` **MUST** execute in **ancestor-first, left-to-right** DOM order.
  - If a module fails to load or setup throws, report the failure and keep the server fallback usable. Release waiting work and continue independent branches. Recheck ownership after each await so a removed host cannot be activated.
  - **Cross-chunk ancestor gating**: If an ancestor element has a mixin module still downloading/activating when a descendant arrives (e.g., via a streamed `<template>`), the descendant **MUST** await the ancestor’s activation before running `setup(handle)` so DOM-tree `handle.context.get(provider)` is always populated.
- **Reconciliation across `<Frame>` reloads**:
  - `diff-dom` **MUST** ignore the ephemeral `data-rmx-mixin` attribute string during normal attribute diffing.
  - On a matched live element, mixins reconcile against the incoming `data-rmx-mixin` descriptors by **`(module, export)` identity + occurrence order** on that element:
    - **Matched**: keep the live instance mounted, remove omitted keys, copy the new own properties into the same `handle.props` object, and re-run its update callback.
    - **Added**: load module (if not cached) and run `setup(handle)`.
    - **Removed**: abort `handle.signal`, clean up/restore mixin-owned `attrs(...)`, and detach.
- **Owned attribute merging**:
  - Attributes applied via `attrs(...)` are tracked per host element, merged left-to-right (last-mixin-wins for scalars; additive merging for `class`, `style`, and ARIA token-list attributes such as `aria-describedby`, `aria-labelledby`, `aria-controls`, `aria-owns`), preserved/re-applied across `diff-dom` frame reloads, and restored to server base attributes on detach.
- **Event listener re-entry (`on()`)**:
  - Event handlers attached via `on(type, handler)` receive a per-invocation `AbortSignal` as their second argument. Re-entering the same handler while a previous invocation is still pending **MUST** abort the prior invocation’s `AbortSignal`, and detaching the mixin **MUST** remove the listener and abort any in-flight invocation.
- **Client components (`mount(Component)`)**:
  - Exposed as a standard mixin over `data-rmx-mixin`—requires zero extra wire syntax. Reconciles against existing DOM inside `handle.node` (adopting matching SSR DOM in place when present, or cleanly replacing a server fallback when absent), preserves its subtree across frame reloads via `data-rmx-preserve-dom`, inherits outer `handle.context` and `handle.frame`, updates `handle.props` in place, and disposes on `handle.signal`.

---

## 7. Declarative Navigation, Prefetching & DOM Diffing

### 7.1 Navigation & Prefetch Attributes (`<a>` and `<form>`)

Keep native navigation when interception is unavailable. Remix checks for both `window.navigation` and `NavigateEvent.prototype.sourceElement` as described in the [browser support decision](../decisions/010-browser-support.md). A fallback URL must serve a usable document without frame headers.

| Attribute               | Values                                              | Behavior                                                                                                            |
| ----------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `data-rmx-target`       | `<frameName>`                                       | Targets a named `<Frame>` instead of the top frame                                                                  |
| `data-rmx-src`          | `<url>`                                             | Overrides fetched frame URL independently of `href`/`action`                                                        |
| `data-rmx-document`     | boolean (`""`)                                      | Opts out of interception; forces full browser navigation                                                            |
| `data-rmx-history`      | `push` \| `replace`                                 | History entry mode for top-frame navigations                                                                        |
| `data-rmx-reset-scroll` | `after-transition` \| `manual` \| `true` \| `false` | Scroll reset behavior after commit                                                                                  |
| `data-rmx-reset-focus`  | `after-transition` \| `manual` \| `true` \| `false` | Focus reset behavior after commit                                                                                   |
| `data-rmx-prefetch`     | `intent` \| `viewport`                              | Automatic speculative prefetching on `<a>` (`intent`: hover/focus after ~100ms; `viewport`: `IntersectionObserver`) |

**Interception boundaries**: Clients **MUST NOT** intercept:

- Cross-origin `<a href>`, `<form action>`, `<button formaction>`, or `data-rmx-src` URLs (including non-HTTP schemes such as `mailto:`, `tel:`, `javascript:`, `blob:`, `data:`)
- Links or forms with a non-`_self` `target`/`formtarget` (such as `_blank`, `_parent`, `_top`)
- `<a download>` or `<form method="dialog">`
- Non-primary clicks (`button !== 0`), modifier clicks (`metaKey`, `ctrlKey`, `shiftKey`, `altKey`), or `defaultPrevented` events
- Same-document hash-only links (`<a href="#section">`, where origin, pathname, and search match the current URL)
- Links or forms targeting an unknown `data-rmx-target` frame name (fall back to native browser navigation rather than swallowing the interaction)

**Supersession**: Starting a new navigation or reload on a frame **MUST** abort any in-flight fetch/stream for that frame so stale responses never overwrite newer commits.

### 7.2 Inert Prefetch Discovery

1. Prefetches send `Accept: text/html`, `Remix-Version: 1`, `Remix-Frame: true`, `Remix-Prefetch: true`, optional `Remix-Target`, and `priority: "low"`.
2. Non-OK or non-HTML prefetch responses are cancelled silently without affecting navigation.
3. HTML is parsed inside an inert detached `<template>` (recursing into nested `<template>` contents) to discover external resources—even when the HTML itself is `Cache-Control: no-store`:
   - `<script src>` where `type` is `""`, `"module"`, `"text/javascript"`, or `"application/javascript"`
   - `<link rel="stylesheet" href>`
   - `<link rel="modulepreload" href>` (prefetched with `as="script"`, `crossOrigin="anonymous"` unless overridden)
   - `<link rel="preload" as="..." href>` where `as` is in `["fetch", "font", "image", "script", "style"]`, `media` matches (if present), and `imagesrcset` is absent
   - Nested frame references in `script[data-rmx-data]` `f` entries (exposed to custom `processFrame` hooks)
4. Discovered assets not already active in the document are warmed via low-priority `<link rel="prefetch">` (forwarding `crossOrigin`, `integrity`, and `referrerpolicy`), then removed on `load`/`error`.

### 7.3 DOM Diffing Contract (`diff-dom`)

| Attribute                 | Behavior                                                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `data-rmx-key`            | Explicit stable sibling reconciliation key (elements without `data-rmx-key` **SHOULD** also match stably by `id` when present)                                                                   |
| `data-rmx-preserve-dom`   | Checked on **both live (`current`) and incoming (`next`)** elements. Skips child diffing (and skips attribute diffing when present on `next`). Live mixins on the element still reconcile props. |
| `data-rmx-preserve-attrs` | Whitespace-separated list of attribute names left untouched during attribute diffing                                                                                                             |

**Implicit live-state preservation**:

- Dirty `<input>` `value` (non-button/hidden/checkbox/radio types) and `checked`
- Dirty `<textarea>` `value`
- Dirty `<option>` `selected`
- Live `<details open>`, `<dialog open>`, and open popovers
- Mixin-owned `attrs(...)` and mixin animation hooks (`beforeUpdate`, `commit`, `beforeRemove` with `event.persistNode()`, `reclaimed`)

---

## 8. Assets, Styles & CSP Nonce Continuity

### 8.1 Managed Import Maps

```html
<script data-rmx-import-map type="importmap">
  { "imports": { "remix/client": "/assets/client-111.js" }, "scopes": {}, "integrity": {} }
</script>
```

- Servers **MUST** escape `<` as `\u003c` inside `<script data-rmx-import-map>` JSON payloads (same as §6.1).
- Clients **MUST** index all authored and managed `script[type="importmap"]` entries across `imports`, `scopes`, and `integrity`.
- On subsequent frame/navigation responses, clients **MUST** validate all incoming `script[data-rmx-import-map][type="importmap"]` entries before installing any of them:
  - Under a nonce-based CSP, clients **MUST** ignore incoming managed `<script data-rmx-import-map>` tags whose nonce does not match `<docNonce>` (after §8.4 translation).
  - **Non-conflicting new entries**: append a delta `<script data-rmx-import-map type="importmap">` (stamped with the document module nonce) before activating mixins.
  - **Any conflicting mapping or integrity hash**: abort soft commit and trigger a **full browser document reload** (at the destination URL for top-frame navigations, or reloading `window.location.href` for named-frame reloads).

### 8.2 Managed Module Preloads

```html
<link data-rmx-module-preload rel="modulepreload" href="/assets/tabs-a1b2.js" />
```

- Clients collect and remove incoming `link[data-rmx-module-preload][rel~="modulepreload" i][href]`, deduplicate by resolved URL, inject into `<head>` with the document module nonce (when authorized under CSP), and remove the `<link>` tag on `load`/`error`.

### 8.3 Stylesheets & Optional Content-Addressed Inline Styles

- Standard `<link rel="stylesheet">` tags in `<head>` are reconciled on top-frame navigation and warmed during prefetch.
- **Optional `<style data-rmx-style="<selector>">`**:
  - Backends emitting deduplicated inline/scoped/atomic CSS **MAY** wrap rules in `<style data-rmx-style="<selector>">@layer rmx { ... }</style>`, ASCII case-insensitively escaping `</style` as `\3C/style` and `<!--` as `\3C!--` (preserving `<` in range media queries such as `@media (width < 600px)`).
  - Each frame response **SHOULD** include all `data-rmx-style` tags its markup references (self-contained per frame).
  - Clients adopt rules into `document.adoptedStyleSheets` **only** when the `<style>` element is connected to `document` and `styleEl.sheet` is non-null (confirming CSP authorization), pin adopted selectors permanently, and remove the adopted `<style>` tag.

### 8.4 CSP Nonce Continuity

1. Initial documents rendered under a nonce-based CSP **MUST** include:
   ```html
   <meta name="rmx-nonce" content="" nonce="<docNonce>" />
   ```
   and stamp `<docNonce>` on all generated `<script>`, `<style>`, and `<link>` elements.
2. The client **MUST** capture `<docNonce>` once at boot (incoming responses **MUST NOT** overwrite or establish a new document nonce, and incoming `meta[name="rmx-nonce"]` elements **MUST** be removed).
3. On subsequent frame/navigation responses, the client inspects `Content-Security-Policy` (falling back to `Content-Security-Policy-Report-Only` **only** when the `Content-Security-Policy` header is absent). Across comma-separated policies, the client resolves the effective script directive (`script-src-elem` > `script-src` > `default-src`) and effective style directive (`style-src-elem` > `style-src` > `default-src`):
   - If the effective policy identifies **exactly one** shared `'nonce-<value>'` authorizing both script and style directives and it differs from `<docNonce>`, the client **MUST** rewrite `nonce` attributes equal to `<value>` on incoming `style[nonce]`, `script[nonce]`, and `link[nonce]` elements (recursing into `<template>` contents) to `<docNonce>`.
   - Missing, differing, single-directive-only (e.g., `script-src 'none'; style-src 'nonce-x'`), or ambiguous nonces **MUST** be left unchanged so a style nonce cannot escalate into script execution (or vice versa).

---

## 9. Security Considerations

Apply normal authentication, authorization and CSRF checks on every request. All Remix headers are caller-controlled hints. Keep GET safe for speculative requests. Do not let a shared cache reuse personalized fragments across users. Use the same cache policy and variant keys on redirects, errors and successful representations where applicable.

Only trusted templates can declare behaviors, module URLs, import maps or resource hints. Encode ordinary text and attributes for their HTML context. For rich text, use a strict allowlist that also excludes active content, base URL changes and legacy Remix markers during migration. Treat incoming scripts as inert during soft commits. Only process the explicitly managed resources in §8 and the declared mixin modules in §6. Use a document navigation for pages that need a different script or security policy.

- **Trusted frame boundary**: Same-origin frame responses are treated as trusted application HTML. When rendering untrusted user-supplied HTML (comments, Markdown, rich text) inside a frame, applications **MUST** sanitize out all `data-rmx-*` attributes and `rmx:*` / `/rmx:*` HTML comments (note that many HTML sanitizers allow `data-*` attributes by default).
- **Server-side `<Frame src>` SSRF**: Servers that resolve dynamic or user-influenced `<Frame src>` URLs via internal HTTP subrequests **MUST** restrict schemes to `http:`/`https:` and validate destinations (and redirect targets) against private, loopback, or metadata IP ranges.

---

## 10. Remix 3 compatibility

Wire v1 is independent of the Remix major version. The [production plan](./production-plan.md) targets the full protocol for Remix 3 as an opt-in. Other backends can implement v1 alone. Existing Remix 3 applications keep their current defaults throughout 3.x.

Deploy readers before writers. Enable v1 only for a document that boots a matching runtime or a request to an explicitly enabled destination. Continue serving legacy frame requests in their original format. Select the request format before sending a mutation. Never retry a POST to negotiate support. Vary cacheable responses on every request field that changes the representation, including `Remix-Version` and legacy aliases.

| Existing Remix 3 format                                                        | Wire v1 format                                    | Remix 3 compatibility                                                                                                                            |
| ------------------------------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `X-Remix-Frame`, `X-Remix-Target`, `X-Remix-Prefetch`, `X-Remix-Top-Frame-Src` | `Remix-Version: 1` and `Remix-*` headers          | Enabled servers accept both families. On a v1 request, use canonical values when both are present. Existing clients keep sending legacy headers. |
| `script#rmx-data`                                                              | `script[data-rmx-data]`                           | The upgraded reader keeps the two envelopes separate. Never run legacy value revival on v1 props.                                                |
| `<template id="<id>">`                                                         | `<template data-rmx-frame="<id>">`                | Use the matching reader for each response. A v1 chunk cannot resolve a legacy frame by ID.                                                       |
| `rmx:h`, `rmx-data.h`/`e` and `$rmx*` values                                   | `data-rmx-mixin`, `data-rmx-data.m` and `mount()` | A migration page can use both formats in separate regions. Each region has one owner.                                                            |

Remix 4 can make v1 the default and remove legacy paths once their migration gates pass. A backend serving v1 in Remix 3 keeps the same contract in Remix 4.

---

## Appendix A: Companion Asset Manifest Schema (`manifest.json`)

A backend can use module URLs directly. Build tools that want to share asset metadata with a backend **MAY** emit a `manifest.json` with this schema:

```json
{
  "version": 1,
  "importMap": {
    "imports": {
      "remix/client": "/assets/client-111.js"
    },
    "scopes": {},
    "integrity": {}
  },
  "entries": {
    "entry": {
      "href": "/assets/entry-444.js",
      "preloads": ["/assets/client-111.js"],
      "css": ["/assets/app-333.css"]
    },
    "counter#counter": {
      "href": "/assets/counter-222.js",
      "export": "counter",
      "preloads": ["/assets/counter-222.js", "/assets/client-111.js"]
    }
  }
}
```

- Servers using a manifest resolve logical entry IDs (e.g. `"counter#counter"`) into `{ module, export }` in `data-rmx-data.m`, and emit deduplicated `<script data-rmx-import-map>`, `<link data-rmx-module-preload>`, and `<link rel="stylesheet">` tags.

---

## Appendix B: End-to-End Wire Traces

### B.1 Initial Streaming Document (`GET /dashboard`)

```http
HTTP/1.1 200 OK
Content-Type: text/html; charset=utf-8
Remix-Version: 1
Content-Security-Policy: script-src 'nonce-abc123'; style-src 'nonce-abc123'
Transfer-Encoding: chunked
```

<!-- prettier-ignore -->
```html
<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Dashboard</title>
    <meta name="rmx-nonce" content="" nonce="abc123" />
    <script data-rmx-import-map type="importmap" nonce="abc123">
      { "imports": { "remix/client": "/assets/client-111.js" } }
    </script>
    <link
      data-rmx-module-preload
      rel="modulepreload"
      href="/assets/counter-222.js"
      nonce="abc123"
    />
    <link rel="stylesheet" href="/assets/app-333.css" />
    <script type="module" async src="/assets/entry-444.js" nonce="abc123"></script>
  </head>
  <body>
    <main>
      <div id="counter" data-rmx-mixin="m1">
        <button type="button" data-action="dec">−</button>
        <span data-value>5</span>
        <button type="button" data-action="inc">+</button>
      </div>
      <!-- rmx:f:f1 -->
      <p>Loading activity…</p>
      <!-- /rmx:f -->
    </main>
    <script type="application/json" data-rmx-data>
      {
        "m": {
          "m1": {
            "module": "/assets/counter-222.js",
            "export": "counter",
            "props": { "initial": 5 }
          }
        },
        "f": {
          "f1": { "status": "pending", "name": "activity", "src": "/activity", "fallback": true }
        }
      }
    </script>
  </body>
</html>
<!-- rmx:flush document -->
<template data-rmx-frame="f1">
  <ul>
    <li data-rmx-key="evt-9">Alice commented</li>
  </ul>
  <!--rmx:template-end--></template>
```

### B.2 Targeted Form POST with Session-Expired Breakout (`POST /notes`)

```http
POST /notes HTTP/1.1
Accept: text/html
Remix-Version: 1
Remix-Frame: true
Remix-Target: activity
Content-Type: application/x-www-form-urlencoded

body=Hello
```

```http
HTTP/1.1 303 See Other
Location: /login
```

```http
HTTP/1.1 200 OK
Content-Type: text/html; charset=utf-8
Remix-Version: 1
Remix-Target: _top
Remix-Document: true
```

---

## Appendix C: Conformance Test Matrix

The [Playwright suite](./conformance/wire-protocol.test.ts) exercises a full example application and browser runtime together. Its routes, diagnostics, optional features and JavaScript API checks are fixture requirements. A backend can serve v1 HTML without implementing this application. See the [fixture contract](./conformance/FIXTURES.md).

### HTTP Transport, Headers & Status Codes (§3)

1. Top-frame soft navigation sends `Accept: text/html`, `Remix-Version: 1`, `Remix-Frame: true` (omitting `Remix-Target`), strips URL hash fragments from wire requests while preserving browser URL hashes, diffs `<head>` and `<body>` (adding new and removing stale stylesheets), honors `data-rmx-document`, and performs a full browser reload on incompatible `Remix-Version`.
2. Targeted forms update named frames via `303` without disturbing top-frame state, send `Remix-Target` + `application/x-www-form-urlencoded`, honor `Remix-Target: _top` soft breakout and `Remix-Document: true` hard breakout, and respect `<form data-rmx-document>` opt-out.
3. Empty `200 text/html` clears a target frame cleanly; `422` and `404` `text/html` render into the frame; `500` and non-HTML (`application/json`) reject without corrupting live DOM; `GET`, `multipart/form-data`, and `text/plain` forms encode per §3.1.
4. `Vary: Remix-Target` isolates prefetched named-frame fragments from top-level navigation cache entries, and `Vary: Remix-Frame` isolates fragment responses from full-document loads at the same URL.
5. Server-to-server subrequests preserve cookies and `Remix-Top-Frame-Src` same-origin (stripping hop-by-hop, conditional, body, and `sec-fetch-*` headers, and deleting `Remix-Target` when unnamed), strip all non-allowlisted headers cross-origin (including unnamed), and strip secrets on same-origin → cross-origin redirects.

### HTML Payload Layout, Flush Markers & Streaming Frames (§4–§5)

6. Initial document flushes shell before pending frames resolve, strips `<!-- rmx:flush ... -->` markers, and removes consumed `script[data-rmx-data]`.
7. Buffered responses without flush markers infer document vs. fragment layout, and fragments with a leading `<head>...</head>` apply generated styles, preloads, and import maps cleanly without leaking head tags into the fragment body.
8. Out-of-order streaming frames resolve while the HTTP stream stays open and activate nested frames and mixins.
9. Nested `pending` frames inside a streamed `<template>` deliver subsequent `<template>` chunks on the same response stream with isolated per-chunk `data-rmx-data.m` IDs.
10. Lazy frames stay idle until scrolled into view and send `Remix-Version: 1`, `Remix-Frame: true`, `Remix-Target`; lazy frames with empty/element-free fallbacks fetch immediately.
11. Late streaming errors swap non-empty `<template data-rmx-frame data-rmx-error>` HTML, preserve fallback on empty `data-rmx-error`, settle frames without duplicate EOF errors, and dispatch errors on unresolved pending frames at EOF.
12. Streaming over `fetch()` supports soft navigations, named-frame reloads with nested templates, flush marker stripping, non-empty and empty `data-rmx-error` chunks, and unresolved EOF error reporting.

### Client Mixins, Context & Mounted Components (§6)

13. Multi-mixin composition (`data-rmx-mixin="m1 m2"`) merges `class`, `style`, and ARIA token lists additively, applies last-mixin-wins for scalar attributes, and auto-updates same-element & descendant DOM context subscribers.
14. Mixins fetch modules in parallel while enforcing ancestor-first async module activation and cross-chunk ancestor gating when descendant frames stream in concurrently.
15. Event re-entry `AbortSignal` on `on()` aborts prior in-flight async handlers so only the latest invocation completes.
16. `mount(Component)` replaces a server fallback, preserves subtree and internal state across frame reloads while updating `handle.props`, and disposes on `handle.signal`.
17. `mount(Component)` adopts matching SSR DOM in place without recreating existing elements.

### Declarative Navigation, Prefetching & DOM Diffing (§7)

18. Superseded soft navigation aborts an in-flight slow request so stale payloads never overwrite newer commits.
19. `data-rmx-history="replace"`, browser Back/Forward (`popstate`) re-rendering distinct DOM states, `data-rmx-src` independent of `href`, and named-frame `Remix-Target` retargeting.
20. `intent` (pointer hover & keyboard focus) and `viewport` prefetch send `Remix-Prefetch: true`, warm external resources (including `modulepreload` and nested `<template>` links) via `<link rel="prefetch">` that clean up after load, work even for `Cache-Control: no-store` HTML, and silently ignore non-OK and non-HTML (`application/json`) prefetch responses.
21. DOM diffing preserves keyed and `id`-only nodes, `data-rmx-preserve-dom` (on `current` only vs. `next` skipping attributes), `data-rmx-preserve-attrs`, live mixins across shifted IDs with in-place `handle.props` object identity, added mixins on reload, `beforeUpdate`/`commit`/`beforeRemove` (`persistNode`) lifecycle hooks, and cleanup/attribute restoration on detach.
22. DOM diffing preserves dirty `<input>` values & checkboxes, `<textarea>` values, `<option>` selections, open `<details>`, open `<dialog>`, and client-internal `<!--rmx:portal-->` ranges.
23. Navigation & form interception boundaries leave same-document `#anchor` links, `download`, `target="_blank"`, modifier clicks, and cross-origin links/forms unintercepted, and reject same-origin fetches that redirect cross-origin (`mode: 'same-origin'`).

### Assets, Styles & CSP Nonce Continuity (§8)

24. Import maps index authored and managed maps, merge non-conflicting deltas before activating mixins that resolve the new bare specifier, and force a full browser reload on `imports`, `scopes`, or `integrity` conflicts (pre-validating atomically before installing any delta).
25. Managed `<link data-rmx-module-preload>` elements deduplicate by resolved URL, inherit the document CSP nonce, and clean up after load.
26. Optional `<style data-rmx-style>` adopts authorized styles into `document.adoptedStyleSheets`, deduplicates across frame loads without re-inserting `<style>` tags, and escapes case-insensitive `</STYLE>` and `<!--` (preventing flush-marker mXSS).
27. CSP nonce continuity translates matching single-shared response nonces (including inside streamed `<template>`s), falls back to `Content-Security-Policy-Report-Only` **only** when enforcing `Content-Security-Policy` is absent, enforces directive precedence and cross-directive isolation, leaves mismatched/ambiguous nonces untouched, and never lets incoming `<meta name="rmx-nonce">` overwrite or establish a document nonce.

### Security & Delimiter Safety (§4.3, §5.2, §6.1)

28. `</script>`, mixed-case `</ScRiPt>`, `<script>`, and `<!--` XSS payloads in `data-rmx-data` and import maps escape safely (`\u003c`), nested `<template>` elements survive intact, nested sentinel re-formation payloads and interior flush-marker mXSS stay safe on both initial loads and `fetch()` streams.

### Extended Protocol Coverage (§1, §3.4, §4–§7)

29. Redirected `response.url` updates a named frame's `src` for subsequent reloads, top-frame `GET` redirects update browser history (`goBack`/`goForward`), and out-of-band sibling `<template data-rmx-frame>` chunks are ignored.
30. Blocking sub-frame `<head>` hoisting lifts `<script data-rmx-import-map>` and `<link data-rmx-module-preload>` into the enclosing `<head>` re-stamped with the enclosing CSP nonce while leaving `<style data-rmx-style>` inline.
31. Frame comment whitespace trimming (`<!--rmx:f:id-->`, `<!--  rmx:f:id  -->`), mid-template `DocumentFragment` observation during initial document streaming, and sentinels split across `fetch()` stream chunks.
32. Streamed `<template>` chunks activate nested `lazy` frames, `<script data-rmx-import-map>`, and `<link data-rmx-module-preload>`, and response-scoped EOF ignores unrelated concurrent frame reloads.
33. Multiple `script[data-rmx-data]` tags in one chunk, omitted `props` defaulting to `{}`, and deterministic left-to-right async `setup(handle)` ordering when an earlier mixin module downloads slower.
34. `data-rmx-reset-scroll` and `data-rmx-reset-focus` honor `true`, `false`, `manual`, and `after-transition` modes across soft navigations.
35. Named-frame and already-flushed open-stream supersession abort stale responses, and `<form>` honors `data-rmx-src` and `data-rmx-history="replace"`.
36. Keyed exiting nodes held by `beforeRemove` + `persistNode()` fire `reclaimed` when re-introduced before exit completes, and `<!--rmx:portal-->` ranges are excluded during mixin/frame walks.
37. Progressive enhancement: links, targeted forms (`303` redirect), and server fallbacks remain functional with JavaScript disabled.
