import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import type { FileStorage } from '@remix-run/file-storage'

import { createS3FileStorage, type S3FileStorageOptions } from './s3.ts'

// Compile-time API contract check. This expression is never executed, but TypeScript will fail
// this file if the S3 backend stops advertising native File return values through FileStorage.
null as unknown as ReturnType<typeof createS3FileStorage> satisfies FileStorage<File>

const BUCKET = 'test-bucket'
const ENDPOINT = 'https://s3.us-east-1.amazonaws.com'
const PART_SIZE = 5 * 1024 * 1024

type StoredObject = {
  body: ArrayBuffer
  contentType: string
  metadata: Record<string, string>
  updatedAt: number
}

function createStorage(
  overrides: Partial<S3FileStorageOptions> = {},
): ReturnType<typeof createS3FileStorage> {
  return createS3FileStorage({
    accessKeyId: 'test',
    secretAccessKey: 'test',
    bucket: BUCKET,
    endpoint: ENDPOINT,
    region: 'us-east-1',
    fetch: createMockS3Fetch(),
    ...overrides,
  })
}

describe('s3 file storage', () => {
  it('stores, retrieves, and removes files', async () => {
    let storage = createStorage()
    let lastModified = 1_700_000_000_000
    let file = new File(['Hello, world!'], 'résumé (1).txt', {
      type: 'text/plain',
      lastModified,
    })

    await storage.set('hello', file)

    assert.equal(await storage.has('hello'), true)

    let retrieved = await storage.get('hello')
    assert.ok(retrieved)
    assert.equal(retrieved.name, 'résumé (1).txt')
    assert.equal(retrieved.type, file.type)
    assert.equal(retrieved.lastModified, lastModified)
    assert.equal(retrieved.size, 13)
    assert.equal(await retrieved.text(), 'Hello, world!')

    let copySource = new File(['Copied!'], 'copy.txt', { type: 'text/plain', lastModified })
    let putFile = await storage.put('copied', copySource)
    assert.equal(putFile.name, 'copy.txt')
    assert.equal(putFile.type, copySource.type)
    assert.equal(putFile.lastModified, lastModified)
    assert.equal(await putFile.text(), 'Copied!')
    assert.equal(await (await storage.get('copied'))?.text(), 'Copied!')

    await storage.remove('hello')
    assert.equal(await storage.has('hello'), false)
    assert.equal(await storage.get('hello'), null)

    // Removing a missing key is a no-op.
    await storage.remove('hello')
  })

  it('lists files with metadata and falls back when custom object metadata is absent', async () => {
    let updatedAt = Date.UTC(2025, 0, 15, 12, 0, 0)
    let objects = new Map<string, StoredObject>([
      [
        `${BUCKET}:dir/report.csv`,
        {
          body: new TextEncoder().encode('a,b\n1,2').buffer,
          contentType: 'text/csv',
          metadata: {},
          updatedAt,
        },
      ],
    ])
    let headMissing = false
    let storage = createStorage({
      fetch: createMockS3Fetch({
        objects,
        onRequest(request) {
          if (headMissing && request.method === 'HEAD') {
            return createErrorResponse(404, 'NoSuchKey', 'The specified key does not exist')
          }
        },
      }),
    })

    let lastModified = 1_700_000_000_000
    let helloFile = new File(['Hello, world!'], 'résumé.txt', { type: 'text/plain', lastModified })
    await storage.set('hello', helloFile)

    let retrieved = await storage.get('dir/report.csv')
    assert.ok(retrieved)
    assert.equal(retrieved.name, 'report.csv')
    assert.equal(retrieved.type, 'text/csv')
    assert.equal(retrieved.lastModified, updatedAt)
    assert.equal(await retrieved.text(), 'a,b\n1,2')

    let listed = await storage.list({ includeMetadata: true })
    assert.equal(listed.cursor, undefined)
    assert.deepEqual(listed.files, [
      {
        key: 'dir/report.csv',
        name: 'report.csv',
        type: 'text/csv',
        lastModified: updatedAt,
        size: 7,
      },
      {
        key: 'hello',
        name: 'résumé.txt',
        type: helloFile.type,
        lastModified,
        size: 13,
      },
    ])

    // If an object disappears between LIST and HEAD, fall back to the listing entry.
    headMissing = true
    let listedAfterDelete = await storage.list({ includeMetadata: true, prefix: 'dir/' })
    assert.deepEqual(listedAfterDelete.files, [
      {
        key: 'dir/report.csv',
        name: 'report.csv',
        type: '',
        lastModified: updatedAt,
        size: 7,
      },
    ])
  })

  it('lists files with pagination and prefix filtering', async () => {
    let requests: string[] = []
    let storage = createStorage({ fetch: createMockS3Fetch({ requests }) })
    let allKeys = ['a', 'b', 'b/a & c.txt', 'c', 'd']

    await Promise.all(
      allKeys.map((key) =>
        storage.set(key, new File([`Hello ${key}!`], `${key}.txt`, { type: 'text/plain' })),
      ),
    )

    requests.length = 0
    assert.deepEqual(await storage.list({ limit: 0 }), { files: [] })
    assert.deepEqual(await storage.list({ limit: -1 }), { files: [] })
    assert.equal(requests.length, 0)

    let all = await storage.list()
    assert.equal(all.cursor, undefined)
    assert.deepEqual(
      all.files.map((file) => file.key),
      allKeys,
    )

    let page1 = await storage.list({ limit: 2 })
    assert.notEqual(page1.cursor, undefined)
    assert.deepEqual(
      page1.files.map((file) => file.key),
      ['a', 'b'],
    )

    let page2 = await storage.list({ cursor: page1.cursor })
    assert.equal(page2.cursor, undefined)
    assert.deepEqual(
      [...page1.files, ...page2.files].map((file) => file.key),
      allKeys,
    )

    let prefixed = await storage.list({ prefix: 'b' })
    assert.equal(prefixed.cursor, undefined)
    assert.deepEqual(
      prefixed.files.map((file) => file.key),
      ['b', 'b/a & c.txt'],
    )
  })

  it('builds path-style and virtual-host style URLs and forwards sessionToken', async () => {
    let seenUrls: string[] = []
    let seenSessionToken: string | null = null
    let mockFetch = createMockS3Fetch({
      onRequest(request) {
        seenUrls.push(request.url)
        seenSessionToken = request.headers.get('X-Amz-Security-Token')
        return undefined
      },
    })

    // Default AWS endpoint (no custom endpoint) uses virtual-host style.
    let awsStorage = createStorage({
      endpoint: undefined,
      sessionToken: 'temp-token',
      fetch: mockFetch,
    })
    await awsStorage.set('dir/hello.txt', new File(['hi'], 'hello.txt'))
    await awsStorage.list()
    assert.equal(seenUrls[0], 'https://test-bucket.s3.us-east-1.amazonaws.com/dir/hello.txt')
    assert.equal(
      new URL(seenUrls[1]!).origin + new URL(seenUrls[1]!).pathname,
      'https://test-bucket.s3.us-east-1.amazonaws.com/',
    )
    assert.equal(seenSessionToken, 'temp-token')

    // Custom endpoint defaults to path-style and preserves base path.
    seenUrls.length = 0
    let customPathStorage = createStorage({
      endpoint: 'https://s3.example.com/custom/',
      fetch: createMockS3Fetch({
        basePath: '/custom',
        onRequest(request) {
          seenUrls.push(request.url)
          return undefined
        },
      }),
    })
    await customPathStorage.set('dir/hello.txt', new File(['hi'], 'hello.txt'))
    assert.equal(seenUrls[0], 'https://s3.example.com/custom/test-bucket/dir/hello.txt')

    // Explicit forcePathStyle: false on custom endpoint uses virtual-host style with base path.
    seenUrls.length = 0
    let customVhostStorage = createStorage({
      endpoint: 'https://s3.example.com/custom/',
      forcePathStyle: false,
      fetch: createMockS3Fetch({
        basePath: '/custom',
        onRequest(request) {
          seenUrls.push(request.url)
          return undefined
        },
      }),
    })
    await customVhostStorage.set('dir/hello.txt', new File(['hi'], 'hello.txt'))
    assert.equal(seenUrls[0], 'https://test-bucket.s3.example.com/custom/dir/hello.txt')
    assert.equal(await (await customVhostStorage.get('dir/hello.txt'))?.text(), 'hi')
  })

  it('rejects empty keys and period-only key segments without sending requests', async () => {
    let requestCount = 0
    let countingFetch: typeof globalThis.fetch = async () => {
      requestCount++
      return new Response(null, { status: 204 })
    }
    let pathStyle = createStorage({ fetch: countingFetch })
    let vhostStyle = createStorage({ forcePathStyle: false, fetch: countingFetch })

    await assert.rejects(async () => pathStyle.remove(''), TypeError)
    await assert.rejects(async () => vhostStyle.remove(''), /keys must not be empty/)
    await assert.rejects(
      async () => pathStyle.has('a/b/../../../c/d.txt'),
      /period-only path segments are not supported/,
    )
    await assert.rejects(
      async () => pathStyle.has('a/b/./c.txt'),
      /period-only path segments are not supported/,
    )
    await assert.rejects(
      async () => vhostStyle.has('a/b/../../c/d.txt'),
      /period-only path segments are not supported/,
    )
    assert.equal(requestCount, 0)
  })

  it('supports non-period-only key segments', async () => {
    let storage = createStorage()
    let keys = [
      'folder/.hidden/file.txt',
      'folder/..backup/file.txt',
      'folder//file.txt',
      'folder/%2e%2e/file.txt',
      'folder/back\\slash.txt',
      'folder/control\u0001.txt',
    ]

    for (let key of keys) {
      await storage.set(key, new File([`content:${key}`], 'hello.txt'))
    }

    // Verify folder//file.txt does not collide with folder/file.txt.
    assert.equal(await storage.has('folder/file.txt'), false)

    for (let key of keys) {
      assert.equal(await storage.has(key), true)
      assert.equal(await (await storage.get(key))?.text(), `content:${key}`)
    }
  })

  it('surfaces S3 XML error messages for non-404 failures', async () => {
    let storage = createStorage({
      fetch: async () => createErrorResponse(403, 'AccessDenied', 'Access Denied'),
    })

    await assert.rejects(async () => storage.get('secret'), /GET "secret": 403 .*\(Access Denied\)/)
    await assert.rejects(
      async () => storage.has('secret'),
      /HEAD "secret": 403 .*\(Access Denied\)/,
    )
    await assert.rejects(
      async () => storage.remove('secret'),
      /DELETE "secret": 403 .*\(Access Denied\)/,
    )
    await assert.rejects(async () => storage.list(), /LIST: 403 .*\(Access Denied\)/)
  })

  it('stores a file larger than one part with a multipart upload', async () => {
    let requests: string[] = []
    let partSizes = new Map<number, number>()
    let storage = createStorage({
      partSize: PART_SIZE,
      fetch: createMockS3Fetch({
        requests,
        async onRequest(request, url) {
          if (request.method === 'PUT' && url.searchParams.has('partNumber')) {
            let partNumber = Number(url.searchParams.get('partNumber'))
            partSizes.set(partNumber, (await request.clone().arrayBuffer()).byteLength)
          }
          return undefined
        },
      }),
    })
    let lastModified = 1_700_000_000_000
    // Non-divisor chunk size exercises splitting a single stream chunk across part boundaries.
    let { file } = createStreamingFile(2 * PART_SIZE + 1234, 100_000, {
      name: 'video.mp4',
      type: 'video/mp4',
      lastModified,
    })

    await storage.set('video', file)

    assert.equal(requests[0], 'POST ?uploads')
    assert.equal(requests.at(-1), 'POST ?uploadId=upload-1')
    // Concurrent parts can finish signing in any order before reaching fetch.
    assert.deepEqual(requests.slice(1, -1).sort(), [
      'PUT ?partNumber=1&uploadId=upload-1',
      'PUT ?partNumber=2&uploadId=upload-1',
      'PUT ?partNumber=3&uploadId=upload-1',
    ])
    assert.deepEqual(
      [partSizes.get(1), partSizes.get(2), partSizes.get(3)],
      [PART_SIZE, PART_SIZE, 1234],
    )

    let retrieved = await storage.get('video')
    assert.ok(retrieved)
    assert.equal(retrieved.name, 'video.mp4')
    assert.equal(retrieved.type, 'video/mp4')
    assert.equal(retrieved.lastModified, lastModified)
    assertExpectedBytes(await retrieved.bytes(), 2 * PART_SIZE + 1234)
  })

  it('stores empty and single-part files with a single PUT', async () => {
    let requests: string[] = []
    let storage = createStorage({
      partSize: PART_SIZE,
      fetch: createMockS3Fetch({ requests }),
    })

    await storage.set('empty', new File([], 'empty.txt', { type: 'text/plain' }))
    assert.deepEqual(requests, ['PUT'])
    let empty = await storage.get('empty')
    assert.ok(empty)
    assert.equal(empty.name, 'empty.txt')
    assert.equal(empty.size, 0)

    requests.length = 0
    let { file } = createStreamingFile(PART_SIZE, 64 * 1024)
    await storage.set('exact', file)
    assert.deepEqual(requests, ['PUT'])
    let exact = await storage.get('exact')
    assert.ok(exact)
    assertExpectedBytes(await exact.bytes(), PART_SIZE)
  })

  it('reads in-memory files with slice() instead of stream()', async (t) => {
    let requests: string[] = []
    let storage = createStorage({
      partSize: PART_SIZE,
      fetch: createMockS3Fetch({ requests }),
    })
    let size = 2 * PART_SIZE + 10
    let file = new File([expectedBytesBuffer(size)], 'a.bin')
    t.mock.method(file, 'stream', () => {
      throw new Error('stream() should not be called on a Blob')
    })

    await storage.set('a', file)

    assert.equal(requests.length, 5)
    let retrieved = await storage.get('a')
    assert.ok(retrieved)
    assertExpectedBytes(await retrieved.bytes(), size)
  })

  it('holds at most two parts in memory during a multipart upload', async () => {
    let chunkSize = 64 * 1024
    let partCount = 6
    let { file, pulled } = createStreamingFile(partCount * PART_SIZE, chunkSize)
    let uploaded = 0
    let maxAhead = 0
    let partRequested = Array.from({ length: partCount + 1 }, () => Promise.withResolvers<void>())
    let storage = createStorage({
      partSize: PART_SIZE,
      fetch: createMockS3Fetch({
        async onRequest(request, url) {
          if (request.method !== 'PUT' || !url.searchParams.has('partNumber')) return
          maxAhead = Math.max(maxAhead, pulled() - uploaded)
          // Hold each part until the next one is requested, so reading gets every chance to run
          // ahead of uploading. Part requests can arrive in either order.
          let partNumber = Number(url.searchParams.get('partNumber'))
          partRequested[partNumber]!.resolve()
          if (partNumber < partCount) await partRequested[partNumber + 1]!.promise
          uploaded += PART_SIZE
          return undefined
        },
      }),
    })

    await storage.set('big', file)

    assert.ok(maxAhead <= 2 * PART_SIZE + chunkSize, `read ${maxAhead} bytes ahead of uploads`)
  })

  it('cancels stream without aborting when initiating multipart upload fails', async () => {
    let requests: string[] = []
    let { file, canceled } = createStreamingFile(2 * PART_SIZE + 1, 64 * 1024)
    let storage = createStorage({
      partSize: PART_SIZE,
      fetch: createMockS3Fetch({
        requests,
        onRequest(request, url) {
          if (request.method === 'POST' && url.searchParams.has('uploads')) {
            return new Response('<InitiateMultipartUploadResult></InitiateMultipartUploadResult>', {
              status: 200,
              headers: { 'Content-Type': 'application/xml' },
            })
          }
        },
      }),
    })

    await assert.rejects(
      async () => storage.set('big', file),
      /CreateMultipartUpload "big": missing UploadId/,
    )
    assert.deepEqual(requests, ['POST ?uploads'])
    assert.equal(canceled(), true)
  })

  it('aborts the multipart upload when a part fails to upload', async () => {
    let requests: string[] = []
    let uploads = new Map<string, MultipartUpload>()
    let { file, canceled } = createStreamingFile(3 * PART_SIZE + 1, 64 * 1024)
    let storage = createStorage({
      partSize: PART_SIZE,
      fetch: createMockS3Fetch({
        requests,
        uploads,
        onRequest(_request, url) {
          if (url.searchParams.get('partNumber') === '2') {
            return createErrorResponse(500, 'InternalError', 'Part upload failed')
          }
        },
      }),
    })

    await assert.rejects(
      async () => storage.set('big', file),
      /UploadPart 2 "big": 500 .*Part upload failed/,
    )

    assert.equal(requests.at(-1), 'DELETE ?uploadId=upload-1')
    assert.equal(uploads.size, 0)
    assert.equal(canceled(), true)
    assert.equal(await storage.has('big'), false)
  })

  it('aborts the multipart upload when a part response omits ETag and preserves the error if abort fails', async () => {
    let requests: string[] = []
    let { file, canceled } = createStreamingFile(2 * PART_SIZE + 1, 64 * 1024)
    let storage = createStorage({
      partSize: PART_SIZE,
      fetch: createMockS3Fetch({
        requests,
        onRequest(request, url) {
          if (url.searchParams.get('partNumber') === '1') {
            return new Response(null, { status: 200 })
          }
          if (request.method === 'DELETE' && url.searchParams.has('uploadId')) {
            throw new Error('Abort network error')
          }
        },
      }),
    })

    await assert.rejects(async () => storage.set('big', file), /UploadPart 1 "big": missing ETag/)
    assert.equal(requests.at(-1), 'DELETE ?uploadId=upload-1')
    assert.equal(canceled(), true)
  })

  it('aborts the multipart upload when the file stream errors', async () => {
    let requests: string[] = []
    let { file } = createStreamingFile(4 * PART_SIZE, 64 * 1024, {
      error: new Error('Client disconnected'),
    })
    let storage = createStorage({
      partSize: PART_SIZE,
      fetch: createMockS3Fetch({ requests }),
    })

    await assert.rejects(async () => storage.set('big', file), /Client disconnected/)

    assert.equal(requests.at(-1), 'DELETE ?uploadId=upload-1')
    assert.equal(await storage.has('big'), false)
  })

  it('aborts the multipart upload when S3 reports a failed completion in a 200 response', async () => {
    let requests: string[] = []
    let { file } = createStreamingFile(PART_SIZE + 1, 64 * 1024)
    let storage = createStorage({
      partSize: PART_SIZE,
      fetch: createMockS3Fetch({
        requests,
        onRequest(request, url) {
          if (request.method === 'POST' && url.searchParams.has('uploadId')) {
            return new Response(
              '<Error><Code>InternalError</Code><Message>We encountered an internal error</Message></Error>',
              { status: 200 },
            )
          }
        },
      }),
    })

    await assert.rejects(
      async () => storage.set('big', file),
      /CompleteMultipartUpload "big": We encountered an internal error/,
    )
    assert.equal(requests.at(-1), 'DELETE ?uploadId=upload-1')
  })

  it('returns a file with the stored contents from put() after a multipart upload', async () => {
    let storage = createStorage({ partSize: PART_SIZE })
    let lastModified = 1_700_000_000_000
    let { file } = createStreamingFile(PART_SIZE + 10, 64 * 1024, {
      name: 'a.bin',
      type: 'application/octet-stream',
      lastModified,
    })

    let stored = await storage.put('a', file)

    assert.equal(stored.name, 'a.bin')
    assert.equal(stored.type, 'application/octet-stream')
    assert.equal(stored.lastModified, lastModified)
    assert.equal(stored.size, PART_SIZE + 10)
    assertExpectedBytes(await stored.bytes(), PART_SIZE + 10)

    let retrieved = await storage.get('a')
    assert.ok(retrieved)
    assertExpectedBytes(await retrieved.bytes(), PART_SIZE + 10)
  })

  it('rejects invalid partSize values', () => {
    assert.throws(() => createStorage({ partSize: PART_SIZE - 1 }), RangeError)
    assert.throws(() => createStorage({ partSize: PART_SIZE + 0.5 }), RangeError)
    assert.throws(() => createStorage({ partSize: Number.NaN }), RangeError)
  })
})

