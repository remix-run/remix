# Record Store Demo

This demo is a complete online record store built with Remix. Browse records, manage a cart, check out, update your account, and manage the store from an admin area.

## Run It

```sh
cd demos/record-store
pnpm install
pnpm db:migrate
pnpm db:seed
pnpm start
```

Visit [http://localhost:44100](http://localhost:44100) and sign in with one of the demo accounts:

- Admin: `admin@recordstore.com` / `admin123`
- Customer: `customer@example.com` / `password123`

## Server

- Pages render on the server, with browser interactions added where useful.
- The production server compresses responses and minifies browser assets.
- A Content Security Policy protects the app's scripts and styles and prevents embedding it on other sites.

## Data

- SQLite stores the catalog, customers, and orders using typed table definitions.
- Migrations manage the database schema, and seeds provide sample albums and demo accounts.
- The seed contains 50 fictional vinyl records from the 1990s. The homepage features the first four by ID, and `/albums` shows the full catalog. Each record has a front cover, back cover, and vinyl photo. The [artwork manifest](https://github.com/remix-run/remix/blob/main/demos/record-store/art/record-images.json) tracks their prompts and references.
- Genre filters, related records, and the admin genre selector use the same categories. The rock category includes hard rock and alternative records.
- Checkout creates an order and its items together in a database transaction.

## Auth and Sessions

- The `records-session` cookie keeps login and cart state local to this catalog.
- Customers can register, sign in, reset passwords, update their account, and view order history.
- Admin permissions protect album, user, and order management, including cover uploads.

## Assets

- Catalog images and browser assets use content hashes in their production URLs. Catalog images are cached as immutable assets for a year.
- The asset server's `album-image-320`, `album-image-480`, `album-image-640`, `album-image-768`, and `album-image-960` transforms serve responsive WebP album images, preserving their aspect ratio without enlarging smaller originals. Transformed outputs use the asset server's disk cache.
- Cart items display 48×48-pixel covers using a separate `album-thumbnail` transform that serves 96×96 WebP images for sharper rendering on high-density displays.
- Seeded catalog cards and the first slide of the product gallery share the same cover image and responsive URLs. Most product pages show the front, back, and vinyl in a shared setting. The artwork manifest lists the scene reference first and pins the original studio shot to its source commit for each supporting edit. Catalog images live in `app/images` and are served through the asset server at `/assets/app/images/…`. Stored catalog paths are resolved to responsive WebP URLs when rendering. Uploaded covers continue to use `/uploads/…`.
- The homepage, albums list, category pages, and search results preload their first cover early in the document head. Catalog and search results load their first four covers eagerly and defer later rows. Product pages preload the selected carousel image; remaining carousel images load lazily. Each preload matches the displayed image's responsive candidates and sizes.
- The album carousel uses native scrolling and CSS scroll snap after hydration, with arrow buttons, keyboard scrolling, and clickable dots centered below the image in place of a scrollbar. The larger, opaque dot marks the selected image. Once scrolling settles, it announces the selected image and calls `updateUrl()` to replace `?image=N` without fetching the page. Image numbers are one-based, and the first image omits the parameter. Reloads and shared links render and preload the selected image on the server, including without JavaScript; invalid or out-of-range values fall back to the first image. Reduced motion disables smooth scrolling. Browsers without `scrollend` use a debounced scroll listener.

## Frames

The cart demonstrates these application conventions for keeping mutations local while supporting ordinary document submissions:

- Each frame keeps its `src` pinned to one URL. Cart items load from `/cart/items`, and mutations leave both that source and the document URL unchanged, so a hard reload still loads `/cart`.
- HTTP methods select separate handlers at the frame URL: GET renders cart items, PATCH updates quantity, DELETE removes an item, and POST restores its saved quantity. Cart buttons use GET and POST at `/fragments/cart-button/:albumId`.
- Enhanced cart forms intercept submission and call `handle.frame.reload({ method: 'post', body })`. The mutation handler returns updated fragment HTML in the same request, avoiding a separate GET. PATCH and DELETE travel as POST with a hidden `_method` field, which the server's method-override middleware interprets.

Navigation and prefetching use frames too:

- Header links prefetch on hover or focus, while album details prefetch as their links enter the viewport. Login is excluded because rendering it consumes session flash messages.
- Product pages show up to three other albums in the same category below the details. A `loading="lazy"` frame loads them as the Related Records card approaches the viewport; its fallback reserves space and links to the category while loading.
- The browser entry owns the custom prefetch implementation and calls the [related-album prefetch manager](https://github.com/remix-run/remix/blob/main/demos/record-store/app/actions/public/related-album-prefetch-manager.ts) as one part of frame processing. The manager discovers the destination's lazy related-albums frame during viewport prefetching and queues its URL and target in a `WeakMap` keyed by the card's existing link. Hover or focus starts that queued request and prefetches its cover images. Intent arriving before discovery shares the pending page request. The queue retains no HTML or callbacks, releases frame references when started, and ignores removed or changed links. This extra prefetch runs once per mounted link and destination and respects Save-Data and slow connections. The entry's shared abort signal removes the manager's listeners and cancels pending prefetches during HMR disposal.
- The [browser entry](https://github.com/remix-run/remix/blob/main/demos/record-store/app/actions/public/entry.tsx) uses `defaultResolveFrame` to customize caching and wrap page updates in view transitions. Prefetching delegates to `defaultPrefetch` for HTML and asset discovery.
- Prefetching registers pending GETs with a shared [frame request manager](https://github.com/remix-run/remix/blob/main/demos/record-store/app/actions/public/frame-request-manager.ts). `resolveFrame` looks up matching URLs, frame targets, and request variants to join unfinished GETs, including streaming bodies; a lookup miss falls through to native `fetch`. Each caller receives its own response stream; canceling one caller leaves the others running. The manager drops completed responses, releases replay buffers and abort listeners, and cancels the transport when every caller cancels or HMR disposes the entry. Mutations prevent later GETs from joining requests started with the earlier session.

## Caching

- Browsing frame responses can be reused for 30 seconds, including prefetched HTML. Cached responses are private and vary by cookie and frame headers. Full document responses to those pages disable caching. In development, browsing frames also send `Cache-Control: no-store` so repeated server edits appear through HMR.
- Cart mutations update the session cookie, preventing subsequent browsing navigations from reusing HTML cached for the previous cookie.
- Cart documents and fragments explicitly disable caching. Checkout, account, admin, and auth handlers other than registration do not set the 30-second browsing cache policy.
- Back and Forward can reuse stale browsing HTML from the browser cache beyond the 30-second window.
- Related-frame GETs also use `force-cache` so lazy restoration can reuse stored HTML; prefetching follows normal cache freshness. Page transitions do not reload or wait for related frames to finish.

## Forms

- Shared schemas validate input in the browser and on the server. Controllers parse submissions with `fd.parseSafe` from `remix/data-schema/experimental/form`, then pass validated, typed data to mutation helpers. Browser forms use `form.Context` from `@remix-run/ui/form`.
- Native cart forms target the same frame URLs used by enhanced submissions. Each mutation has one handler; only the response branches between fragment HTML and a document redirect, keeping mutation logic in one place.
- Failed submissions preserve entered values and show field and form errors. Rejected cart quantities show feedback on the affected row.
- Document submissions use post/redirect/get (PRG). Cart item handlers redirect with 303 to `/cart`; cart buttons redirect to the same-origin initiating page. Errors and submitted values survive the redirect in session flash messages, which the frame GET reads to render contextual feedback.
- Cart items use ordinary `session.flash()`. Cart-button errors use the custom [flashUntilRead middleware](https://github.com/remix-run/remix/blob/main/demos/record-store/app/middleware/flash-until-read.ts), keyed by album, because parallel sibling frames can expire an ordinary flash before the intended button frame reads it.
- Cart buttons submit an explicit add or remove intent, and quantity forms submit the desired quantity. Retrying after a lost response preserves the requested result instead of toggling it back.
- The shared [Field component](https://github.com/remix-run/remix/blob/main/demos/record-store/app/ui/public/field.tsx) keeps labels, controls, and validation messages consistent.

## UI

- Page content, including album titles, fades out and then fades in without sliding, while the header and footer stay steady. Page snapshots use the destination’s position and size, keeping the details panel steady when the catalog was scrolled.
- Navigating to or from a product page moves and resizes only the album cover between its card and faceout views when both images are rendered, including on Back and Forward between catalog and product pages. Navigating between two product pages keeps the details card steady while fading only its interior content, and Back/Forward between two product pages fades without morphing covers. The shared [album transition mixin](https://github.com/remix-run/remix/blob/main/demos/record-store/app/ui/album-transitions.ts), `albumCoverTransition(album.slug)`, activates `view-transition-name: album-cover` using per-album transition types. Only albums entering or leaving a faceout participate; other related cards fade with the page. Browsers without transition types use only the page fade.
- Animations respect reduced-motion preferences and fall back to ordinary updates in browsers without view transition support.
- Remix lifecycle events drive interaction feedback: cart components listen for frame `reloadStart`, while the shared [PendingButton](https://github.com/remix-run/remix/blob/main/demos/record-store/app/ui/public/pending-button.tsx) also supports `rmx:navigation`. Their `finished` promises determine completion. Abort and active-operation checks keep superseded work from overwriting current UI state.
- Small state machines model pending and failure feedback in cart items and `PendingButton`. Cart quantities use a non-editable number between decrease and increase buttons. The number updates optimistically, while saved prices stay visible with pending spinners until the server confirms the change. Quantity buttons prevent overlapping writes and stop at one. Failed requests restore the saved quantity, show an error, and allow retry or reload. The buttons also submit ordinary forms without JavaScript.
- Remove sends its request immediately and shrinks the row to a thumbnail, title, and Undo button for two seconds. A sliding button background shows the time remaining. Hover or keyboard focus resets the window to two seconds and pauses it until both leave. Local state keeps that row, including the last cart item, after the server response. Undo expands it optimistically and restores the saved quantity; requests are serialized, and restoration sets the quantity so retrying a lost response cannot add extra copies. Restored rows keep their original order for the page's lifetime. Expiry collapses the remaining row before detaching it. Failed removal expands the original row with Remove feedback; failed restoration keeps Undo available for retry. Navigation clears local rows, timers, and queued restores. Reduced-motion preferences disable the animations.
- Failure feedback remains visible independently of animation events, including with reduced motion. Enhanced cart failures use button feedback and inline field errors; document failures also show contextual error messages after the redirect.
- Removing a focused cart row moves focus to Undo. Expiry moves focus to the cart region, including when the cart becomes empty; restoration returns focus to Remove.

## Listening

- An album can have a preview: a recorded clip of one of its tracks, stored in `public/audio` and linked by that track's `audio_url`. Albums with a preview get a play icon on their cover wherever record cards appear and the same icon on the cover on their page, where the previewed track is highlighted in the tracklist while it plays. Albums without one have no play button.
- Some seeded albums have a preview. Each is a 30-second excerpt of a song generated with [Suno](https://suno.com) from a text prompt on a paid plan and downloaded through Suno. The [audio manifest](https://github.com/remix-run/remix/blob/main/demos/record-store/art/record-audio.json) tracks each clip's prompt and links to the full song on Suno.
- The clips in `public/audio` are included only so this demo can be run, and are not covered by the repository's MIT license. They remain subject to [Suno's Terms of Service](https://suno.com/terms) and come with no warranty. Keep the metadata embedded in the files, and do not reuse the clips outside this demo.
- The document renders a small [`NowPlaying` client entry](https://github.com/remix-run/remix/blob/main/demos/record-store/app/ui/public/now-playing.tsx) on every page. It renders the player inside a client-only `Portal`, which the server never renders and navigation diffing skips, so playback and the player itself survive navigations, Back/Forward, and frame reloads.
- The player is a bar that slides down from under the header, over the top of the page, and slides back up when closed. It shows the spinning cover, the artist and track, a progress bar, and play/pause and close buttons. It is centered and only as wide as its content on wide screens, spans narrow ones, and sticks to the top of the window once the header scrolls away. The page's top padding leaves room for it, so it does not cover content. Pages without the store header, such as login, show it at the top of the page. Reduced-motion preferences disable the animations.
- Everything else loads on demand: hovering or focusing a play button imports the player store and bar, and playing fetches the clip. Only the play buttons hydrate; the record cards and the tracklist are server-rendered.

## Development

- `pnpm dev` restarts the server when source files change.
- `pnpm hmr` enables hot module replacement for browser components and reloads frames after server updates.
- Development keeps asset URLs stable and revalidates changed files.
- `pnpm dev` sets `DELAY=1` to enable the `simulateLatency()` middleware for requests with `X-Remix-Frame: true`. It delays non-asset frame GET requests by a random 100–300 ms and other frame methods, including POST, by 250–750 ms to demonstrate pending and optimistic UI. About 10% of frame POST, PUT, PATCH, and DELETE requests receive a simulated 503 response before their handlers run. Other startup commands can opt in with `DELAY=1`; tests always bypass the middleware. Document requests, static files, asset-server requests, and uploaded files bypass both the delay and simulated failures. PendingButton's failure feedback keeps its separate two-second timer.
- `pnpm test` runs the demo's tests, and `pnpm typecheck` checks its TypeScript types.

### Database Commands

The setup command above creates `db/records.sqlite`, applies the migrations, and loads the sample catalog and accounts. For an existing `db/records.sqlite` with the initial catalog, run `pnpm db:seed` to add the new records and keep local records and orders. You can manage the current database with:

```sh
pnpm db:status
pnpm db:migrate
pnpm db:rollback
pnpm db:seed
pnpm db:reset
```

`db:rollback` reverts the latest migration, while `db:reset` recreates the database from scratch. The other commands let you inspect or update it without discarding your local changes.

## Hot module replacement

Run `pnpm hmr` to develop with HMR on Node. You can run the same script with Bun:

```sh
NODE_ENV=development bun hmr.ts
```

The shared `hmr.ts` script selects `remix/node-hmr` on Node and `remix/bun-hmr` on Bun. Node preloads `remix/node-tsx` and `remix/component-hmr/node`. Bun passes `transforms: ['remix/component-hmr/bun-hmr']` to its runner, which handles plugin registration internally.

The app's [HMR adapter](https://github.com/remix-run/remix/blob/main/demos/record-store/app/utils/hmr-runtime.ts) selects the corresponding browser channel and server readiness functions. The rest of the app uses that adapter, and production does not import either HMR runtime. Run the servers on different ports to compare them side by side.

## Explore the Code

- [Routes](https://github.com/remix-run/remix/blob/main/demos/record-store/app/routes.ts) and [router](https://github.com/remix-run/remix/blob/main/demos/record-store/app/router.ts): URL definitions and middleware.
- [Records](https://github.com/remix-run/remix/tree/main/demos/record-store/app/actions/albums), [cart](https://github.com/remix-run/remix/tree/main/demos/record-store/app/actions/cart), and [checkout](https://github.com/remix-run/remix/tree/main/demos/record-store/app/actions/checkout): storefront flows.
- [Auth](https://github.com/remix-run/remix/tree/main/demos/record-store/app/actions/auth), [account](https://github.com/remix-run/remix/tree/main/demos/record-store/app/actions/account), and [admin](https://github.com/remix-run/remix/tree/main/demos/record-store/app/actions/admin): customer and store management.
- [Shared UI](https://github.com/remix-run/remix/tree/main/demos/record-store/app/ui) and [data schema](https://github.com/remix-run/remix/blob/main/demos/record-store/app/data/schema.ts): reusable components and database tables.
- Listening player: [player store](https://github.com/remix-run/remix/blob/main/demos/record-store/app/ui/public/now-playing-store.ts), [player bar](https://github.com/remix-run/remix/blob/main/demos/record-store/app/ui/public/now-playing-bar.tsx), and [play controls](https://github.com/remix-run/remix/blob/main/demos/record-store/app/ui/public/play-controls.tsx).
