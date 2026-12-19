# `response` CHANGELOG

This is the changelog for [`response`](https://github.com/remix-run/remix/tree/main/packages/response). It follows [semantic versioning](https://semver.org/).

## v1.0.5

### Patch Changes

- Fix the `406 Not Acceptable` response body from `compressResponse()` listing supported encodings as a single comma-joined string (for example, `'br,gzip,deflate', 'identity'`) instead of individually quoted values (`'br', 'gzip', 'deflate', 'identity'`). ([#12561](https://github.com/remix-run/remix/pull/12561))

- Bumped `@remix-run/*` dependencies:
  - [`html-template@1.0.1`](https://github.com/remix-run/remix/releases/tag/html-template@1.0.1)

## v1.0.4

### Patch Changes

- Fix `compressStream()`, used by `compressResponse()` and the `compression()` middleware, buffering the entire compressed response in memory when the client reads slowly. Compression now pauses the source stream until the client catches up. Cancelling a compressed response after its source stream finished also no longer throws a `TypeError`. ([#12426](https://github.com/remix-run/remix/pull/12426))

- Combine prepended DOCTYPE bytes into the first chunk of streamed `createHtmlResponse()` responses, forward stream cancellation to the underlying reader, and avoid unnecessary `Headers` and `TextEncoder` allocations. ([#12463](https://github.com/remix-run/remix/pull/12463))

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.1.2`](https://github.com/remix-run/remix/releases/tag/headers@1.1.2)
  - [`mime@1.0.1`](https://github.com/remix-run/remix/releases/tag/mime@1.0.1)

## v1.0.3

### Patch Changes

- Fix `compressResponse()` returning `406 Not Acceptable` when the client lists only encodings the server does not support, such as `Accept-Encoding: gzip` with `encodings: ['br']`. An unlisted `identity` encoding is acceptable, so the response is now sent uncompressed. Responses are still rejected when the client refuses `identity` with `identity;q=0` or `*;q=0`. ([#12297](https://github.com/remix-run/remix/pull/12297))

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.1.1`](https://github.com/remix-run/remix/releases/tag/headers@1.1.1)

## v1.0.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.1.0`](https://github.com/remix-run/remix/releases/tag/headers@1.1.0)

## v1.0.1

### Patch Changes

- `createFileResponse()` now ignores valid range requests on empty files and returns `416 Range Not Satisfiable` for zero-length suffix ranges on nonempty files, avoiding invalid partial responses. ([#12043](https://github.com/remix-run/remix/pull/12043))

- Reduce memory use when streaming HTML by checking a short prefix for a doctype instead of decoding the whole first chunk. Leading whitespace and declarations that cross the prefix boundary continue to work. ([#12016](https://github.com/remix-run/remix/pull/12016))

- `createFileResponse()` now ignores unsupported `Range` units and returns the full file instead of interpreting those ranges as byte ranges. ([#12045](https://github.com/remix-run/remix/pull/12045))

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.0.1`](https://github.com/remix-run/remix/releases/tag/headers@1.0.1)

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.0.0`](https://github.com/remix-run/remix/releases/tag/headers@1.0.0)
  - [`html-template@1.0.0`](https://github.com/remix-run/remix/releases/tag/html-template@1.0.0)
  - [`mime@1.0.0`](https://github.com/remix-run/remix/releases/tag/mime@1.0.0)

## v0.3.10

### Patch Changes

- Declare package modules as side-effect-free.

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.21.3`](https://github.com/remix-run/remix/releases/tag/headers@0.21.3)
  - [`html-template@0.3.2`](https://github.com/remix-run/remix/releases/tag/html-template@0.3.2)
  - [`mime@0.4.3`](https://github.com/remix-run/remix/releases/tag/mime@0.4.3)

## v0.3.9

### Patch Changes

- Include `X-Content-Type-Options: nosniff` on file responses, including partial, conditional, and error responses. Existing file media types and response bodies are preserved.

- Compressed `text/html` responses now flush each chunk as it becomes available, so streamed pages can send initial HTML before deferred content resolves. `compressResponse()` uses `Z_SYNC_FLUSH` for gzip and deflate and `BROTLI_OPERATION_FLUSH` for Brotli unless `flush` is configured explicitly.

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.21.2`](https://github.com/remix-run/remix/releases/tag/headers@0.21.2)

## v0.3.8

### Patch Changes

- `compressResponse()` now adds `Vary: Accept-Encoding` to otherwise eligible identity responses, including requests that omit `Accept-Encoding`, so shared caches do not reuse an uncompressed response for compression-capable clients.

## v0.3.7

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`mime@0.4.2`](https://github.com/remix-run/remix/releases/tag/mime@0.4.2)

## v0.3.6

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.21.1`](https://github.com/remix-run/remix/releases/tag/headers@0.21.1)

## v0.3.5

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.21.0`](https://github.com/remix-run/remix/releases/tag/headers@0.21.0)
  - [`html-template@0.3.1`](https://github.com/remix-run/remix/releases/tag/html-template@0.3.1)

## v0.3.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.20.0`](https://github.com/remix-run/remix/releases/tag/headers@0.20.0)

## v0.3.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`mime@0.4.1`](https://github.com/remix-run/remix/releases/tag/mime@0.4.1)

## v0.3.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`mime@0.4.0`](https://github.com/remix-run/remix/releases/tag/mime@0.4.0)

## v0.3.1

### Patch Changes

- Changed `@remix-run/*` peer dependencies to regular dependencies

## v0.3.0

### Minor Changes

- `createFileResponse()` is now generic and accepts any file-like object

  The function now accepts any object satisfying the `FileLike` interface, which includes both native `File` and `LazyFile` from `@remix-run/lazy-file`. This change supports the updated `LazyFile` class which no longer extends native `File`.

  The generic type flows through to the `digest` callback in options, so you get the exact type you passed in:

  ```ts
  // With native File - digest receives File
  createFileResponse(nativeFile, request, {
    digest: async (file) => {
      /* file is typed as File */
    },
  })

  // With LazyFile - digest receives LazyFile
  createFileResponse(lazyFile, request, {
    digest: async (file) => {
      /* file is typed as LazyFile */
    },
  })
  ```

- Add `redirect` export which is a shorthand alias for `createRedirectResponse`

### Patch Changes

- Update `@remix-run/headers` peer dependency to use the new header parsing methods.

## v0.2.1 (2025-12-18)

- `createFileResponse` now includes `charset` in Content-Type for text-based files.

## v0.2.0 (2025-11-25)

- BREAKING CHANGE: Add `@remix-run/mime` as a peer dependency. This package is used by the `createFileResponse()` response helper to determine if HTTP Range requests should be supported by default for a given MIME type.

- Add `compressResponse` helper

- The `createFileResponse()` response helper now only enables HTTP Range requests by default for non-compressible MIME types. This allows text-based assets to be compressed while still supporting resumable downloads for media files.

  To restore the previous behavior where all files support range requests:

  ```ts
  return createFileResponse(file, request, {
    acceptRanges: true,
  })
  ```

  Note: Range requests and compression are mutually exclusive. When `Accept-Ranges: bytes` is present in response headers, the `compress()` response helper and `compression()` middleware will not compress the response.

## v0.1.0 (2025-11-25)

Initial release with response helpers extracted from `@remix-run/fetch-router`.

See the [README](https://github.com/remix-run/remix/blob/main/packages/response/README.md) for more details.
