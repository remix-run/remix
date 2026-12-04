Other fixes and improvements:

- `compressResponse()` from `remix/response/compress` and the `compression()` middleware from `remix/middleware/compression` no longer buffer the entire compressed response in memory when the client reads slowly.
- `detectMimeType()` and `detectContentType()` from `remix/mime` no longer throw for extensions that match inherited object properties, such as `file.constructor`.
- `object()` and `record()` from `remix/data-schema` no longer omit keys that passed validation from their results, and exporting `object()` schemas without an explicit type annotation no longer fails TypeScript declaration emit (`TS2883` / `TS4023`).
- `LazyBlob` and `LazyFile` from `remix/lazy-file` can be read in supported browsers without native `ReadableStream` async iteration, including Chrome and Edge 123 and Safari 17.5.
- `createFetchProxy()` from `remix/fetch-proxy` removes connection-specific headers (including fields named by `Connection`) from upstream responses, and `remix/node-fetch-server` omits connection-specific headers on HTTP/2 responses while logging write failures and closing affected responses when an error response cannot be sent.
- `remix/multipart-parser` speeds up boundary search on Bun and runtimes without `Buffer`, reduces per-upload setup work, speeds up parsing when part headers span multiple chunks, and handles headers at `maxHeaderSize` consistently across chunk boundaries.
