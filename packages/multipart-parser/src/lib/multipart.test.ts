import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { concat, createMultipartMessage, getRandomBytes } from '../../test/utils.ts'

import {
  MultipartHeaderReader,
  MultipartParseError,
  MultipartParser,
  MaxFileSizeExceededError,
  MaxHeaderSizeExceededError,
  MaxPartsExceededError,
  MaxTotalSizeExceededError,
  parseMultipart,
  parseMultipartStream,
} from './multipart.ts'

const boundary = '----WebKitFormBoundaryPMcT9NSv6M3P8D4Q'
const execFileAsync = promisify(execFile)

function createChunkedIterable(body: Uint8Array, chunkSize: number): Uint8Array[] {
  let chunks: Uint8Array[] = []

  for (let i = 0; i < body.length; i += chunkSize) {
    chunks.push(body.subarray(i, i + chunkSize))
  }

  return chunks
}

function createChunkedStream(body: Uint8Array, chunkSize: number): ReadableStream<Uint8Array> {
  let chunks = createChunkedIterable(body, chunkSize)

  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let chunk of chunks) {
        controller.enqueue(chunk)
      }

      controller.close()
    },
  })
}

describe('MultipartHeaderReader', () => {
  it('rejects the next header line as soon as it exceeds the size limit', () => {
    let reader = new MultipartHeaderReader('X-A: a'.length)
    assert.equal(reader.read(Buffer.from('X-A: a\r\n'), 0), undefined)
    assert.throws(() => reader.read(Buffer.from('X'), 0), MaxHeaderSizeExceededError)
  })

  it('returns the header before the first complete delimiter in a read', () => {
    let bytes = Buffer.from('ab\r\nx\n\r\r\n\r\n\r\nx\r\n\r\n')
    for (let start = 0; start <= bytes.length; start++) {
      for (let end = start; end <= bytes.length; end++) {
        let reader = new MultipartHeaderReader(bytes.length)
        let header = reader.read(bytes.subarray(0, end), start)
        let offset = bytes.subarray(start, end).indexOf('\r\n\r\n')
        if (offset === -1) {
          assert.equal(header, undefined)
        } else {
          assert.deepEqual(header, bytes.subarray(start, start + offset))
          assert.equal(reader.nextIndex, start + offset + 4)
        }
      }
    }
  })

  it('scans no further than the delimiter or the size limit', () => {
    let reads = 0
    // Count indexed byte reads while keeping native methods like subarray working.
    function countReads(bytes: Uint8Array): Uint8Array {
      return new Proxy(bytes, {
        get(target, key) {
          if (typeof key === 'string' && /^\d+$/.test(key)) reads++
          let value = Reflect.get(target, key, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    }

    let encoder = new TextEncoder()
    let header = encoder.encode(
      'Content-Disposition: form-data; name="field"\r\nContent-Type: text/plain',
    )
    let body = 'field content '.repeat(4096)
    let reader = new MultipartHeaderReader(8192)
    for (let chunk of createChunkedIterable(header.subarray(0, -5), 3)) {
      assert.equal(reader.read(countReads(chunk), 0), undefined)
    }
    let result = reader.read(countReads(encoder.encode(`plain\r\n\r\n${body}`)), 0)
    assert.deepEqual(result, header)
    assert.equal(reader.nextIndex, 'plain\r\n\r\n'.length)
    assert.ok(reads <= 2 * header.length, `read ${reads} bytes for a ${header.length}-byte header`)

    reads = 0
    let maxHeaderSize = 64
    let oversized = new MultipartHeaderReader(maxHeaderSize)
    assert.throws(
      () => oversized.read(countReads(encoder.encode(body)), 0),
      MaxHeaderSizeExceededError,
    )
    assert.ok(reads <= 2 * maxHeaderSize, `read ${reads} bytes with a ${maxHeaderSize}-byte limit`)
  })
})

describe('MultipartParser', () => {
  it('accepts boundaries up to 70 characters', () => {
    assert.doesNotThrow(() => new MultipartParser('b'.repeat(70)))
  })

  it('preserves content when a long boundary spans input chunks', () => {
    let boundary = '0123456789'.repeat(7)
    let content = 'field value '.repeat(32)
    let message = createMultipartMessage(boundary, { field: content })
    let parts = Array.from(parseMultipart(createChunkedIterable(message, 79), { boundary }))

    assert.equal(parts.length, 1)
    assert.equal(parts[0].text, content)
  })

  it('rejects boundaries longer than 70 characters', () => {
    assert.throws(
      () => new MultipartParser('b'.repeat(71)),
      (error: unknown) => {
        assert.ok(error instanceof MultipartParseError)
        assert.equal(error.message, 'Multipart boundary exceeds maximum length of 70 characters')
        return true
      },
    )
  })

  it('waits for a complete delimiter ending before yielding a part', () => {
    let parser = new MultipartParser(boundary)
    let firstChunk = new TextEncoder().encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="field"\r\n\r\nvalue\r\n--${boundary}`,
    )

    assert.deepEqual(Array.from(parser.write(firstChunk)), [])
    assert.deepEqual(Array.from(parser.write(new Uint8Array([13]))), [])
    let parts = Array.from(parser.write(new Uint8Array([10])))
    assert.equal(parts.length, 1)
    assert.equal(parts[0].name, 'field')
    assert.equal(parts[0].text, 'value')
  })

  it('yields the final part from write when both closing hyphens arrive', () => {
    let parser = new MultipartParser(boundary)
    let message = createMultipartMessage(boundary, { field: 'value' })

    assert.deepEqual(Array.from(parser.write(message.subarray(0, -1))), [])
    let parts = Array.from(parser.write(message.subarray(-1)))
    assert.equal(parts.length, 1)
    assert.equal(parts[0].name, 'field')
    assert.equal(parts[0].text, 'value')
    assert.equal(parser.finish(), undefined)
    assert.equal(parser.finish(), undefined)
    assert.throws(() => Array.from(parser.write(new Uint8Array([88]))), {
      name: 'MultipartParseError',
      message: 'Unexpected data after end of stream',
    })
  })

  it('does not yield the final part again when a closing CRLF arrives', () => {
    let parser = new MultipartParser(boundary)

    let parts = Array.from(parser.write(createMultipartMessage(boundary, { field: 'value' })))
    assert.equal(parts.length, 1)
    assert.equal(parts[0].text, 'value')
    assert.deepEqual(Array.from(parser.write(new Uint8Array([32, 9, 13]))), [])
    assert.deepEqual(Array.from(parser.write(new Uint8Array([10]))), [])
    assert.equal(parser.finish(), undefined)
  })

  it('rejects an invalid closing suffix after yielding the final part', () => {
    let parser = new MultipartParser(boundary)
    let parts = Array.from(parser.write(createMultipartMessage(boundary, { field: 'value' })))

    assert.equal(parts.length, 1)
    assert.equal(parts[0].text, 'value')
    assert.throws(() => Array.from(parser.write(new Uint8Array([88]))), {
      name: 'MultipartParseError',
      message: 'Invalid multipart boundary ending',
    })
  })

  it('rejects a closing CR at EOF after yielding the final part', () => {
    let parser = new MultipartParser(boundary)
    let parts = Array.from(parser.write(createMultipartMessage(boundary, { field: 'value' })))

    assert.equal(parts.length, 1)
    assert.equal(parts[0].text, 'value')
    assert.deepEqual(Array.from(parser.write(new Uint8Array([13]))), [])
    assert.throws(() => parser.finish(), {
      name: 'MultipartParseError',
      message: 'Invalid multipart boundary ending',
    })
  })

  it('finishes an empty multipart message at EOF without returning a part', () => {
    let parser = new MultipartParser(boundary)

    assert.deepEqual(Array.from(parser.write(createMultipartMessage(boundary))), [])
    assert.equal(parser.finish(), undefined)
    assert.equal(parser.finish(), undefined)
  })

  it('enforces maxParts when write yields the final part', () => {
    let parser = new MultipartParser(boundary, { maxParts: 0 })

    assert.throws(
      () => Array.from(parser.write(createMultipartMessage(boundary, { field: 'value' }))),
      MaxPartsExceededError,
    )
  })
})

describe('parseMultipart', () => {
  it('parses binary and near-boundary content identically at any chunk size', () => {
    let binary = new Uint8Array(256 + 8192)
    for (let i = 0; i < 256; i++) binary[i] = i
    binary.set(getRandomBytes(8192), 256)
    let nearBoundary = `has a near-boundary\r\n--${boundary.slice(0, -1)} in it`
    let message = createMultipartMessage(boundary, {
      field1: 'value1',
      file1: { filename: 'a.bin', mediaType: 'application/octet-stream', content: binary },
      empty: { filename: 'empty.txt', mediaType: 'text/plain', content: '' },
      field2: nearBoundary,
      file2: { filename: 'b.txt', mediaType: 'text/plain', content: 'hello world' },
    })
    let encoder = new TextEncoder()
    let expected = [
      { name: 'field1', filename: undefined, bytes: encoder.encode('value1') },
      { name: 'file1', filename: 'a.bin', bytes: binary },
      { name: 'empty', filename: 'empty.txt', bytes: new Uint8Array() },
      { name: 'field2', filename: undefined, bytes: encoder.encode(nearBoundary) },
      { name: 'file2', filename: 'b.txt', bytes: encoder.encode('hello world') },
    ]

    for (let chunkSize of [1, 7, 64, 4096, message.length]) {
      let parts = Array.from(
        parseMultipart(createChunkedIterable(message, chunkSize), { boundary }),
      )
      assert.deepEqual(
        parts.map((part) => ({ name: part.name, filename: part.filename, bytes: part.bytes })),
        expected,
        `chunk size ${chunkSize}`,
      )
    }
  })

  it('rejects invalid closing delimiter endings at every chunk split', () => {
    for (let ending of ['X', '\r', '\rX', '\n', ' \tX']) {
      let message = concat([
        createMultipartMessage(boundary, { field: 'value' }),
        new TextEncoder().encode(ending),
      ])

      for (let split = 0; split <= message.length; split++) {
        assert.throws(
          () =>
            Array.from(
              parseMultipart([message.subarray(0, split), message.subarray(split)], {
                boundary,
              }),
            ),
          { name: 'MultipartParseError', message: 'Invalid multipart boundary ending' },
        )
      }
    }
  })

  it('accepts closing EOF, padding, and CRLF endings at every chunk split', () => {
    for (let ending of ['', ' \t', '\r\n', ' \t\r\n']) {
      let message = concat([
        createMultipartMessage(boundary, { field: 'value' }),
        new TextEncoder().encode(ending),
      ])

      for (let split = 0; split <= message.length; split++) {
        let parts = Array.from(
          parseMultipart([message.subarray(0, split), message.subarray(split)], { boundary }),
        )
        assert.deepEqual(
          parts.map((part) => [part.name, part.text]),
          [['field', 'value']],
        )
      }
    }
  })

  it('accepts empty multipart messages at every closing delimiter chunk split', () => {
    for (let ending of ['', ' \t', '\r\n', ' \t\r\n']) {
      let message = concat([createMultipartMessage(boundary), new TextEncoder().encode(ending)])

      for (let split = 0; split <= message.length; split++) {
        assert.deepEqual(
          Array.from(
            parseMultipart([message.subarray(0, split), message.subarray(split)], { boundary }),
          ),
          [],
        )
      }
    }
  })

  it('ignores an epilogue after the closing CRLF at every chunk split', () => {
    let message = concat([
      createMultipartMessage(boundary, { field: 'value' }),
      new TextEncoder().encode(' \t\r\nepilogue\r\n'),
    ])

    for (let split = 0; split <= message.length; split++) {
      let parts = Array.from(
        parseMultipart([message.subarray(0, split), message.subarray(split)], { boundary }),
      )
      assert.deepEqual(
        parts.map((part) => part.text),
        ['value'],
      )
    }
  })

  it('rejects invalid opening delimiter endings', () => {
    let message = new TextEncoder().encode(
      `--${boundary}XYContent-Disposition: form-data; name="field"\r\n\r\nvalue\r\n--${boundary}--`,
    )

    assert.throws(() => Array.from(parseMultipart(message, { boundary })), {
      name: 'MultipartParseError',
      message: 'Invalid multipart boundary ending',
    })
  })

  it('rejects invalid part delimiter endings before yielding a part', () => {
    for (let ending of ['XY', '\rX', 'X\n', '\n\n', ' \tXY', ' --']) {
      let message = createMultipartMessage(boundary, {
        field: `value\r\n--${boundary}${ending}Content-Disposition: form-data; name="other"\r\n\r\nnext`,
      })
      let parts = []

      assert.throws(
        () => {
          for (let part of parseMultipart(message, { boundary })) {
            parts.push(part)
          }
        },
        {
          name: 'MultipartParseError',
          message: 'Invalid multipart boundary ending',
        },
      )
      assert.equal(parts.length, 0)
    }
  })

  it('rejects invalid delimiter endings at every chunk split', () => {
    let message = createMultipartMessage(boundary, {
      field: `value\r\n--${boundary}XYContent-Disposition: form-data; name="other"\r\n\r\nnext`,
    })

    for (let split = 1; split < message.length; split++) {
      let chunks = [message.subarray(0, split), message.subarray(split)]
      let parts = []

      assert.throws(
        () => {
          for (let part of parseMultipart(chunks, { boundary })) {
            parts.push(part)
          }
        },
        {
          name: 'MultipartParseError',
          message: 'Invalid multipart boundary ending',
        },
      )
      assert.equal(parts.length, 0)
    }
  })

  it('parses padded delimiter lines at every chunk split', () => {
    let message = new TextEncoder().encode(
      [
        `--${boundary} \t`,
        'Content-Disposition: form-data; name="first"',
        '',
        'one',
        `--${boundary}\t `,
        'Content-Disposition: form-data; name="second"',
        '',
        'two',
        `--${boundary}--`,
      ].join('\r\n'),
    )

    for (let split = 1; split < message.length; split++) {
      let parts = Array.from(
        parseMultipart([message.subarray(0, split), message.subarray(split)], { boundary }),
      )
      assert.deepEqual(
        parts.map((part) => [part.name, part.text]),
        [
          ['first', 'one'],
          ['second', 'two'],
        ],
      )
    }
  })

  it('does not eagerly use Web Encoding globals while importing and parsing', async () => {
    let moduleUrl = new URL('./multipart.ts', import.meta.url).href
    let script = `
      await import('@remix-run/headers/content-disposition')
      await import('@remix-run/headers/content-type')

      let TextEncoderConstructor = globalThis.TextEncoder
      let TextDecoderConstructor = globalThis.TextDecoder
      globalThis.TextEncoder = class TestTextEncoder extends TextEncoderConstructor {
        encode(input = '') {
          if (input === '\\r\\n\\r\\n' || String(input).includes('boundary')) {
            throw new Error('TextEncoder should not encode parser syntax')
          }
          return super.encode(input)
        }
      }
      globalThis.TextDecoder = class TestTextDecoder extends TextDecoderConstructor {
        constructor(label, options) {
          if (label === 'utf-8' && options?.fatal === true) {
            throw new Error('TextDecoder should be created lazily')
          }
          super(label, options)
        }
      }

      function bytes(input) {
        let result = new Uint8Array(input.length)
        for (let index = 0; index < input.length; index += 1) {
          result[index] = input.charCodeAt(index) & 0xff
        }
        return result
      }

      let { parseMultipart } = await import(${JSON.stringify(moduleUrl)})
      let message = bytes([
        '--boundary',
        'Content-Disposition: form-data; name="field"',
        '',
        'value',
        '--boundary--',
        '',
      ].join('\\r\\n'))
      let parts = Array.from(parseMultipart(message, { boundary: 'boundary' }))

      if (parts.length !== 1) {
        throw new Error('expected one multipart part')
      }
      if (parts[0].size !== 5) {
        throw new Error('expected parser to read part content without encoding parser syntax')
      }

      globalThis.TextEncoder = TextEncoderConstructor
      globalThis.TextDecoder = TextDecoderConstructor

      if (parts[0].name !== 'field') {
        throw new Error('expected lazy header decoding after TextDecoder is installed')
      }
      if (parts[0].text !== 'value') {
        throw new Error('expected lazy body decoding after TextDecoder is installed')
      }
    `

    await execFileAsync(process.execPath, [
      '--disable-warning=ExperimentalWarning',
      '--input-type=module',
      '--eval',
      script,
    ])
  })

  it('ignores a textual RFC 2046 preamble or leading CRLF before the initial boundary', () => {
    let message = createMultipartMessage(boundary, { field: 'hello' })

    for (let prefix of ['This is a MIME preamble.\r\n', '\r\n']) {
      let body = concat([new TextEncoder().encode(prefix), message])
      let parts = Array.from(parseMultipart(body, { boundary }))
      assert.deepEqual(
        parts.map((part) => part.text),
        ['hello'],
      )
    }

    let chunkedBody = concat([new TextEncoder().encode('This is a MIME preamble.\r\n'), message])
    let chunkedParts = Array.from(
      parseMultipart(createChunkedIterable(chunkedBody, 3), { boundary }),
    )
    assert.deepEqual(
      chunkedParts.map((part) => part.text),
      ['hello'],
    )
  })

  it('ignores boundary text at a chunk edge in the middle of a preamble line', () => {
    let firstChunk = new TextEncoder().encode(`some preamble text x--${boundary}\r`)
    let secondChunk = concat([
      new TextEncoder().encode('\nX-Preamble: should be ignored\r\n'),
      createMultipartMessage(boundary, { field: 'hello' }),
    ])

    let parts = Array.from(parseMultipart([firstChunk, secondChunk], { boundary }))
    assert.equal(parts.length, 1)
    assert.equal(parts[0].headers['x-preamble'], undefined)
    assert.equal(parts[0].name, 'field')
    assert.equal(parts[0].text, 'hello')
  })

  it('enforces maxHeaderSize at every chunk size', () => {
    let message = createMultipartMessage(boundary, { first: 'hello', other: 'world' })
    let maxHeaderSize = 'Content-Disposition: form-data; name=first'.length

    for (let size = 1; size <= message.length; size++) {
      let chunks = createChunkedIterable(message, size)
      let parts = Array.from(parseMultipart(chunks, { boundary, maxHeaderSize }))
      assert.deepEqual(
        parts.map((part) => [part.name, part.text]),
        [
          ['first', 'hello'],
          ['other', 'world'],
        ],
      )
      assert.throws(
        () => Array.from(parseMultipart(chunks, { boundary, maxHeaderSize: maxHeaderSize - 1 })),
        MaxHeaderSizeExceededError,
      )
    }
  })

  it('enforces maxFileSize at the exact byte boundary', () => {
    let message = createMultipartMessage(boundary, {
      field1: 'hello',
      field2: 'world',
    })

    let parts = Array.from(
      parseMultipart(createChunkedIterable(message, 7), { boundary, maxFileSize: 5 }),
    )
    assert.deepEqual(
      parts.map((part) => part.text),
      ['hello', 'world'],
    )

    assert.throws(() => {
      Array.from(parseMultipart(createChunkedIterable(message, 7), { boundary, maxFileSize: 4 }))
    }, MaxFileSizeExceededError)
  })

  it('enforces maxParts at the exact part count boundary', () => {
    let twoParts = createMultipartMessage(boundary, {
      field1: 'value1',
      field2: 'value2',
    })
    let threeParts = createMultipartMessage(boundary, {
      field1: 'value1',
      field2: 'value2',
      field3: 'value3',
    })

    assert.equal(Array.from(parseMultipart(twoParts, { boundary, maxParts: 2 })).length, 2)
    assert.throws(() => {
      Array.from(parseMultipart(threeParts, { boundary, maxParts: 2 }))
    }, MaxPartsExceededError)
  })

  it('enforces maxTotalSize at the exact byte boundary for iterable input', () => {
    let message = createMultipartMessage(boundary, {
      field1: 'hello',
      field2: 'world',
    })

    let parts = Array.from(
      parseMultipart(createChunkedIterable(message, 7), { boundary, maxTotalSize: 10 }),
    )
    assert.deepEqual(
      parts.map((part) => part.text),
      ['hello', 'world'],
    )

    assert.throws(() => {
      Array.from(parseMultipart(createChunkedIterable(message, 7), { boundary, maxTotalSize: 9 }))
    }, MaxTotalSizeExceededError)
  })

  it('throws when the message is truncated mid-header or mid-body', () => {
    let message = createMultipartMessage(boundary, { field: 'hello world' })
    let midHeader = message.subarray(0, `--${boundary}\r\nContent-Disposition:`.length)
    let midBody = message.subarray(0, message.length - boundary.length - 6)

    for (let truncated of [midHeader, midBody]) {
      assert.throws(() => Array.from(parseMultipart(truncated, { boundary })), {
        name: 'MultipartParseError',
        message: 'Multipart stream not finished',
      })
    }
  })
})

describe('parseMultipartStream', () => {
  it('rejects an invalid closing suffix after yielding the final part in single-byte chunks', async () => {
    let message = concat([
      createMultipartMessage(boundary, { field: 'value' }),
      new TextEncoder().encode('X'),
    ])
    let parts: string[] = []

    await assert.rejects(
      async () => {
        for await (let part of parseMultipartStream(createChunkedStream(message, 1), {
          boundary,
        })) {
          parts.push(part.text)
        }
      },
      { name: 'MultipartParseError', message: 'Invalid multipart boundary ending' },
    )
    assert.deepEqual(parts, ['value'])
  })

  it('yields the final part for EOF and CRLF endings in single-byte chunks', async () => {
    for (let ending of ['', ' \t', '\r\nepilogue']) {
      let message = concat([
        createMultipartMessage(boundary, { field: 'value' }),
        new TextEncoder().encode(ending),
      ])
      let parts = []
      for await (let part of parseMultipartStream(createChunkedStream(message, 1), { boundary })) {
        parts.push(part.text)
      }
      assert.deepEqual(parts, ['value'])
    }
  })

  it('rejects invalid delimiter endings in single-byte chunks', async () => {
    let message = createMultipartMessage(boundary, {
      field: `value\r\n--${boundary}XYContent-Disposition: form-data; name="other"\r\n\r\nnext`,
    })
    let parts = []

    await assert.rejects(
      async () => {
        for await (let part of parseMultipartStream(createChunkedStream(message, 1), {
          boundary,
        })) {
          parts.push(part)
        }
      },
      {
        name: 'MultipartParseError',
        message: 'Invalid multipart boundary ending',
      },
    )
    assert.equal(parts.length, 0)
  })

  it('enforces maxParts and maxTotalSize', async () => {
    let threeParts = createMultipartMessage(boundary, { a: '1', b: '2', c: '3' })
    await assert.rejects(async () => {
      for await (let _ of parseMultipartStream(createChunkedStream(threeParts, 11), {
        boundary,
        maxParts: 2,
      })) {
        // ...
      }
    }, MaxPartsExceededError)

    let twoParts = createMultipartMessage(boundary, { field1: 'hello', field2: 'world' })
    await assert.rejects(async () => {
      for await (let _ of parseMultipartStream(createChunkedStream(twoParts, 7), {
        boundary,
        maxTotalSize: 9,
      })) {
        // ...
      }
    }, MaxTotalSizeExceededError)
  })
})

describe('MultipartPart', () => {
  it('distinguishes file uploads from text fields and prefers filename*', () => {
    let message = createMultipartMessage(boundary, {
      textField: 'hello',
      namedFile: {
        filename: 'fallback.txt',
        filenameSplat: "UTF-8''preferred%20%E2%9C%93.txt",
        mediaType: 'text/plain',
        content: 'file body',
      },
      binaryBlob: {
        mediaType: 'application/octet-stream',
        content: new Uint8Array([0, 1, 2, 255]),
      },
    })

    let parts = Array.from(parseMultipart(createChunkedIterable(message, 13), { boundary }))
    assert.equal(parts.length, 3)

    assert.equal(parts[0].isFile, false)
    assert.equal(parts[0].isText, true)
    assert.equal(parts[0].size, 5)

    assert.equal(parts[1].isFile, true)
    assert.equal(parts[1].isText, false)
    assert.equal(parts[1].filename, 'preferred ✓.txt')
    assert.equal(parts[1].size, 9)

    assert.equal(parts[2].isFile, true)
    assert.equal(parts[2].isText, false)
    assert.equal(parts[2].filename, undefined)
    assert.equal(parts[2].size, 4)
    assert.deepEqual(new Uint8Array(parts[2].arrayBuffer), new Uint8Array([0, 1, 2, 255]))
  })
})
