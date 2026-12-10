# `multipart-parser` CHANGELOG

This is the changelog for [`multipart-parser`](https://github.com/remix-run/remix/tree/main/packages/multipart-parser). It follows [semantic versioning](https://semver.org/).

## v1.1.3

### Patch Changes

- Speed up multipart boundary search on Bun, which now uses native `Buffer.indexOf` like Node.js, and on runtimes without a global `Buffer`, such as Deno, which now use a Knuth–Morris–Pratt search. Bun 1.4.3 is now the minimum supported Bun version. ([#12367](https://github.com/remix-run/remix/pull/12367))

- Reduce setup work for each multipart upload and speed up parsing when part headers span multiple chunks. Headers at the configured `maxHeaderSize` now parse consistently even when the header delimiter spans chunks. ([#12498](https://github.com/remix-run/remix/pull/12498))

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.1.2`](https://github.com/remix-run/remix/releases/tag/headers@1.1.2)

## v1.1.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.1.1`](https://github.com/remix-run/remix/releases/tag/headers@1.1.1)

## v1.1.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.1.0`](https://github.com/remix-run/remix/releases/tag/headers@1.1.0)

## v1.1.0

### Minor Changes

- Add a `@remix-run/multipart-parser/future` entrypoint with a streaming multipart parser. Future APIs are not stable and may change in any release, but they are a good indication of where this package will land in its next major release. ([#12030](https://github.com/remix-run/remix/pull/12030))

  `parseMultipartRequest()` and `parseMultipartStream()` from `/future` yield each `MultipartPart` as soon as its headers arrive, instead of after its content is buffered. Part content streams from the request body as you read it, so large files are never held in memory. Read each part once with `part.body`, `await part.bytes()`, `await part.text()`, or `for await...of`; content you skip is discarded when you continue to the next part. Breaking out of the loop early cancels the request body.

  ```ts
  import { parseMultipartRequest } from '@remix-run/multipart-parser/future'

  for await (let part of parseMultipartRequest(request)) {
    if (part.isFile) {
      await saveFile(part.filename, part.body)
    } else {
      console.log(part.name, await part.text())
    }
  }
  ```

  Because parts are yielded before their content is buffered, a large file is available to your code almost immediately, and memory stays flat no matter how big it is. Measured on Node.js 24.18 with an Apple M5 Pro, as the median of 7 runs that each use a fresh process, reading every part's content with `parseMultipartRequest()`:

  | Request                     | Total time (stable → future) | Time until the first file part is yielded | Peak memory growth   |
  | --------------------------- | ---------------------------- | ----------------------------------------- | -------------------- |
  | 1 × 100 MiB file            | 37.0 ms → 34.8 ms            | 36.9 ms → 0.2 ms                          | 100 MiB → 44 MiB     |
  | 5 × 20 MiB files            | 37.8 ms → 35.1 ms            | 8.4 ms → 0.2 ms                           | 59 MiB → 23 MiB      |
  | 10 fields and an 8 KiB file | 0.43 ms → 0.47 ms            | 0.41 ms → 0.39 ms                         | No measurable change |

  Compared to the stable entrypoint, `/future` drops the synchronous `parseMultipart()`, the `MultipartParser` class, and the `/node` entrypoint, and `MultipartPart` no longer has the `arrayBuffer`, `bytes`, `content`, `isText`, `size`, and `text` getters. The error classes are shared with the stable entrypoint, so `instanceof` checks work with either.

  If your app handles file uploads, please give `@remix-run/multipart-parser/future` a try and tell us how it goes in [GitHub Discussions](https://github.com/remix-run/remix/discussions). We'd especially like to hear about anything that breaks, behaves unexpectedly, or feels awkward, since that feedback will shape the next major release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.0.1`](https://github.com/remix-run/remix/releases/tag/headers@1.0.1)

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@1.0.0`](https://github.com/remix-run/remix/releases/tag/headers@1.0.0)

## v0.16.6

### Patch Changes

- Read multipart boundaries from the complete `boundary` parameter using `ContentType`, honoring quoted values and ignoring boundary-like text in other parameters. Accept an unterminated quoted boundary through the end of the header, matching Fetch's parameter parsing.

- Reject malformed multipart delimiter endings instead of interpreting body content as additional parts. Validate ordinary delimiter endings before yielding parts, including across stream chunks. Accept optional space/tab padding, closing delimiters at EOF, and empty multipart messages, and ignore epilogues after the closing CRLF (see #11901).

  `MultipartParser.write()` continues to yield every part, including the final part, and `finish()` validates completion without returning a value. Invalid closing suffixes are rejected even when the final part has already been delivered.

- Declare package modules as side-effect-free.

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.21.3`](https://github.com/remix-run/remix/releases/tag/headers@0.21.3)

## v0.16.5

### Patch Changes

- Recognize multipart media types case-insensitively in Web and Node request parsing while preserving boundary values.

- Allow RFC 2046 multipart preambles before the initial boundary while ignoring boundary-like text that does not begin a delimiter line (see #11759).

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.21.2`](https://github.com/remix-run/remix/releases/tag/headers@0.21.2)

## v0.16.4

### Patch Changes

- Limit boundaries to the 70-character maximum defined by RFC 2046, and update the non-Node runtime buffer search to handle longer patterns without stalling.

## v0.16.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.21.1`](https://github.com/remix-run/remix/releases/tag/headers@0.21.1)

## v0.16.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.21.0`](https://github.com/remix-run/remix/releases/tag/headers@0.21.0)

## v0.16.1

### Patch Changes

- Avoid using Web Encoding globals while importing the multipart parser and while scanning multipart syntax. Header and text decoding now creates the UTF-8 decoder lazily when decoded part fields are accessed.

- Bumped `@remix-run/*` dependencies:
  - [`headers@0.20.0`](https://github.com/remix-run/remix/releases/tag/headers@0.20.0)

## v0.16.0

### Minor Changes

- BREAKING CHANGE: `MultipartPart.headers` is now a plain decoded object keyed by lower-case header name instead of a native `Headers` instance. Access part headers with bracket notation like `part.headers['content-type']` instead of `part.headers.get('Content-Type')`.

  This lets multipart part headers preserve decoded UTF-8 field names and filenames that native `Headers` cannot store.

## v0.15.0

### Minor Changes

- BREAKING CHANGE: `parseMultipart()`, `parseMultipartStream()`, and `parseMultipartRequest()` now enforce finite default `maxParts` and `maxTotalSize` limits, and add `MaxPartsExceededError` and `MaxTotalSizeExceededError` for handling multipart envelope limit failures.

  Apps that intentionally accept large multipart requests may need to raise `maxParts` or `maxTotalSize` explicitly.

## v0.14.2

### Patch Changes

- Changed `@remix-run/*` peer dependencies to regular dependencies

## v0.14.1

### Patch Changes

- Update `@remix-run/headers` peer dependency to use the new header parsing methods.

## v0.14.0 (2025-11-26)

- Move `@remix-run/headers` to `peerDependencies`

## v0.13.0 (2025-11-04)

- Build using `tsc` instead of `esbuild`. This means modules in the `dist` directory now mirror the layout of modules in the `src` directory.

## v0.12.0 (2025-10-22)

- BREAKING CHANGE: Removed CommonJS build. This package is now ESM-only. If you need to use this package in a CommonJS project, you will need to use dynamic `import()`.

## v0.11.0 (2025-07-24)

- Renamed package from `@mjackson/multipart-parser` to `@remix-run/multipart-parser`

## v0.10.1 (2025-06-13)

- Add doc comments on custom error classes

## v0.10.0 (2025-06-13)

This release represents a major refactoring and simplification of this library from a `async`/promise-based architecture to a generator that suspends the parser as parts are found.

This is a reversion to the generator-based interface used before `v0.8` when I switched to a promise interface to get around deadlock issues with consuming part streams inside a `yield` suspension point. The deadlock occurred when trying to read `part.body` inside a `yield`, because the parser was suspended and wouldn't emit any more bytes to the stream while the consumer was waiting for the stream to complete.

With this release, I realized that instead of getting rid of the generator, which is actually a fantastic interface for a streaming parser, I should've gotten rid of the `part.body` stream instead and replaced it with a `part.content` property that contains all the content for that part. This gives us a better parser interface and also makes error handling simpler when e.g. the parser's `maxFileSize` is exceeded. This also makes the parser easier to use because you don't have to e.g. `await part.text()` anymore, and you have access to `part.size` up front.

- BREAKING CHANGE: `parseMultipart` and `parseMultipartRequest` are now generators that `yield` `MultipartPart` objects as they are parsed
- BREAKING CHANGE: `parseMultipart` no longer parses streams, use `parseMultipartStream` instead
- BREAKING CHANGE: `parser.parse()` is removed
- BREAKING CHANGE: `part.body`, `part.bodyUsed` are removed
- BREAKING CHANGE: `part.arrayBuffer`, `part.bytes`, `part.text` are now sync getters instead of `async` methods
- BREAKING CHANGE: Default `maxFileSize` is now 2MiB, same as PHP's default [`upload_max_filesize`](https://www.php.net/manual/en/ini.core.php#ini.upload-max-filesize)

New APIs:

- `parseMultipartStream(stream, options)` is a generator that parses a stream of data
- `parser.write(chunk)` and `parser.finish()` are low-level APIs for running the parser directly
- `part.content` is a `Uint8Array[]` of all content in that part
- `part.isText` is `true` if the part originates from a text field
- `part.size` is the total size of the content in bytes

If you're upgrading, check the README for current usage recommendations. Here's a high-level taste of the before/after of this release.

```ts
import { parseMultipartRequest } from '@remix-run/multipart-parser'

// before
await parseMultipartRequest(request, async (part) => {
  let buffer = await part.arrayBuffer()
  // ...
})

// after
for await (let part of parseMultipartRequest(request)) {
  let buffer = part.arrayBuffer
  // ...
}
```

## v0.9.0 (2025-06-10)

- Add `/src` to npm package, so "go to definition" goes to the actual source
- Use one set of types for all built files, instead of separate types for ESM and CJS
- Build using esbuild directly instead of tsup

## v0.8.2 (2025-02-04)

- Add `Promise<void>` to `MultipartPartHandler` return type

## v0.8.1 (2025-01-27)

- Fix bad publish that left a `workspace:^` version identifier in package.json

## v0.8.0 (2025-01-24)

This release improves error handling and simplifies some of the internals of the parser.

- BREAKING CHANGE: Change `parseMultipartRequest` and `parseMultipart` interfaces from `for await...of` to `await` + callback API.

```ts
import { parseMultipartRequest } from '@remix-run/multipart-parser'

// before
for await (let part of parseMultipartRequest(request)) {
  // ...
}

// after
await parseMultipartRequest(request, (part) => {
  // ...
})
```

This change greatly simplifies the implementation of `parseMultipartRequest`/`parseMultipart` and fixes a subtle bug that did not properly catch parse errors when `maxFileSize` was exceeded (see #28).

- Add `MaxHeaderSizeExceededError` and `MaxFileSizeExceededError` to make it easier to have finer-grained error handling.

```ts
import * as http from 'node:http'
import {
  MultipartParseError,
  MaxFileSizeExceededError,
  parseMultipartRequest,
} from '@remix-run/multipart-parser/node'

const tenMb = 10 * Math.pow(2, 20)

const server = http.createServer(async (req, res) => {
  try {
    await parseMultipartRequest(req, { maxFileSize: tenMb }, (part) => {
      // ...
    })
  } catch (error) {
    if (error instanceof MaxFileSizeExceededError) {
      res.writeHead(413)
      res.end(error.message)
    } else if (error instanceof MultipartParseError) {
      res.writeHead(400)
      res.end('Invalid multipart request')
    } else {
      console.error(error)
      res.writeHead(500)
      res.end('Internal Server Error')
    }
  }
})
```

## v0.7.3 (2025-01-24)

- Add support for environments that do not support `ReadableStream.prototype[Symbol.asyncIterator]` (i.e. Safari), see #46

## v0.7.2 (2024-12-12)

- Fix dependency on `headers` in package.json

## v0.7.1 (2024-12-07)

- Re-export everything from `multipart-parser/node`. If you're using `multipart-parser/node`, you should `import` everything from there. Don't import anything from `multipart-parser`.

- ## v0.7.0 (2024-11-14)

- Added CommonJS build

## v0.6.3 (2024-09-05)

- Moved to a new monorepo

## v0.6.2 (2024-08-19)

- Provide correct type for `part.arrayBuffer()`
- `part.isFile` now correctly detects `part.mediaType === 'application/octet-stream'`

## v0.6.1 (2024-08-18)

- More small performance improvements

## v0.6.0 (2024-08-17)

- BREAKING: Removed some low-level API (`parser.push()` and `parser.reset()`) that was duplicating higher-level API. Use `parser.parse()` instead.
- Added `parser.maxHeaderSize` and `parser.maxFileSize` properties
- Small performance improvements when parsing large files

## v0.5.0 (2024-08-15)

- Change default `maxFileSize` from 10 MB to `Infinity`
- Simplify internal buffer management and search, which leads to more consistent chunk flow when handling large file uploads

## v0.4.2 (2024-08-13)

- Fix bug where max file size exceeded error would crash Node.js servers (https://github.com/mjackson/multipart-parser/issues/8)

## v0.4.1 (2024-08-12)

- Add `type` keyword to `MultipartParserOptions` export for Deno (https://github.com/mjackson/multipart-parser/pull/11)

## v0.4.0 (2024-08-12)

- Switch dependency from `fetch-super-headers` to `@remix-run/headers`
- Use `for await...of` to iterate over `ReadableStream` internally. This will also cancel the stream when the loop exits from e.g. an error in a user-defined `part` handler.