type MultipartUpload = {
  objectKey: string
  contentType: string
  metadata: Record<string, string>
  parts: Map<number, { body: ArrayBuffer; etag: string }>
}

type MockS3Options = {
  basePath?: string
  requests?: string[]
  onRequest?: (request: Request, url: URL) => Response | undefined | Promise<Response | undefined>
  objects?: Map<string, StoredObject>
  uploads?: Map<string, MultipartUpload>
}

function createMockS3Fetch(options: MockS3Options = {}): typeof globalThis.fetch {
  let objects = options.objects ?? new Map<string, StoredObject>()
  let uploads = options.uploads ?? new Map<string, MultipartUpload>()
  let nextUploadId = 1

  return async function fetch(input, init) {
    let request = new Request(input, init)
    let url = new URL(request.url)
    let method = request.method.toUpperCase()
    let { bucket, key } = parseBucketAndKey(url, options.basePath)

    options.requests?.push(describeRequest(method, url))
    let override = await options.onRequest?.(request, url)
    if (override) return override

    if (bucket !== BUCKET) {
      return createErrorResponse(404, 'NoSuchBucket', 'The specified bucket does not exist')
    }

    if (method === 'GET' && key === '' && url.searchParams.get('list-type') === '2') {
      return listObjects(url, bucket, objects)
    }

    if (key === '') {
      return createErrorResponse(405, 'MethodNotAllowed', 'Method not allowed for bucket')
    }

    let objectKey = `${bucket}:${key}`

    if (method === 'POST' && url.searchParams.has('uploads')) {
      let uploadId = `upload-${nextUploadId++}`
      uploads.set(uploadId, {
        objectKey,
        contentType: request.headers.get('Content-Type') ?? '',
        metadata: readMetadataHeaders(request.headers),
        parts: new Map(),
      })

      return new Response(
        `<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`,
        { status: 200, headers: { 'Content-Type': 'application/xml' } },
      )
    }

    let uploadId = url.searchParams.get('uploadId')
    if (uploadId != null) {
      let upload = uploads.get(uploadId)
      if (upload == null || upload.objectKey !== objectKey) {
        return createErrorResponse(404, 'NoSuchUpload', 'The specified upload does not exist')
      }

      if (method === 'PUT') {
        let partNumber = Number(url.searchParams.get('partNumber'))
        let etag = `"etag-${partNumber}"`
        upload.parts.set(partNumber, { body: await request.arrayBuffer(), etag })
        return new Response(null, { status: 200, headers: { ETag: etag } })
      }

      if (method === 'POST') {
        let xml = await request.text()
        let submitted = Array.from(
          xml.matchAll(/<Part><PartNumber>(\d+)<\/PartNumber><ETag>([\s\S]*?)<\/ETag><\/Part>/g),
          (match) => ({ partNumber: Number(match[1]), etag: unescapeXml(match[2]!) }),
        )
        if (submitted.length !== upload.parts.size) {
          return createErrorResponse(400, 'InvalidPart', 'Part count mismatch')
        }
        let buffers: ArrayBuffer[] = []
        for (let [index, entry] of submitted.entries()) {
          let part = upload.parts.get(entry.partNumber)
          if (entry.partNumber !== index + 1 || part == null || part.etag !== entry.etag) {
            return createErrorResponse(400, 'InvalidPart', `Invalid part ${entry.partNumber}`)
          }
          buffers.push(part.body)
        }

        objects.set(objectKey, {
          body: await new Blob(buffers).arrayBuffer(),
          metadata: upload.metadata,
          contentType: upload.contentType,
          updatedAt: Date.now(),
        })
        uploads.delete(uploadId)

        return new Response('<CompleteMultipartUploadResult></CompleteMultipartUploadResult>', {
          status: 200,
          headers: { 'Content-Type': 'application/xml' },
        })
      }

      if (method === 'DELETE') {
        uploads.delete(uploadId)
        return new Response(null, { status: 204 })
      }
    }

    if (method === 'PUT') {
      let body = await request.arrayBuffer()

      objects.set(objectKey, {
        body,
        metadata: readMetadataHeaders(request.headers),
        contentType: request.headers.get('Content-Type') ?? '',
        updatedAt: Date.now(),
      })

      return new Response(null, { status: 200 })
    }

    let object = objects.get(objectKey)

    if (object == null) {
      return createErrorResponse(404, 'NoSuchKey', 'The specified key does not exist')
    }

    if (method === 'GET') {
      return createObjectResponse(object, false)
    }

    if (method === 'HEAD') {
      return createObjectResponse(object, true)
    }

    if (method === 'DELETE') {
      objects.delete(objectKey)
      return new Response(null, { status: 204 })
    }

    return createErrorResponse(405, 'MethodNotAllowed', 'Unsupported method')
  }
}

