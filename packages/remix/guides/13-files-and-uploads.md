---
title: Files and Uploads
description: How Remix serves static files as-is, accepts bounded multipart uploads, stores files, and returns HTTP file responses.
---

This guide covers serving static files unchanged from `public/`, accepting bounded multipart uploads, storing uploaded files on disk or in object storage, and sending them back with proper HTTP caching and range support. For browser TypeScript, CSS, and import maps compiled on demand under `app/**/public/**`, see [Assets](../src/assets/README.md).

## Serve files as-is with staticFiles()

Files that never change between your source and the browser, such as `favicon.svg` or `robots.txt`, belong in the root `public/` directory. Serve them with `staticFiles()` from [`remix/middleware/static`](../src/static-middleware/README.md) near the front of the router middleware:

```ts filename=app/router.ts
import { render } from "remix/middleware/render";
import { staticFiles } from "remix/middleware/static";
import { createRouter } from "remix/router";

import { assets } from "./assets.ts";

export const router = createRouter({
  middleware: [staticFiles("./public", { index: false }), render({ assets })],
});
```

A request for `/favicon.svg` returns `public/favicon.svg` with a `Content-Type`, an ETag, and support for conditional and range requests. `staticFiles()` only answers `GET` and `HEAD` requests, and when no file matches, the request falls through to the rest of the router. Set `index: false` when `/` should reach your home route instead of looking for `public/index.html`.

The other options control which files are visible and how they're cached:

```ts
staticFiles("./public", {
  index: false,
  cacheControl: "public, max-age=3600",
  filter: (path) => !path.split("/").some((segment) => segment.startsWith(".")),
});
```

