# `fs` CHANGELOG

This is the changelog for [`fs`](https://github.com/remix-run/remix/tree/main/packages/fs). It follows [semantic versioning](https://semver.org/).

## v1.0.2

### Patch Changes

- Fix file descriptor leaks in `openLazyFile()` streams. Canceling a stream before it finished, for example when a client aborted a download served by `staticFiles()` or `createFileResponse()`, left the file open for the life of the process, as did discarding a stream without reading it, for example when `compression()` replaced a file response with a `406 Not Acceptable`. Repeated requests could exhaust available file descriptors. File streams now open the file on the first read and close it when canceled. ([#12507](https://github.com/remix-run/remix/pull/12507))

- Fix reading empty slices of files opened with `openLazyFile()`. Reading a zero-length slice such as `file.slice(0, 0)`, or any slice of an empty file, failed with an `ERR_OUT_OF_RANGE` error when its content was read with `.text()`, `.bytes()`, `.arrayBuffer()`, or `.stream()`. Empty slices now read as empty content, matching `Blob.slice()`. ([#11985](https://github.com/remix-run/remix/pull/11985))

## v1.0.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`lazy-file@5.0.9`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.9)
  - [`mime@1.0.1`](https://github.com/remix-run/remix/releases/tag/mime@1.0.1)

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`lazy-file@5.0.8`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.8)
  - [`mime@1.0.0`](https://github.com/remix-run/remix/releases/tag/mime@1.0.0)

## v0.4.7

### Patch Changes

- Declare package modules as side-effect-free.

- Bumped `@remix-run/*` dependencies:
  - [`lazy-file@5.0.7`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.7)
  - [`mime@0.4.3`](https://github.com/remix-run/remix/releases/tag/mime@0.4.3)

## v0.4.6

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`lazy-file@5.0.6`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.6)
  - [`mime@0.4.2`](https://github.com/remix-run/remix/releases/tag/mime@0.4.2)

## v0.4.5

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`lazy-file@5.0.5`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.5)

## v0.4.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`lazy-file@5.0.4`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.4)

## v0.4.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`lazy-file@5.0.3`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.3)
  - [`mime@0.4.1`](https://github.com/remix-run/remix/releases/tag/mime@0.4.1)

## v0.4.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`lazy-file@5.0.2`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.2)
  - [`mime@0.4.0`](https://github.com/remix-run/remix/releases/tag/mime@0.4.0)

## v0.4.1

### Patch Changes

- Changed `@remix-run/*` peer dependencies to regular dependencies

## v0.4.0

### Minor Changes

- BREAKING CHANGE: Renamed `openFile()` to `openLazyFile()`, removed `getFile()`

  Since `LazyFile` no longer extends `File`, the function name now explicitly reflects the return type. The `getFile()` alias has also been removed—use `openLazyFile()` instead.

  **Migration:**

  ```ts
  import { openLazyFile } from '@remix-run/fs'

  let lazyFile = openLazyFile('./document.pdf')

  // Streaming
  let response = new Response(lazyFile.stream())

  // For non-streaming APIs that require a complete File (e.g. FormData)
  formData.append('file', await lazyFile.toFile())
  ```

  **Note:** `.toFile()` and `.toBlob()` read the entire file into memory. Only use these for non-streaming APIs that require a complete `File` or `Blob` (e.g. `FormData`). Always prefer `.stream()` if possible.

## v0.3.0 (2025-11-26)

- Move `@remix-run/lazy-file` and `@remix-run/mime` to `peerDependencies`

## v0.2.0 (2025-11-25)

- Replaced `mrmime` dependency with `@remix-run/mime` for MIME type detection

## v0.1.0 (2025-11-20)

Initial release with filesystem utilities extracted from `@remix-run/lazy-file/fs`.

See the [README](https://github.com/remix-run/remix/blob/main/packages/fs/README.md) for more details.