function readMetadataHeaders(headers: Headers): Record<string, string> {
  let metadata: Record<string, string> = {}

  headers.forEach((value, header) => {
    if (header.startsWith('x-amz-meta-')) {
      metadata[header] = value
    }
  })

  return metadata
}

// Describes a request like `PUT ?partNumber=2&uploadId=upload-1`, leaving out the key.
function describeRequest(method: string, url: URL): string {
  let params = Array.from(url.searchParams.keys())
    .filter((name) => name === 'uploads' || name === 'partNumber' || name === 'uploadId')
    .map((name) => (name === 'uploads' ? name : `${name}=${url.searchParams.get(name)}`))

  return params.length === 0 ? method : `${method} ?${params.join('&')}`
}

// Creates a file whose contents can only be streamed, like a file upload read straight from a
// request. Records how many bytes have been pulled from it.
function createStreamingFile(
  size: number,
  chunkSize: number,
  options: { name?: string; type?: string; lastModified?: number; error?: Error } = {},
): { file: File; pulled: () => number; canceled: () => boolean } {
  let pulled = 0
  let canceled = false
  let stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (options.error && pulled >= size / 2) {
          controller.error(options.error)
          return
        }
        if (pulled >= size) {
          controller.close()
          return
        }

        let length = Math.min(chunkSize, size - pulled)
        let chunk = new Uint8Array(length)
        for (let index = 0; index < length; index++) chunk[index] = (pulled + index) % 251
        pulled += length
        controller.enqueue(chunk)
      },
      cancel() {
        canceled = true
      },
    },
    { highWaterMark: 0 },
  )

  let file = {
    name: options.name ?? 'upload.bin',
    type: options.type ?? 'application/octet-stream',
    lastModified: options.lastModified ?? 1_700_000_000_000,
    get size(): number {
      throw new TypeError('size is not available until the file has been read')
    },
    stream: () => stream,
    arrayBuffer() {
      throw new TypeError('arrayBuffer() is not supported')
    },
    slice() {
      throw new TypeError('slice() is not supported')
    },
  }

  return { file: file as unknown as File, pulled: () => pulled, canceled: () => canceled }
}