`filter` receives the requested path relative to the directory, so this one hides dotfiles. `cacheControl`, `etag`, and `lastModified` are the same options [`createFileResponse()` accepts](#send-stored-and-on-disk-files). To serve more than one directory, add another `staticFiles()` call with its own options.

In front of your routes, `staticFiles()` checks the filesystem for every `GET` and `HEAD` request, pages included. A `filter` can skip that check for paths that can't be files, such as anything outside the directory's top-level entries:

```ts
import { readdirSync } from "node:fs";

let publicEntries = new Set(readdirSync("./public"));

staticFiles("./public", {
  index: false,
  filter: (path) => publicEntries.has(path.split("/", 1)[0]),
});
```

Top-level files and folders added to `public/` after the server starts aren't served until it restarts.

## Accept file uploads

An HTML form uploads files when it uses `encType="multipart/form-data"` and contains a file input:

```tsx filename=app/actions/albums/edit-cover/page.tsx
<form
  action={routes.albums.editCover.action.href({ albumId: album.id })}
  method="post"
  encType="multipart/form-data"
>
  <label>
    Cover image
    <input type="file" name="cover" accept="image/png, image/jpeg" required />
  </label>
  <button type="submit">Upload cover</button>
</form>
```

`accept` filters the browser's file picker. It's a convenience for the user, not validation, since any client can send any file.

On the server, `formData()` from [`remix/middleware/form-data`](../src/form-data-middleware/README.md) parses the multipart body. Without options, it keeps each uploaded file in memory as a `File` in `context.formData`. Pass an `uploadHandler` to check each file as it's parsed. It returns the value to put in the form, or nothing to leave the file out:

```ts filename=app/actions/albums/edit-cover/upload.ts
import type { FileUpload } from "remix/form-data-parser";

export class InvalidCoverError extends Error {}

const signatures = [
  { type: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47] },
  { type: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
];

export async function uploadCover(upload: FileUpload) {
  if (upload.fieldName !== "cover" || upload.name === "") return;

  let head = new Uint8Array(await upload.slice(0, 4).arrayBuffer());
  let match = signatures.find((signature) =>
    signature.bytes.every((byte, index) => head[index] === byte),
  );

  if (match === undefined) {
    throw new InvalidCoverError("Cover images must be PNG or JPEG files");
  }

  return new File([upload], upload.name, { type: match.type });
}
```

This handler:

- Ignores fields it doesn't expect and empty file inputs. Returning nothing leaves the field out of the form.
- Checks the file's leading bytes instead of trusting the submitted `type` or file name extension, and returns the file with the media type it detected. Treat signature checks as a fast preliminary filter rather than full image decoding and validation.

Mount `formData()` on the router with your `uploadHandler` and size limits. `formData()` skips `GET`, `HEAD`, and non-form requests automatically:

```ts filename=app/router.ts
import { formData } from "remix/middleware/form-data";
import { createRouter } from "remix/router";

import { uploadCover } from "./actions/albums/edit-cover/upload.ts";
import { uploadErrors } from "./actions/albums/edit-cover/upload-errors.ts";

export const router = createRouter({
  middleware: [
    uploadErrors,
    formData({
      uploadHandler: uploadCover,
      maxFiles: 1,
      maxFileSize: 5 * 1024 * 1024,
    }),
  ],
});
```

If an app needs different upload handlers or size limits per route, or needs route-specific authorization checks to run before multipart parsing, omit router-level `formData()` and attach `formData()` as [action middleware](/routing-and-controllers/#controllers-and-actions) instead. When `formData()` is mounted on the router, it parses the body first and later `formData()` middleware is skipped because `context.formData` is already populated.

### Limit upload size

The parser enforces limits while it reads the body, so an oversized request fails before it's fully read:

| Option          | Default                             | Limits                                         |
| --------------- | ----------------------------------- | ---------------------------------------------- |
| `maxFileSize`   | 2 MiB                               | The size of each file                          |
| `maxFiles`      | 20                                  | The number of files                            |
| `maxParts`      | 1000                                | The number of fields and files combined        |
| `maxTotalSize`  | `maxFiles * maxFileSize` plus 1 MiB | The size of the whole body                     |
| `maxHeaderSize` | 8 KiB                               | The headers of each part in the multipart body |

The 2 MiB default for `maxFileSize` is lower than most photos, so raise it when your app accepts larger uploads.

The stable parser reads each file into memory before calling `uploadHandler`, so `maxFileSize` also bounds how much memory one file can use.

When a limit is exceeded, `formData()` throws one of the error classes from [`remix/form-data-parser`](../src/form-data-parser/README.md). Middleware placed before it can turn those errors into responses:

```ts filename=app/actions/albums/edit-cover/upload-errors.ts
import {
  MaxFileSizeExceededError,
  MaxFilesExceededError,
  MaxHeaderSizeExceededError,
  MaxPartsExceededError,
  MaxTotalSizeExceededError,
} from "remix/form-data-parser";
import type { Middleware } from "remix/router";

import { InvalidCoverError } from "./upload.ts";

export const uploadErrors: Middleware = async (context, next) => {
  try {
    return await next();
  } catch (error) {
    if (error instanceof MaxFileSizeExceededError || error instanceof MaxTotalSizeExceededError) {
      return new Response("Cover images must be 5 MB or smaller", { status: 413 });
    }

    if (
      error instanceof MaxFilesExceededError ||
      error instanceof MaxPartsExceededError ||
      error instanceof MaxHeaderSizeExceededError
    ) {
      return new Response("Upload one cover image", { status: 400 });
    }

    if (error instanceof InvalidCoverError) {
      return new Response(error.message, { status: 415 });
    }

    throw error;
  }
};
```

Errors thrown by your `uploadHandler`, like `InvalidCoverError`, reach this middleware unchanged. Anything else is rethrown so the router's normal error handling applies. In a real form, you'll usually [re-render the form with the error](/forms-and-mutations/#return-validation-failures-with-the-form) instead of returning plain text.

### Stream large uploads

To accept files larger than you want to hold in memory, try `formData()` from [`remix/middleware/form-data/future`](../src/form-data-middleware/README.md). It takes the same options, but each upload streams from the request body into your `uploadHandler`:

```ts
import type { FileUpload } from "remix/form-data-parser/future";
import { formData } from "remix/middleware/form-data/future";

import { trackStorage } from "../../../storage.ts";

async function uploadTrack(upload: FileUpload) {
  let key = crypto.randomUUID();
  await trackStorage.set(key, upload);
  return key;
}

let parseTracks = formData({ uploadHandler: uploadTrack, maxFileSize: 500 * 1024 * 1024 });
```

Paired with a storage backend that streams, such as the filesystem or S3 backends, a large upload goes from the request to storage without being buffered. The future `FileUpload` can only be read once, inside the handler, and doesn't support `slice()`, so check file contents after storing them and remove files that fail. The returned key reaches your action as a string, which a client could also send as a plain text field, so only accept keys this request stored. Future entrypoints aren't stable and may change in any release.

### Parse multipart and tar streams directly

`formData()` covers HTML form uploads. For other multipart formats, or when you need to process each part yourself, use [`remix/multipart-parser`](../src/multipart-parser/README.md) directly, keeping its header, part, and size limits in place. To read uploaded tar archives as streams, use [`remix/tar-parser`](../src/tar-parser/README.md).

## Validate uploads

The upload handler runs while the body is being parsed, which means each file is stored before your action runs and before later fields in the form have been read. Plan validation around that order:

- **Reject unauthorized requests before storing files.** Place [`remix/middleware/cop`](../src/cop-middleware/README.md) before `formData()` to reject cross-origin form posts before they reach the parser, and put authentication such as `requireAuth()` from [`remix/middleware/auth`](../src/auth-middleware/README.md) and any permission check before any code that writes to storage. If your `uploadHandler` writes files directly while parsing, gate `formData()` behind auth middleware too.
- **Store files in the action, after validation.** Validate the file with `f.file()` from [`remix/data-schema/form-data`](../src/data-schema/README.md), then store it under a key the server generates. If the handler stored files and returned their keys instead, a client could send any key as an ordinary text field, and the action couldn't tell the difference.
- **Treat the submitted name and type as untrusted.** Never use a file name as a path or join it to a directory, and don't derive the stored extension or media type from it.
- **Clean up after later failures.** If saving fails after a file is stored, remove it.

The handler for the cover upload puts those rules together:

```tsx filename=app/actions/albums/edit-cover/controller.tsx
import * as s from "remix/data-schema";
import * as f from "remix/data-schema/form-data";
import { requireAuth } from "remix/middleware/auth";
import { redirect } from "remix/response/redirect";
import { createController } from "remix/router";

import { routes } from "../../../routes.ts";
import { coverStorage } from "../../../storage.ts";
import { updateAlbum } from "../data.ts";
import { requireAlbumEditor } from "../permissions.ts";

const coverForm = f.object({
  cover: f.file(s.instanceof_(File)),
});

export default createController(routes.albums.editCover, {
  middleware: [requireAuth(), requireAlbumEditor()],
  actions: {
    index(context) {
      // render the upload form
    },
    async action({ formData, params }) {
      let result = s.parseSafe(coverForm, formData);

      if (!result.success) {
        return new Response("Choose a cover image", { status: 400 });
      }

      let coverKey = crypto.randomUUID();
      await coverStorage.set(coverKey, result.value.cover);

      let album;
      try {
        album = await updateAlbum(params.albumId, { coverKey });
      } catch (error) {
        await coverStorage.remove(coverKey);
        throw error;
      }

      if (album === undefined) {
        await coverStorage.remove(coverKey);
        return new Response("Album not found", { status: 404 });
      }

      return redirect(routes.albums.show.href({ albumId: album.id }), 303);
    },
  },
});
```

`requireAuth()` needs [`auth()` earlier in the router middleware](/auth-sessions-security/#request-auth-schemes). `requireAlbumEditor()` stands for your own middleware that checks the signed-in user may edit `params.albumId`. When an album already has a cover, remove the previous key after saving the new one so replaced files don't accumulate.

## Store files

[`remix/file-storage`](../src/file-storage/README.md) defines one `FileStorage` interface for keeping `File` objects under string keys, with interchangeable backends:

```ts filename=app/storage.ts
import { createFsFileStorage } from "remix/file-storage/fs";

export const coverStorage = createFsFileStorage("./storage/covers");
```

The interface works like a `Map` of files:

- `set(key, file)` stores a file, and `get(key)` returns it or `null`. Stored files keep their `name`, `type`, `size`, and `lastModified`.
- `has(key)` checks for a key, and `remove(key)` deletes it.
- `list({ prefix, limit, cursor, includeMetadata })` pages through keys, optionally with each file's metadata.
- `put(key, file)` stores a file and returns a new one backed by storage.

Choose a backend by where the app runs:

- [`remix/file-storage/memory`](../src/file-storage/README.md) keeps files in the process. Use it to [isolate upload tests](/testing/#isolate-stateful-app-tests).
- [`remix/file-storage/fs`](../src/file-storage/README.md) writes to a directory on one server. Give it a directory dedicated to that storage. Files from `get()` are lazy, so they stream from disk instead of loading into memory.
- [`remix/file-storage/s3`](../src/file-storage-s3/README.md) stores files in AWS S3 or an S3-compatible service. Use it when the app runs on more than one server, since [every replica needs the same storage](/production/#process-safe-storage).

Because every backend implements the same interface, upload actions and file routes don't change when the backend does.

### Store files in S3

```ts filename=app/storage.ts
import { createS3FileStorage } from "remix/file-storage/s3";

export const coverStorage = createS3FileStorage({
  accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  bucket: "album-covers",
  region: "us-east-1",
});
```

`set()` streams files to S3, using multipart uploads for files larger than one part, so a large file never has to fit in memory. `put()` uses the same upload but holds the whole file in memory to return it, so prefer `set()` for large files. For S3-compatible services such as MinIO or LocalStack, set `endpoint` and `forcePathStyle: true`.

Failed uploads are aborted so S3 doesn't keep their parts, but a process that exits mid-upload can't abort. Add a bucket lifecycle rule that removes incomplete multipart uploads.

## Send stored and on-disk files

`createFileResponse()` from [`remix/response/file`](../src/response/README.md) turns any `File` into a response with HTTP file semantics: `Content-Type` from the file's `type`, `Content-Length`, ETags, `Last-Modified`, conditional requests, `HEAD`, and byte ranges. It works the same whether the file came from storage or from disk. Ranges are only enabled for media types that aren't compressible by default, so [`remix/middleware/compression`](../src/compression-middleware/README.md) can still compress text while video and audio support seeking.

### Serve uploaded files

Stored files are served through a route of your own. `staticFiles()` can't serve a storage directory, because the filesystem backend stores files under hashed names rather than their keys. The route is also where you check who may see a file:

```tsx filename=app/actions/albums/controller.tsx
import { createFileResponse } from "remix/response/file";
import { createController } from "remix/router";

import { routes } from "../../routes.ts";
import { coverStorage } from "../../storage.ts";
import { getAlbum } from "./data.ts";

export default createController(routes.albums, {
  actions: {
    async cover({ params, request }) {
      let album = await getAlbum(params.albumId);
      let file = album?.coverKey ? await coverStorage.get(album.coverKey) : null;

      if (file == null) {
        return new Response("Cover not found", { status: 404 });
      }

      return createFileResponse(file, request, { cacheControl: "no-cache" });
    },
    // ...
  },
});
```

The cover URL, `/albums/thriller/cover`, stays the same when a new cover is uploaded, so `no-cache` makes browsers revalidate with the ETag. If the URL included the storage key instead, the response could be cached as immutable. Use `private` for files only the signed-in user should see, so shared caches don't store them.

> [!WARNING]
> Uploaded files are served with their stored media type plus `X-Content-Type-Options: nosniff`, which does not stop a browser from executing scripts inside an HTML or SVG file on your origin. Either validate file contents and allow only safe types, or serve uploads as downloads with `Content-Disposition: attachment`.

### Send files from disk

For files on the server's filesystem, open them with `openLazyFile()` from [`remix/fs`](../src/fs/README.md). The file is read lazily and streamed into the response:

```ts filename=app/actions/albums/controller.tsx
import { openLazyFile } from "remix/fs";
import { ContentDisposition } from "remix/headers";
import { createFileResponse } from "remix/response/file";

// inside an action:
let file = openLazyFile("./downloads/thriller-liner-notes.pdf");
let response = await createFileResponse(file, request);

response.headers.set(
  "Content-Disposition",
  new ContentDisposition({ type: "attachment", filename: "Thriller liner notes.pdf" }).toString(),
);

return response;
```

`openLazyFile()` detects the media type from the file extension. For extensions it doesn't know, register them with `defineMimeType()` from [`remix/mime`](../src/mime/README.md). `ContentDisposition` from [`remix/headers`](../src/headers/README.md) builds the header value. For file names that aren't plain ASCII, pass an RFC 8187 encoded `filenameSplat` alongside an ASCII `filename`.

Avoid reading large files into a native `File` or `ArrayBuffer` first. Lazy files stream, so memory use stays flat no matter how large the file is. Filesystem storage returns lazy files, but S3 storage's `get()` reads the whole object into memory.
