import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createMultipartMessage, getRandomBytes } from '../../test/utils.ts'

import type { MultipartParserOptions, MultipartPart } from './multipart.ts'
import {
  MaxFileSizeExceededError,
  MaxHeaderSizeExceededError,
  MaxPartsExceededError,
  MaxTotalSizeExceededError,
} from './multipart.ts'
import {
  getMultipartBoundary,
  isMultipartRequest,
  parseMultipartRequest,
} from './multipart-request.ts'

const CRLF = '\r\n'
const LARGE_FILE_SIZE = 128 * 1024

describe('getMultipartBoundary', () => {
  it('returns the boundary from the Content-Type header', () => {
    assert.equal(getMultipartBoundary('multipart/form-data; boundary=boundary123'), 'boundary123')
  })

  it('ignores parameter names that end with boundary', () => {
    assert.equal(
      getMultipartBoundary('multipart/form-data; xboundary=other; boundary=boundary123'),
      'boundary123',
    )
    assert.equal(getMultipartBoundary('multipart/form-data; xboundary=other'), null)
  })

  it('ignores boundary text inside another quoted parameter', () => {
    assert.equal(
      getMultipartBoundary(
        'multipart/form-data; note="value; boundary=other"; boundary=boundary123',
      ),
      'boundary123',
    )
    assert.equal(getMultipartBoundary('multipart/form-data; note="boundary=other"'), null)
  })

  it('honors escaped quotes while reading parameters', () => {
    assert.equal(
      getMultipartBoundary(
        String.raw`multipart/form-data; note="value\"; boundary=other"; boundary=boundary123`,
      ),
      'boundary123',
    )
    assert.equal(
      getMultipartBoundary(String.raw`multipart/form-data; boundary="value\"; boundary=other"`),
      'value"; boundary=other',
    )
  })

  it('preserves boundary case and handles parameter whitespace', () => {
    assert.equal(
      getMultipartBoundary('multipart/form-data; BOUNDARY = "Boundary123"'),
      'Boundary123',
    )
    assert.equal(
      getMultipartBoundary('multipart/form-data; boundary=Boundary123 ; charset=utf-8'),
      'Boundary123',
    )
  })

  it('keeps the first boundary when the parameter is repeated', () => {
    assert.equal(
      getMultipartBoundary('multipart/form-data; boundary=first; boundary=second'),
      'first',
    )
  })

  it('does not read parameters inside an unterminated quoted value', () => {
    assert.equal(getMultipartBoundary('multipart/form-data; note="value; boundary=other'), null)
  })

  it('reads an unterminated quoted boundary to the end of the header', () => {
    assert.equal(getMultipartBoundary('multipart/form-data; boundary="abc'), 'abc')
    assert.equal(
      getMultipartBoundary(String.raw`multipart/form-data; boundary="abc\"; charset=utf-8`),
      'abc"; charset=utf-8',
    )
  })

  it('returns null when boundary is missing', () => {
    assert.equal(getMultipartBoundary('multipart/form-data'), null)
  })

  it('returns null when Content-Type header is not multipart', () => {
    assert.equal(getMultipartBoundary('text/plain'), null)
  })
})

describe('isMultipartRequest', () => {
  it('returns true for multipart content types regardless of case', () => {
    for (let contentType of [
      'Multipart/Mixed; boundary="ExampleBoundary"',
      'multipart/form-data',
      'multipart/mixed',
    ]) {
      let request = new Request('https://example.com', {
        method: 'POST',
        headers: { 'Content-Type': contentType },
      })
      assert.ok(isMultipartRequest(request), contentType)
    }
  })

  it('returns false for non-multipart or missing content types', () => {
    let plain = new Request('https://example.com', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
    })
    assert.equal(isMultipartRequest(plain), false)
    assert.equal(isMultipartRequest(new Request('https://example.com')), false)
  })
})