function expectedBytesBuffer(size: number): Uint8Array<ArrayBuffer> {
  let bytes = new Uint8Array(size)
  for (let index = 0; index < size; index++) bytes[index] = index % 251
  return bytes
}

// Checks bytes from `createStreamingFile()` without a deep equality check, which is slow for
// multi-megabyte arrays on some runtimes.
function assertExpectedBytes(bytes: Uint8Array, size: number): void {
  assert.equal(bytes.length, size)
  for (let index = 0; index < size; index++) {
    if (bytes[index] !== index % 251) {
      assert.fail(`Unexpected byte ${bytes[index]} at index ${index}`)
    }
  }
}

function listObjects(url: URL, bucket: string, objects: Map<string, StoredObject>): Response {
  let prefix = url.searchParams.get('prefix') ?? ''
  let continuationToken = url.searchParams.get('continuation-token')
  let maxKeys = Number(url.searchParams.get('max-keys') ?? '1000')
  let safeMaxKeys = Number.isFinite(maxKeys) ? Math.max(0, maxKeys) : 1000
  let useUrlEncoding = url.searchParams.get('encoding-type') === 'url'

  let keys = Array.from(objects.keys())
    .filter((key) => key.startsWith(`${bucket}:`))
    .map((key) => key.slice(bucket.length + 1))
    .filter((key) => key.startsWith(prefix))
    .sort()

  let startIndex =
    continuationToken == null ? 0 : keys.findIndex((key) => key === continuationToken) + 1
  if (startIndex < 0) {
    startIndex = 0
  }

  let page = keys.slice(startIndex, startIndex + safeMaxKeys)
  let isTruncated = startIndex + safeMaxKeys < keys.length
  let nextContinuationToken = isTruncated ? page[page.length - 1] : undefined

  let contents = page
    .map((key) => {
      let object = objects.get(`${bucket}:${key}`)

      if (object == null) {
        return ''
      }

      let outputKey = useUrlEncoding ? encodeURIComponent(key) : key

      return [
        '<Contents>',
        `<Key>${escapeXml(outputKey)}</Key>`,
        `<LastModified>${new Date(object.updatedAt).toISOString()}</LastModified>`,
        `<Size>${object.body.byteLength}</Size>`,
        '</Contents>',
      ].join('')
    })
    .join('')

  let xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ListBucketResult>',
    `<IsTruncated>${String(isTruncated)}</IsTruncated>`,
    nextContinuationToken == null
      ? ''
      : `<NextContinuationToken>${escapeXml(nextContinuationToken)}</NextContinuationToken>`,
    contents,
    '</ListBucketResult>',
  ].join('')

  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml',
    },
  })
}

