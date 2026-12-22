# `form-data-middleware` CHANGELOG

This is the changelog for [`form-data-middleware`](https://github.com/remix-run/remix/tree/main/packages/form-data-middleware). It follows [semantic versioning](https://semver.org/).

## v1.1.5

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.2.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.2.0)

## v1.1.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.1.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.1.1)

## v1.1.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.1.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.1.0)
  - [`form-data-parser@1.1.3`](https://github.com/remix-run/remix/releases/tag/form-data-parser@1.1.3)
  - [`headers@1.1.2`](https://github.com/remix-run/remix/releases/tag/headers@1.1.2)

## v1.1.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.0.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.0.1)
  - [`form-data-parser@1.1.2`](https://github.com/remix-run/remix/releases/tag/form-data-parser@1.1.2)
  - [`headers@1.1.1`](https://github.com/remix-run/remix/releases/tag/headers@1.1.1)

## v1.1.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`form-data-parser@1.1.1`](https://github.com/remix-run/remix/releases/tag/form-data-parser@1.1.1)
  - [`headers@1.1.0`](https://github.com/remix-run/remix/releases/tag/headers@1.1.0)

## v1.1.0

### Minor Changes

- Add a `@remix-run/form-data-middleware/future` entrypoint whose `formData()` middleware parses requests with `@remix-run/form-data-parser/future`, so file uploads stream to your `uploadHandler` instead of being buffered in memory. Future APIs are not stable and may change in any release, but they are a good indication of where this package will land in its next major release. ([#12030](https://github.com/remix-run/remix/pull/12030))

  In our benchmarks, parsing a request with a 100 MiB file through the future parser takes 37 ms instead of 68 ms and grows peak memory by 29 MiB instead of 396 MiB. See the `@remix-run/form-data-parser` changelog for the full comparison.

  ```ts
  import { formData } from '@remix-run/form-data-middleware/future'

  let middleware = formData({
    async uploadHandler(fileUpload) {
      let storageKey = crypto.randomUUID()
      await fileStorage.set(storageKey, fileUpload)
      return storageKey
    },
  })
  ```

  If your app handles file uploads, please give `@remix-run/form-data-middleware/future` a try and tell us how it goes in [GitHub Discussions](https://github.com/remix-run/remix/discussions). We'd especially like to hear about anything that breaks, behaves unexpectedly, or feels awkward, since that feedback will shape the next major release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`form-data-parser@1.1.0`](https://github.com/remix-run/remix/releases/tag/form-data-parser@1.1.0)
  - [`headers@1.0.1`](https://github.com/remix-run/remix/releases/tag/headers@1.0.1)

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.0.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.0.0)
  - [`form-data-parser@1.0.0`](https://github.com/remix-run/remix/releases/tag/form-data-parser@1.0.0)
  - [`headers@1.0.0`](https://github.com/remix-run/remix/releases/tag/headers@1.0.0)

## v0.3.8

### Patch Changes

- Declare package modules as side-effect-free.

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.22.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.2)
  - [`form-data-parser@0.17.7`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.7)
  - [`headers@0.21.3`](https://github.com/remix-run/remix/releases/tag/headers@0.21.3)

## v0.3.7

### Patch Changes

- Parse mixed-case form media types consistently, including upload handlers and configured limits. Leave request bodies with unrelated media types unread.

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.22.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.1)
  - [`form-data-parser@0.17.6`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.6)
  - [`headers@0.21.2`](https://github.com/remix-run/remix/releases/tag/headers@0.21.2)

## v0.3.6

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.22.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.0)

## v0.3.5

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.21.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.21.0)
  - [`form-data-parser@0.17.5`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.5)

## v0.3.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.20.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.20.1)
  - [`form-data-parser@0.17.4`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.4)

## v0.3.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.20.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.20.0)

## v0.3.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.19.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.2)
  - [`form-data-parser@0.17.3`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.3)

## v0.3.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.19.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.1)
  - [`form-data-parser@0.17.2`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.2)

## v0.3.0

### Minor Changes

- BREAKING CHANGE: `formData()` now always stores a `FormData` value when the middleware runs successfully. Requests without a form body, including `GET` and `HEAD` requests, receive an empty `FormData` so downstream handlers can rely on `context.formData` and `context.get(FormData)` after the middleware has run.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.19.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.0)
  - [`form-data-parser@0.17.1`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.1)

## v0.2.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.18.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.2)

## v0.2.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`form-data-parser@0.17.0`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.17.0)

## v0.2.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.18.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.1)

## v0.2.0

### Minor Changes

- BREAKING CHANGE: Form data middleware no longer reads/writes `context.formData` or `context.files`.

  Parsed `FormData` is now stored on request context with `context.set(FormData, formData)` and should be read with `context.get(FormData)`, including uploaded files via `get(...)`/`getAll(...)`.

- `formData()` now contributes `FormData` to `fetch-router`'s typed request context, so apps deriving context from middleware can read `context.get(FormData)` without manual type assertions.

### Patch Changes

- `formData()` is now a no-op if `FormData` has already been parsed earlier in the request pipeline, so the middleware can be registered multiple times without re-reading or re-parsing the request body.

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.18.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.0)
  - [`form-data-parser@0.16.0`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.16.0)

## v0.1.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.17.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.17.0)

## v0.1.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`@remix-run/fetch-router@0.16.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.16.0)
  - [`@remix-run/form-data-parser@0.15.0`](https://github.com/remix-run/remix/releases/tag/form-data-parser@0.15.0)

## v0.1.2

### Patch Changes

- Changed `@remix-run/*` peer dependencies to regular dependencies

## v0.1.1 (2025-12-06)

- Explicitly set `context.formData` in all `POST` cases, even when the request body is invalid

## v0.1.0 (2025-11-19)

Initial release extracted from `@remix-run/fetch-router` v0.9.0.

See the [README](https://github.com/remix-run/remix/blob/main/packages/form-data-middleware/README.md) for more details.