describe('parseMultipartRequest', () => {
  let boundary = '----WebKitFormBoundaryz8Zv2UxQ7f4a0Z3H'
  let boundaryBytes = new TextEncoder().encode(`\r\n--${boundary}`)

  function createRequest(
    body: BodyInit | null,
    contentType = `multipart/form-data; boundary=${boundary}`,
  ): Request {
    return new Request('https://example.com', {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body,
    })
  }

  async function collectParts(
    request: Request,
    options?: MultipartParserOptions,
  ): Promise<MultipartPart[]> {
    let parts: MultipartPart[] = []
    for await (let part of parseMultipartRequest(request, options)) {
      parts.push(part)
    }
    return parts
  }

  function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, start = 0): number {
    outer: for (let i = start; i <= haystack.length - needle.length; ++i) {
      for (let j = 0; j < needle.length; ++j) {
        if (haystack[i + j] !== needle[j]) {
          continue outer
        }
      }
      return i
    }

    return -1
  }

  function createChunkedRequest(body: Uint8Array, chunkSize: number): Request {
    let stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < body.length; i += chunkSize) {
          controller.enqueue(body.subarray(i, i + chunkSize))
        }
        controller.close()
      },
    })

    return new Request('https://example.com', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: stream,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' })
  }

  it('uses the boundary parameter after unrelated parameters', async () => {
    let request = createRequest(
      createMultipartMessage(boundary, { field: 'value' }),
      `multipart/form-data; xboundary=other; note="value; boundary=other"; boundary=${boundary}`,
    )

    let parts = await collectParts(request)
    assert.equal(parts.length, 1)
    assert.equal(parts[0].name, 'field')
    assert.equal(parts[0].text, 'value')
  })

  it('parses a request with an unterminated quoted boundary', async () => {
    let request = createRequest(
      createMultipartMessage(boundary, { field: 'value' }),
      `multipart/form-data; boundary="${boundary}`,
    )

    let parts = await collectParts(request)
    assert.equal(parts.length, 1)
    assert.equal(parts[0].name, 'field')
    assert.equal(parts[0].text, 'value')
  })

  it('rejects a boundary inside an unterminated quoted parameter', async () => {
    let request = createRequest(
      createMultipartMessage(boundary, { field: 'value' }),
      `multipart/form-data; note="value; boundary=${boundary}`,
    )

    await assert.rejects(collectParts(request), {
      name: 'MultipartParseError',
      message: 'Invalid Content-Type header: missing boundary',
    })
  })

  it('parses an empty multipart message', async () => {
    let parts = await collectParts(createRequest(`--${boundary}--`))
    assert.equal(parts.length, 0)
  })

  it('parses multiple fields, empty parts, and file uploads', async () => {
    let request = createRequest(
      createMultipartMessage(boundary, {
        field1: 'value1',
        field2: 'value2',
        empty: '',
        file1: { filename: 'test.txt', mediaType: 'text/plain', content: 'File content' },
      }),
    )

    let parts = await collectParts(request)

    assert.equal(parts.length, 4)
    assert.equal(parts[0].name, 'field1')
    assert.equal(parts[0].text, 'value1')
    assert.equal(parts[1].name, 'field2')
    assert.equal(parts[1].text, 'value2')
    assert.equal(parts[2].name, 'empty')
    assert.equal(parts[2].bytes.byteLength, 0)
    assert.equal(parts[3].name, 'file1')
    assert.equal(parts[3].filename, 'test.txt')
    assert.equal(parts[3].mediaType, 'text/plain')
    assert.equal(parts[3].text, 'File content')
  })

  it('exposes decoded part headers as a plain object', async () => {
    let request = createRequest(
      [
        `--${boundary}`,
        'Content-Disposition: form-data; name="file"; filename="test.txt"',
        'Content-Type: text/plain',
        'X-Custom: one',
        'X-Custom: two',
        '',
        'File content',
        `--${boundary}--`,
      ].join(CRLF),
    )

    let parts = await collectParts(request)

    assert.equal(parts.length, 1)
    assert.equal(
      parts[0].headers['content-disposition'],
      'form-data; name="file"; filename="test.txt"',
    )
    assert.equal(parts[0].headers['content-type'], 'text/plain')
    assert.equal(parts[0].headers['x-custom'], 'one, two')
    assert.equal(parts[0].headers['Content-Type'], undefined)
    assert.equal(Object.isFrozen(parts[0].headers), true)
  })

  it('preserves non-ASCII field names, filenames, and literal percent-encoded sequences', async () => {
    let request = createRequest(
      createMultipartMessage(boundary, {
        名前: { filename: 'テスト画像.png', mediaType: 'image/png', content: 'image content' },
        file: { filename: '%2Fetc%2Fpasswd', mediaType: 'text/plain', content: 'File content' },
      }),
    )

    let parts = await collectParts(request)

    assert.equal(parts.length, 2)
    assert.equal(parts[0].name, '名前')
    assert.equal(parts[0].filename, 'テスト画像.png')
    assert.equal(parts[0].mediaType, 'image/png')
    assert.equal(parts[1].filename, '%2Fetc%2Fpasswd')
  })

  it('parses large file uploads correctly', async () => {
    let maxFileSize = LARGE_FILE_SIZE
    let content = getRandomBytes(maxFileSize)
    let request = createRequest(
      createMultipartMessage(boundary, {
        file1: { filename: 'random.dat', mediaType: 'application/octet-stream', content },
      }),
    )

    let parts = await collectParts(request, { maxFileSize })

    assert.equal(parts.length, 1)
    assert.equal(parts[0].name, 'file1')
    assert.equal(parts[0].filename, 'random.dat')
    assert.equal(parts[0].mediaType, 'application/octet-stream')
    assert.deepEqual(parts[0].bytes, content)
  })

  it('parses when boundaries fall on or across chunk edges', async () => {
    let body = createMultipartMessage(boundary, { field1: 'value1', field2: 'value2' })
    let boundaryIndex = indexOfBytes(body, boundaryBytes, 1)
    assert.ok(boundaryIndex > 0)

    // Test chunk ending right before '\r\n--boundary', after '\r', and mid-boundary.
    for (let chunkSize of [boundaryIndex, boundaryIndex + 1, boundaryIndex + 3]) {
      let parts = await collectParts(createChunkedRequest(body, chunkSize))
      assert.deepEqual(
        parts.map((part) => [part.name, part.text]),
        [
          ['field1', 'value1'],
          ['field2', 'value2'],
        ],
      )
    }
  })

  it('parses malformed parts', async () => {
    let request = createRequest(
      [`--${boundary}`, 'Invalid-Header', '', 'Some content', `--${boundary}--`].join(CRLF),
    )

    let parts = await collectParts(request)

    assert.equal(parts.length, 1)
    assert.equal(parts[0].headers['invalid-header'], undefined)
    assert.equal(parts[0].text, 'Some content')
  })

  it('throws when Content-Type is not multipart/form-data', async () => {
    await assert.rejects(collectParts(createRequest(null, 'text/plain')), {
      name: 'MultipartParseError',
      message: 'Request is not a multipart request',
    })
  })

  it('throws when boundary parameter is missing from Content-Type', async () => {
    let request = createRequest(
      'Content-Disposition: form-data; name="field1"\r\n\r\nvalue1',
      'multipart/form-data',
    )

    await assert.rejects(collectParts(request), {
      name: 'MultipartParseError',
      message: 'Invalid Content-Type header: missing boundary',
    })
  })

  it('throws when initial boundary is missing from the body', async () => {
    let request = createRequest('Content-Disposition: form-data; name="field1"\r\n\r\nvalue1')

    await assert.rejects(collectParts(request), {
      name: 'MultipartParseError',
      message: 'Multipart stream not finished',
    })
  })

  it('throws when final boundary is missing', async () => {
    let request = createRequest(
      [
        `--${boundary}`,
        'Content-Disposition: form-data; name="field1"',
        '',
        'value1',
        `--${boundary}`,
      ].join(CRLF),
    )

    await assert.rejects(collectParts(request), {
      name: 'MultipartParseError',
      message: 'Multipart stream not finished',
    })
  })

  it('throws error when request body is empty', async () => {
    await assert.rejects(collectParts(createRequest(null)), {
      name: 'MultipartParseError',
      message: 'Request body is empty',
    })
  })

  it('enforces maxHeaderSize, maxFileSize, maxParts, and maxTotalSize options', async () => {
    let largeHeader = createRequest(
      [
        `--${boundary}`,
        'Content-Disposition: form-data; name="field1"',
        'X-Large-Header: ' + 'X'.repeat(6 * 1024),
        '',
        'value1',
        `--${boundary}--`,
      ].join(CRLF),
    )
    await assert.rejects(
      collectParts(largeHeader, { maxHeaderSize: 4 * 1024 }),
      MaxHeaderSizeExceededError,
    )

    let largeFile = createRequest(
      createMultipartMessage(boundary, {
        file1: {
          filename: 'random.dat',
          mediaType: 'application/octet-stream',
          content: getRandomBytes(LARGE_FILE_SIZE + 1),
        },
      }),
    )
    await assert.rejects(
      collectParts(largeFile, { maxFileSize: LARGE_FILE_SIZE }),
      MaxFileSizeExceededError,
    )

    let tooManyParts = createRequest(
      createMultipartMessage(boundary, { field1: 'value1', field2: 'value2', field3: 'value3' }),
    )
    await assert.rejects(collectParts(tooManyParts, { maxParts: 2 }), MaxPartsExceededError)

    let tooLargeTotal = createRequest(
      createMultipartMessage(boundary, { field1: 'hello', field2: 'world' }),
    )
    await assert.rejects(
      collectParts(tooLargeTotal, { maxTotalSize: 9 }),
      MaxTotalSizeExceededError,
    )
  })
})
