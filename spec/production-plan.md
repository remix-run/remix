# Shipping the Remix Wire Protocol

Ship the full [wire protocol](./wire-protocol-v1.md) as an option in Remix 3. Make it the default in Remix 4. A backend that speaks v1 should work with both versions unchanged.

## Remix 3

Existing apps can upgrade without changing their code, build or deployment. New apps can use v1 from the start. The same browser client should work with Remix or any server that returns HTML and plain JSON.

- **HTTP and streaming.** Add v1 support to the client, renderer and middleware. Keep existing headers, response handling and stream formats working by default. Apply stricter HTTP checks to v1 responses. Custom resolvers can still return HTML or a stream directly.
- **Browser behavior.** Let mixins enhance server HTML in place. Use `mount()` when a component needs to own a subtree. Keep `clientEntry()` working, including JSX children. A page can migrate one region at a time as long as each region has one owner.
- **Assets.** Support plain module URLs alongside existing loaders and build tools. Import maps, preloads and a manifest are optional.

Deploy readers before writers. Enable v1 where both ends support it. Keep existing tabs working, separate cached variants and never replay a form submission to negotiate support. See [the migration rules](./wire-protocol-v1.md#10-remix-3-compatibility).

### Before shipping

1. Run an existing app unchanged across upgrades and rollbacks. Test old and new clients against old and new servers, including custom hooks and cached pages.
2. Run the same route on Remix and an independent non-JavaScript backend. Verify links, forms, validation, redirects and history with and without JavaScript. Make the tests reproducible from a clean checkout.
3. Test nested streams, cancellation, malformed input and late failures. Verify cache isolation, CSP and credential handling through real HTTP requests. Close the [known test gaps](./README.md#check-the-draft).
4. Check first paint, keyboard access and focus across [supported browsers](../decisions/010-browser-support.md). Reload an open dialog and edit a control before its module loads. Both should keep their state.
5. Compare bytes, requests, time to usable controls and retained memory with current Remix and plain document loads. Check the cost for apps that never enable v1.

## Remix 4

Make v1 the default. Retire the 3.x opt-in, `X-Remix-*` aliases, old stream parser, hydration markers and `$rmx*` value revival once apps have a documented migration path.

Keep useful authoring APIs such as `clientEntry()` where they can preserve their behavior over v1. Resolve cases like JSX children and entries without a host element before removing their old implementation.

Verify that a migrated Remix 3 app and the independent backend both work with the Remix 4 client without server changes.
