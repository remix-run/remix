# `fetch-proxy` CHANGELOG

This is the changelog for [`fetch-proxy`](https://github.com/remix-run/remix/tree/main/packages/fetch-proxy). It follows [semantic versioning](https://semver.org/).

## v1.0.4

### Patch Changes

- `createFetchProxy()` now removes connection-specific headers from upstream responses, including fields named by `Connection`. It ignores malformed field names in `Connection` on requests and responses. ([#12484](https://github.com/remix-run/remix/pull/12484))

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.1.2`](https://github.com/remix-run/remix/releases/tag/headers@1.1.2)

## v1.0.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.1.1`](https://github.com/remix-run/remix/releases/tag/headers@1.1.1)

## v1.0.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.1.0`](https://github.com/remix-run/remix/releases/tag/headers@1.1.0)

## v1.0.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.0.1`](https://github.com/remix-run/remix/releases/tag/headers@1.0.1)

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.0.0`](https://github.com/remix-run/remix/releases/tag/headers@1.0.0)

## v0.9.0

### Minor Changes

- BREAKING CHANGE: Return upstream redirects to proxy clients by default so redirect responses retain their status, `Location`, and headers such as `Set-Cookie`. The new `redirect` option supports following redirects internally, and a defined per-call `init.redirect` takes precedence over that option.

  To preserve the previous behavior and keep following redirects inside the proxy:

  ```diff
  -let proxy = createFetchProxy('https://remix.run')
  +let proxy = createFetchProxy('https://remix.run', { redirect: 'follow' })
  ```

### Patch Changes

- Remove connection-specific request headers, fields named by `Connection`, and incoming `Content-Length` before forwarding. The outgoing `fetch` now determines framing for the forwarded body, including when a custom `fetch` is provided.

- Declare package modules as side-effect-free.

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.21.3`](https://github.com/remix-run/remix/releases/tag/headers@0.21.3)

## v0.8.6

### Patch Changes

- Remove incoming `X-Forwarded-For` values when `xForwardedHeaders` is enabled, alongside `Forwarded`. Fetch requests do not expose the client's connection address, so no replacement address is generated. Existing forwarding headers continue to pass through when the option is disabled.

- Replace existing forwarding URL metadata when `xForwardedHeaders` is enabled so proxied requests consistently describe the current incoming request URL.

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.21.2`](https://github.com/remix-run/remix/releases/tag/headers@0.21.2)

## v0.8.5

### Patch Changes

- Stop forwarding incoming `Accept-Encoding` headers to proxy targets, strip `Content-Encoding` and related `Content-Length` headers from proxied responses with a body, and strip `Transfer-Encoding` and related `Content-Length` headers from proxied responses.

## v0.8.4

### Patch Changes

- Fix proxied requests so the incoming `Host` header is dropped instead of being forwarded to the proxy target (see #10769).

## v0.8.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.21.1`](https://github.com/remix-run/remix/releases/tag/headers@0.21.1)

## v0.8.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.21.0`](https://github.com/remix-run/remix/releases/tag/headers@0.21.0)

## v0.8.1

### Patch Changes

- Fix `Set-Cookie` domain rewrites so proxied cookies never include the request URL port and `localhost`/IP requests use host-only cookies.

- Preserve generated `X-Forwarded-*` headers when proxied requests include custom `init.headers`.

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.20.0`](https://github.com/remix-run/remix/releases/tag/headers@0.20.0)

## v0.8.0

### Minor Changes

- Add an `X-Forwarded-Port` header when `xForwardedHeaders` is enabled.

## v0.7.1

### Patch Changes

- Changed `@remix-run/*` peer dependencies to regular dependencies

## v0.7.0 (2025-11-05)

- Move `@remix-run/headers` to `peerDependencies`
- Build using `tsc` instead of `esbuild`. This means modules in the `dist` directory now mirror the layout of modules in the `src` directory.

## v0.6.0 (2025-10-22)

- BREAKING CHANGE: Removed CommonJS build. This package is now ESM-only. If you need to use this package in a CommonJS project, you will need to use dynamic `import()`.

## v0.5.0 (2025-07-24)

- Renamed package from `@mjackson/fetch-proxy` to `@remix-run/fetch-proxy`
- FIX: A regression that stopped forwarding the method from an exising request object
- Forward additional properties from existing request objects passed to the proxy, including:
  - cache
  - credentials
  - integrity
  - keepalive
  - mode
  - redirect
  - referrer
  - referrerPolicy
  - signal

## v0.4.0 (2025-07-11)

- Forward all additional options to the proxied request object

## v0.3.0 (2025-06-10)

- Add `/src` to npm package, so "go to definition" goes to the actual source
- Use one set of types for all built files, instead of separate types for ESM and CJS
- Build using esbuild directly instead of tsup

## v0.2.0 (2024-11-14)

- Added CommonJS build

## v0.1.0 (2024-09-12)

- Initial release