function createObjectResponse(object: StoredObject, headOnly: boolean): Response {
  let headers = new Headers({
    'Content-Type': object.contentType,
    'Content-Length': String(object.body.byteLength),
    'Last-Modified': new Date(object.updatedAt).toUTCString(),
  })

  for (let [header, value] of Object.entries(object.metadata)) {
    headers.set(header, value)
  }

  return new Response(headOnly ? null : object.body, {
    status: 200,
    headers,
  })
}

function parseBucketAndKey(url: URL, basePath = ''): { bucket: string | undefined; key: string } {
  let pathname = url.pathname
  if (basePath !== '' && pathname.startsWith(basePath)) {
    pathname = pathname.slice(basePath.length)
  }

  let hostStyleBucket = url.hostname.startsWith(`${BUCKET}.`) ? BUCKET : undefined
  let trimmed = pathname.replace(/^\/+/, '')

  if (hostStyleBucket != null) {
    return {
      bucket: hostStyleBucket,
      key: decodePathKey(trimmed),
    }
  }

  if (trimmed === '') {
    return { bucket: undefined, key: '' }
  }

  let slashIndex = trimmed.indexOf('/')
  if (slashIndex === -1) {
    return { bucket: decodeURIComponent(trimmed), key: '' }
  }

  return {
    bucket: decodeURIComponent(trimmed.slice(0, slashIndex)),
    key: decodePathKey(trimmed.slice(slashIndex + 1)),
  }
}

function decodePathKey(path: string): string {
  if (path === '') {
    return ''
  }

  return path
    .split('/')
    .map((segment) => decodeURIComponent(segment))
    .join('/')
}

function createErrorResponse(status: number, code: string, message: string): Response {
  let xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Error>',
    `<Code>${escapeXml(code)}</Code>`,
    `<Message>${escapeXml(message)}</Message>`,
    '</Error>',
  ].join('')

  return new Response(xml, {
    status,
    headers: {
      'Content-Type': 'application/xml',
    },
  })
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function unescapeXml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}
