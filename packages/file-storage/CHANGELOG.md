# `file-storage` CHANGELOG

This is the changelog for [`file-storage`](https://github.com/remix-run/remix/tree/main/packages/file-storage). It follows [semantic versioning](https://semver.org/).

## v1.0.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fs@1.0.2`](https://github.com/remix-run/remix/releases/tag/fs@1.0.2)

## v1.0.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fs@1.0.1`](https://github.com/remix-run/remix/releases/tag/fs@1.0.1)
  - [`lazy-file@5.0.9`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.9)

## v1.0.1

### Patch Changes

- Prevent failed upload streams from partially overwriting existing files in `createFsFileStorage()` by staging content and metadata before replacement. The API and disk format are unchanged. Publication uses two separate renames, so it is not a transaction; see the [filesystem storage documentation](https://github.com/remix-run/remix/tree/main/packages/file-storage#replacement-writes) for failure behavior and filesystem requirements. ([#11909](https://github.com/remix-run/remix/pull/11909))

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fs@1.0.0`](https://github.com/remix-run/remix/releases/tag/fs@1.0.0)
  - [`lazy-file@5.0.8`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.8)

## v0.13.8

### Patch Changes

- Reduce filesystem storage write overhead in `set()` and `put()` (see #11859).

- Declare package modules as side-effect-free.

- Bumped `@remix-run/*` dependencies:
  - [`fs@0.4.7`](https://github.com/remix-run/remix/releases/tag/fs@0.4.7)
  - [`lazy-file@5.0.7`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.7)

## v0.13.7

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fs@0.4.6`](https://github.com/remix-run/remix/releases/tag/fs@0.4.6)
  - [`lazy-file@5.0.6`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.6)

## v0.13.6

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fs@0.4.5`](https://github.com/remix-run/remix/releases/tag/fs@0.4.5)
  - [`lazy-file@5.0.5`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.5)

## v0.13.5

### Patch Changes

- Add a `FileLike` alias and make `FileStorage` generic over the concrete `File` value returned by each backend. `createFsFileStorage()` now exposes `LazyFile` return types from `get()` and `put()` (see #11430).

  Filesystem storage now persists file sizes in metadata instead of deriving them separately when listing files with metadata.

- Bumped `@remix-run/*` dependencies:
  - [`fs@0.4.4`](https://github.com/remix-run/remix/releases/tag/fs@0.4.4)
  - [`lazy-file@5.0.4`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.4)

## v0.13.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fs@0.4.3`](https://github.com/remix-run/remix/releases/tag/fs@0.4.3)
  - [`lazy-file@5.0.3`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.3)

## v0.13.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fs@0.4.2`](https://github.com/remix-run/remix/releases/tag/fs@0.4.2)
  - [`lazy-file@5.0.2`](https://github.com/remix-run/remix/releases/tag/lazy-file@5.0.2)

## v0.13.2

### Patch Changes

- Changed `@remix-run/*` peer dependencies to regular dependencies

## v0.13.1

### Patch Changes

- Update `@remix-run/fs` peer dependency to use new `openLazyFile()` API

## v0.13.0 (2025-11-25)

- BREAKING CHANGE: `LocalFileStorage` class has been replaced with `createFsFileStorage(directory)`
- BREAKING CHANGE: `MemoryFileStorage` class has been replaced with `createMemoryFileStorage()`

  ```ts
  // before
  import { LocalFileStorage } from '@remix-run/file-storage/local'
  import { MemoryFileStorage } from '@remix-run/file-storage/memory'
  let fsStorage = new LocalFileStorage('./files')
  let memoryStorage = new MemoryFileStorage()

  // after
  import { createFsFileStorage } from '@remix-run/file-storage/fs'
  import { createMemoryFileStorage } from '@remix-run/file-storage/memory'
  let fsStorage = createFsFileStorage('./files')
  let memoryStorage = createMemoryFileStorage()
  ```

## v0.12.0 (2025-11-20)

- Add `@remix-run/fs` as a peer dependency. This package now imports from `@remix-run/fs` instead of `@remix-run/lazy-file/fs`.

## v0.11.0 (2025-11-05)

- Move `@remix-run/lazy-file` to `peerDependencies`
- Build using `tsc` instead of `esbuild`. This means modules in the `dist` directory now mirror the layout of modules in the `src` directory.

## v0.10.0 (2025-10-22)

- BREAKING CHANGE: Removed CommonJS build. This package is now ESM-only. If you need to use this package in a CommonJS project, you will need to use dynamic `import()`.

## v0.9.0 (2025-07-25)

- Remove hash directories when they are empty in `LocalFileStorage`

## v0.8.0 (2025-07-21)

- Renamed package from `@mjackson/file-storage` to `@remix-run/file-storage`

## v0.7.0 (2025-06-10)

- Add `/src` to npm package, so "go to definition" goes to the actual source
- Use one set of types for all built files, instead of separate types for ESM and CJS
- Build using esbuild directly instead of tsup

## v0.6.1 (2025-02-06)

- Fix regression when using `LocalFileStorage` together with `form-data-parser` (see #53)

## v0.6.0 (2025-02-04)

- BREAKING CHANGE: `LocalFileStorage` now uses 2 characters for shard directory names instead of 8.
- Buffer contents of files stored in `MemoryFileStorage`.
- Add `storage.list(options)` for listing files in storage.

The following `options` are available:

- `cursor`: An opaque string that allows you to paginate over the keys in storage
- `includeMetadata`: If `true`, include file metadata in the result
- `limit`: The maximum number of files to return
- `prefix`: Only return keys that start with this string

For example, to list all files under keys that start with `user123/`:

```ts
let result = await storage.list({ prefix: 'user123/' })
console.log(result.files)
// [
//   { key: "user123/..." },
//   { key: "user123/..." },
//   ...
// ]
```

`result.files` will be an array of `{ key: string }` objects. To include metadata about each file, use `includeMetadata: true`.

```ts
let result = await storage.list({ prefix: 'user123/', includeMetadata: true })
console.log(result.files)
// [
//   {
//     key: "user123/...",
//     lastModified: 1737955705270,
//     name: "hello.txt",
//     size: 16,
//     type: "text/plain"
//   },
//   ...
// ]
```

Pagination is done via an opaque `cursor` property in the list result object. If it is not `undefined`, there are more files to list. You can list them by passing the `cursor` back in the `options` object on the next call. For example, to list all items in storage, you could do something like this:

```ts
let result = await storage.list()
console.log(result.files)

while (result.cursor !== undefined) {
  result = await storage.list({ cursor: result.cursor })
  console.log(result.files)
}
```

Use the `limit` option to limit how many results you get back in the `files` array.

## v0.5.0 (2025-01-25)

- Add `storage.put(key, file)` method as a convenience around `storage.set(key, file)` + `storage.get(key)`, which is a very common pattern when you need immediate access to the file you just put in storage

```ts
// before
await storage.set(key, file)
let newFile = await storage.get(key)!

// after
let newFile = await storage.put(key, file)
```

## v0.4.1 (2025-01-10)

- Fix missing types for `file-storage/local` in npm package

## v0.4.0 (2025-01-08)

- Fixes race conditions with concurrent calls to `set`
- Shards storage directories for more scalable file systems

## v0.3.0 (2024-11-14)

- Added CommonJS build
- Upgrade to lazy-file@3.1.0

## v0.2.1 (2024-09-04)

- Automatically clean up old files in `LocalFileStorage` when new files are stored with the same key

## v0.2.0 (2024-08-26)

- Moved `LocalFileStorage` to `file-storage/local` export
- Moved `MemoryFileStorage` to `file-storage/memory` export

## v0.1.0 (2024-08-24)

- Initial release
