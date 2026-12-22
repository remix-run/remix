# `static-middleware` CHANGELOG

This is the changelog for [`static-middleware`](https://github.com/remix-run/remix/tree/main/packages/static-middleware). It follows [semantic versioning](https://semver.org/).

## v1.0.6

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.2.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.2.0)

## v1.0.5

### Patch Changes

- Fixed `staticFiles()` rejecting legitimate files and directories inside the root whose names start with `..` (such as `..foo.txt` or `..dir/file.txt`) while continuing to block directory traversal and sibling-prefix escapes. ([#12563](https://github.com/remix-run/remix/pull/12563))

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.1.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.1.1)
  - [`fs@1.0.2`](https://github.com/remix-run/remix/releases/tag/fs@1.0.2)
  - [`html-template@1.0.1`](https://github.com/remix-run/remix/releases/tag/html-template@1.0.1)
  - [`response@1.0.5`](https://github.com/remix-run/remix/releases/tag/response@1.0.5)

## v1.0.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.1.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.1.0)
  - [`fs@1.0.1`](https://github.com/remix-run/remix/releases/tag/fs@1.0.1)
  - [`mime@1.0.1`](https://github.com/remix-run/remix/releases/tag/mime@1.0.1)
  - [`response@1.0.4`](https://github.com/remix-run/remix/releases/tag/response@1.0.4)

## v1.0.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.0.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.0.1)
  - [`response@1.0.3`](https://github.com/remix-run/remix/releases/tag/response@1.0.3)

## v1.0.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`response@1.0.2`](https://github.com/remix-run/remix/releases/tag/response@1.0.2)

## v1.0.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`response@1.0.1`](https://github.com/remix-run/remix/releases/tag/response@1.0.1)

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.0.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.0.0)
  - [`fs@1.0.0`](https://github.com/remix-run/remix/releases/tag/fs@1.0.0)
  - [`html-template@1.0.0`](https://github.com/remix-run/remix/releases/tag/html-template@1.0.0)
  - [`mime@1.0.0`](https://github.com/remix-run/remix/releases/tag/mime@1.0.0)
  - [`response@1.0.0`](https://github.com/remix-run/remix/releases/tag/response@1.0.0)

## v0.4.17

### Patch Changes

- Directory listings now leave folder sizes blank instead of totaling their contents, keeping listing work limited to the requested directory's immediate entries. File sizes and types are unchanged.

- Declare package modules as side-effect-free.

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.22.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.2)
  - [`fs@0.4.7`](https://github.com/remix-run/remix/releases/tag/fs@0.4.7)
  - [`html-template@0.3.2`](https://github.com/remix-run/remix/releases/tag/html-template@0.3.2)
  - [`mime@0.4.3`](https://github.com/remix-run/remix/releases/tag/mime@0.4.3)
  - [`response@0.3.10`](https://github.com/remix-run/remix/releases/tag/response@0.3.10)

## v0.4.16

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.22.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.1)
  - [`response@0.3.9`](https://github.com/remix-run/remix/releases/tag/response@0.3.9)

## v0.4.15

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.22.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.0)

## v0.4.14

### Patch Changes

- Fixed `staticFiles()` middleware types being incompatible with other router middleware by updating `@remix-run/fetch-router` to `^0.21.0`. This keeps the established `@remix-run/static-middleware` package compatible with Remix 3 projects without package-manager overrides.

## v0.4.13

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.20.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.20.1)
  - [`fs@0.4.6`](https://github.com/remix-run/remix/releases/tag/fs@0.4.6)
  - [`mime@0.4.2`](https://github.com/remix-run/remix/releases/tag/mime@0.4.2)
  - [`response@0.3.7`](https://github.com/remix-run/remix/releases/tag/response@0.3.7)

## v0.4.12

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.20.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.20.0)

## v0.4.11

### Patch Changes

- Prevent `staticFiles()` from serving files outside its configured root through symlinks.

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.19.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.2)
  - [`fs@0.4.5`](https://github.com/remix-run/remix/releases/tag/fs@0.4.5)
  - [`response@0.3.6`](https://github.com/remix-run/remix/releases/tag/response@0.3.6)

## v0.4.10

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.19.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.1)
  - [`fs@0.4.4`](https://github.com/remix-run/remix/releases/tag/fs@0.4.4)
  - [`html-template@0.3.1`](https://github.com/remix-run/remix/releases/tag/html-template@0.3.1)
  - [`response@0.3.5`](https://github.com/remix-run/remix/releases/tag/response@0.3.5)

## v0.4.9

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.19.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.0)
  - [`response@0.3.4`](https://github.com/remix-run/remix/releases/tag/response@0.3.4)

## v0.4.8

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.18.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.2)

## v0.4.7

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fs@0.4.3`](https://github.com/remix-run/remix/releases/tag/fs@0.4.3)
  - [`mime@0.4.1`](https://github.com/remix-run/remix/releases/tag/mime@0.4.1)
  - [`response@0.3.3`](https://github.com/remix-run/remix/releases/tag/response@0.3.3)

## v0.4.6

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.18.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.1)

## v0.4.5

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.18.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.0)

## v0.4.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.17.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.17.0)
  - [`fs@0.4.2`](https://github.com/remix-run/remix/releases/tag/fs@0.4.2)
  - [`mime@0.4.0`](https://github.com/remix-run/remix/releases/tag/mime@0.4.0)
  - [`response@0.3.2`](https://github.com/remix-run/remix/releases/tag/response@0.3.2)

## v0.4.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`@remix-run/fetch-router@0.16.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.16.0)

## v0.4.2

### Patch Changes

- Changed `@remix-run/*` peer dependencies to regular dependencies

## v0.4.1

### Patch Changes

- Update `@remix-run/fs` peer dependency to use new `openLazyFile()` API

## v0.4.0 (2025-11-25)

- BREAKING CHANGE: Replace `mrmime` dependency with `@remix-run/mime` for MIME type detection which is now a peer dependency.

- Add support for `acceptRanges` function to conditionally enable HTTP Range requests based on the file being served:

  ```ts
  // Enable ranges only for large files
  staticFiles('./public', {
    acceptRanges: (file) => file.size > 10 * 1024 * 1024,
  })

  // Enable ranges only for videos
  staticFiles('./public', {
    acceptRanges: (file) => file.type.startsWith('video/'),
  })
  ```

## v0.3.0 (2025-11-25)

- BREAKING CHANGE: Now uses `@remix-run/response` for file and HTML responses instead of `@remix-run/fetch-router/response-helpers`. The `@remix-run/response` package is now a peer dependency.
- Add `listFiles` option to generate a directory listing when a directory is requested.

  ```ts
  staticFiles('./public', { listFiles: true })
  ```

## v0.2.0 (2025-11-20)

- Read the request method from `context.method` instead of `context.request.method`, so it's compatible with the [`method-override` middleware](https://github.com/remix-run/remix/tree/main/packages/method-override-middleware)
- Add `@remix-run/fs` as a peer dependency. This package now imports from `@remix-run/fs` instead of `@remix-run/lazy-file/fs`.
- Add `index` option to configure which files to serve when a directory is requested. When a request targets a directory, the middleware will try each index file in order until one is found. Defaults to `['index.html', 'index.htm']`. Supports boolean shortcuts: `true` for defaults, `false` to disable.

  ```ts
  // Serve index.html from directories by default
  staticFiles('./public')

  // Custom index files
  staticFiles('./public', {
    index: ['default.html', 'home.html'],
  })

  // Disable index file serving
  staticFiles('./public', { index: false })
  staticFiles('./public', { index: [] })
  ```

## v0.1.0 (2025-11-19)

Initial release extracted from `@remix-run/fetch-router` v0.9.0.

See the [README](https://github.com/remix-run/remix/blob/main/packages/static-middleware/README.md) for more details.
