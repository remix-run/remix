import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createMultipartMessage, getRandomBytes } from '../../../test/utils.ts'

import type { MultipartParserOptions } from '../multipart.ts'
import {
  MaxFileSizeExceededError,
  MaxHeaderSizeExceededError,
  MaxPartsExceededError,
  MaxTotalSizeExceededError,
} from '../multipart.ts'
import type { MultipartPart } from './multipart.ts'
import { parseMultipartRequest } from './multipart-request.ts'

const CRLF = '\r\n'
const boundary = '----WebKitFormBoundaryz8Zv2UxQ7f4a0Z3H'

interface ParsedPart {
  name: string | undefined
  filename: string | undefined
  mediaType: string | undefined
  headers: MultipartPart['headers']
  bytes: Uint8Array
  text: string
}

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

async function parseParts(
  request: Request,
  options?: MultipartParserOptions,
): Promise<ParsedPart[]> {
  let parts: ParsedPart[] = []
  for await (let part of parseMultipartRequest(request, options)) {
    let bytes = await part.bytes()
    parts.push({
      name: part.name,
      filename: part.filename,
      mediaType: part.mediaType,
      headers: part.headers,
      bytes,
      text: new TextDecoder().decode(bytes),
    })
  }
  return parts
}

describe('parseMultipartRequest', () => {
  it('parses fields, empty parts, and file uploads from a Request', async () => {
    let binary = getRandomBytes(1024)
    let request = createRequest(
      createMultipartMessage(boundary, {
        field1: 'value1',
        empty: '',
        file1: { filename: 'test.txt', mediaType: 'text/plain', content: 'File content' },
        名前: { filename: 'テスト%2F画像.png', mediaType: 'image/png', content: binary },
      }),
    )

    let parts = await parseParts(request)

    assert.equal(parts.length, 4)
    assert.equal(parts[0].name, 'field1')
    assert.equal(parts[0].text, 'value1')
    assert.equal(parts[1].name, 'empty')
    assert.equal(parts[1].bytes.byteLength, 0)
    assert.equal(parts[2].name, 'file1')
    assert.equal(parts[2].filename, 'test.txt')
    assert.equal(parts[2].mediaType, 'text/plain')
    assert.equal(parts[2].text, 'File content')
    assert.equal(parts[3].name, '名前')
    assert.equal(parts[3].filename, 'テスト%2F画像.png')
    assert.deepEqual(parts[3].bytes, binary)
  })

  it('extracts the boundary parameter from complex Content-Type headers', async () => {
    let body = createMultipartMessage(boundary, { field: 'value' })

    let afterParams = await parseParts(
      createRequest(
        body,
        `multipart/form-data; xboundary=other; note="value; boundary=other"; boundary=${boundary}`,
      ),
    )
    assert.equal(afterParams.length, 1)
    assert.equal(afterParams[0].text, 'value')

    let unterminated = await parseParts(
      createRequest(body, `multipart/form-data; boundary="${boundary}`),
    )
    assert.equal(unterminated.length, 1)
    assert.equal(unterminated[0].text, 'value')

    await assert.rejects(
      parseParts(createRequest(body, `multipart/form-data; note="value; boundary=${boundary}`)),
      { name: 'MultipartParseError', message: 'Invalid Content-Type header: missing boundary' },
    )
  })

  it('forwards parser limit options', async () => {
    let largeHeader = createRequest(
      [
        `--${boundary}`,
        'Content-Disposition: form-data; name="field1"',
        'X-Large-Header: ' + 'X'.repeat(512),
        '',
        'value1',
        `--${boundary}--`,
      ].join(CRLF),
    )
    await assert.rejects(
      parseParts(largeHeader, { maxHeaderSize: 256 }),
      MaxHeaderSizeExceededError,
    )

    let largeFile = createRequest(
      createMultipartMessage(boundary, {
        file1: { filename: 'random.dat', content: getRandomBytes(1025) },
      }),
    )
    await assert.rejects(parseParts(largeFile, { maxFileSize: 1024 }), MaxFileSizeExceededError)

    let tooManyParts = createRequest(
      createMultipartMessage(boundary, { field1: 'a', field2: 'b', field3: 'c' }),
    )
    await assert.rejects(parseParts(tooManyParts, { maxParts: 2 }), MaxPartsExceededError)

    let tooLargeTotal = createRequest(
      createMultipartMessage(boundary, { field1: 'hello', field2: 'world' }),
    )
    await assert.rejects(parseParts(tooLargeTotal, { maxTotalSize: 9 }), MaxTotalSizeExceededError)
  })

  it('throws when Content-Type is not multipart', async () => {
    await assert.rejects(parseParts(createRequest(null, 'text/plain')), {
      name: 'MultipartParseError',
      message: 'Request is not a multipart request',
    })
  })

  it('throws when request body is empty', async () => {
    await assert.rejects(parseParts(createRequest(null)), {
      name: 'MultipartParseError',
      message: 'Request body is empty',
    })
  })

  it('throws when boundary parameter is missing from Content-Type', async () => {
    let request = createRequest(
      'Content-Disposition: form-data; name="field1"\r\n\r\nvalue1',
      'multipart/form-data',
    )

    await assert.rejects(parseParts(request), {
      name: 'MultipartParseError',
      message: 'Invalid Content-Type header: missing boundary',
    })
  })

  it('throws when initial or final boundary is missing from the body', async () => {
    let missingInitial = createRequest(
      'Content-Disposition: form-data; name="field1"\r\n\r\nvalue1',
    )
    await assert.rejects(parseParts(missingInitial), {
      name: 'MultipartParseError',
      message: 'Multipart stream not finished',
    })

    let missingFinal = createRequest(
      [
        `--${boundary}`,
        'Content-Disposition: form-data; name="field1"',
        '',
        'value1',
        `--${boundary}`,
      ].join(CRLF),
    )
    await assert.rejects(parseParts(missingFinal), {
      name: 'MultipartParseError',
      message: 'Multipart stream not finished',
    })
  })
})
