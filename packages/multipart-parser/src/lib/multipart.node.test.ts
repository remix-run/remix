import type * as http from 'node:http'

import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createMultipartMessage, getRandomBytes } from '../../test/utils.ts'
import { createMultipartRequest, createReadable } from '../../test/utils.node.ts'

import { MaxPartsExceededError, MaxTotalSizeExceededError } from './multipart.ts'
import {
  isMultipartRequest,
  parseMultipart,
  parseMultipartRequest,
  parseMultipartStream,
} from './multipart.node.ts'

const boundary = '----WebKitFormBoundaryzv5f5B2cY6tjQ0Rn'

describe('isMultipartRequest (node)', () => {
  it('identifies multipart and non-multipart requests', () => {
    let formData = createMultipartRequest('abc')
    let mixed = createMultipartRequest('abc')
    mixed.headers['content-type'] = 'Multipart/Mixed; boundary=abc'
    let plain = createMultipartRequest('abc')
    plain.headers['content-type'] = 'text/plain'
    let missing = { headers: {} } as http.IncomingMessage

    assert.equal(isMultipartRequest(formData), true)
    assert.equal(isMultipartRequest(mixed), true)
    assert.equal(isMultipartRequest(plain), false)
    assert.equal(isMultipartRequest(missing), false)
  })
})

describe('parseMultipart (node)', () => {
  it('parses a Node.js Buffer and an iterable of Buffer chunks', () => {
    let message = Buffer.from(createMultipartMessage(boundary, { a: 'one', b: 'two' }))
    let chunks = [message.subarray(0, 17), message.subarray(17, 53), message.subarray(53)]
    let expected = [
      ['a', 'one'],
      ['b', 'two'],
    ]

    assert.deepEqual(
      Array.from(parseMultipart(message, { boundary }), (part) => [part.name, part.text]),
      expected,
    )
    assert.deepEqual(
      Array.from(parseMultipart(chunks, { boundary }), (part) => [part.name, part.text]),
      expected,
    )
  })
})

describe('parseMultipartStream (node)', () => {
  it('parses a Node.js Readable stream', async () => {
    let message = createMultipartMessage(boundary, { field1: 'value1', field2: 'value2' })
    let parts: [string | undefined, string][] = []

    for await (let part of parseMultipartStream(createReadable(message, 19), { boundary })) {
      parts.push([part.name, part.text])
    }

    assert.deepEqual(parts, [
      ['field1', 'value1'],
      ['field2', 'value2'],
    ])
  })
})

describe('parseMultipartRequest (node)', () => {
  it('parses mixed-case Content-Type headers and streaming binary uploads', async () => {
    let maxFileSize = 128 * 1024
    let content = getRandomBytes(maxFileSize)
    let request = createMultipartRequest(boundary, {
      field: 'value',
      file1: { filename: 'tesla.jpg', mediaType: 'image/jpeg', content },
    })
    request.headers['content-type'] = ` Multipart/Form-Data; boundary="${boundary}" `

    let parts = []
    for await (let part of parseMultipartRequest(request, { maxFileSize })) {
      parts.push(part)
    }

    assert.equal(parts.length, 2)
    assert.equal(parts[0].name, 'field')
    assert.equal(parts[0].text, 'value')
    assert.equal(parts[1].name, 'file1')
    assert.equal(parts[1].filename, 'tesla.jpg')
    assert.equal(parts[1].mediaType, 'image/jpeg')
    assert.deepEqual(parts[1].bytes, content)
  })

  it('forwards parser limit options', async () => {
    let tooMany = createMultipartRequest(boundary, { a: '1', b: '2', c: '3' })
    await assert.rejects(async () => {
      for await (let _ of parseMultipartRequest(tooMany, { maxParts: 2 })) {
        // ...
      }
    }, MaxPartsExceededError)

    let tooLarge = createMultipartRequest(boundary, { a: 'hello', b: 'world' })
    await assert.rejects(async () => {
      for await (let _ of parseMultipartRequest(tooLarge, { maxTotalSize: 9 })) {
        // ...
      }
    }, MaxTotalSizeExceededError)
  })

  it('throws when Content-Type is not multipart or missing a boundary', async () => {
    let nonMultipart = createMultipartRequest(boundary, { field: 'value' })
    nonMultipart.headers['content-type'] = 'text/plain'
    await assert.rejects(
      async () => {
        for await (let _ of parseMultipartRequest(nonMultipart)) {
          // ...
        }
      },
      { name: 'MultipartParseError', message: 'Request is not a multipart request' },
    )

    let missingBoundary = createMultipartRequest(boundary, { field: 'value' })
    missingBoundary.headers['content-type'] = 'multipart/form-data'
    await assert.rejects(
      async () => {
        for await (let _ of parseMultipartRequest(missingBoundary)) {
          // ...
        }
      },
      { name: 'MultipartParseError', message: 'Invalid Content-Type header: missing boundary' },
    )
  })
})
