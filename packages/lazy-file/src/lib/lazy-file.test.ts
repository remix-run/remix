import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { type LazyContent, LazyBlob, LazyFile } from './lazy-file.ts'

// Compile-time API contract checks. These expressions are never executed, but TypeScript will
// fail this file if LazyBlob or LazyFile stop satisfying the native Blob/File interfaces.
null as unknown as LazyBlob satisfies Blob
null as unknown as LazyFile satisfies File

// Native File/Blob normalizes some MIME types differently across runtimes (for example
// Bun adds charset for text types and rewrites application/javascript), so derive
// the input type from the current runtime before asserting the response headers.
function normalizeFileOrBlobType(type: string): string {
  return new File([''], '', { type }).type
}

function createLazyContent(
  value = '',
  options?: { chunkSize?: number; onStream?: (start?: number, end?: number) => void },
): LazyContent {
  let buffer = new TextEncoder().encode(value)
  let chunkSize = options?.chunkSize
  return {
    byteLength: buffer.byteLength,
    stream(start, end) {
      options?.onStream?.(start, end)
      let slice = buffer.subarray(start ?? 0, end ?? buffer.byteLength)
      return new ReadableStream({
        start(controller) {
          if (chunkSize != null && chunkSize > 0) {
            for (let offset = 0; offset < slice.byteLength; offset += chunkSize) {
              controller.enqueue(slice.subarray(offset, offset + chunkSize))
            }
          } else {
            controller.enqueue(slice)
          }
          controller.close()
        },
      })
    },
  }
}

async function readStreamText(stream: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<string> {
  let decoder = new TextDecoder()
  let result = ''
  for await (let chunk of stream) {
    result += decoder.decode(chunk, { stream: true })
  }
  return result + decoder.decode()
}

describe('LazyBlob', () => {
  it('exposes size, type, defaults, instanceof, and Symbol.toStringTag', () => {
    let blob = new LazyBlob(createLazyContent('X'.repeat(100)), { type: 'text/plain' })
    assert.equal(blob.size, 100)
    assert.equal(blob.type, 'text/plain')
    assert.equal(blob instanceof Blob, false)
    assert.equal(Object.prototype.toString.call(blob), '[object LazyBlob]')

    assert.equal(new LazyBlob(['hello']).type, '')
  })

  it('maintains parity across stream(), text(), bytes(), and arrayBuffer() for multi-byte UTF-8 and multi-chunk streams', async () => {
    let text = 'héllo 🌍 world'
    let expectedBytes = new TextEncoder().encode(text)
    let blob = new LazyBlob(createLazyContent(text, { chunkSize: 3 }))

    let buffer = await blob.arrayBuffer()
    assert.equal(blob.size, expectedBytes.byteLength)
    assert.equal(await readStreamText(blob.stream()), text)
    assert.equal(await blob.text(), text)
    assert.deepEqual(await blob.bytes(), expectedBytes)
    assert.equal(buffer instanceof ArrayBuffer, true)
    assert.equal(buffer.byteLength, expectedBytes.byteLength)
    assert.deepEqual(new Uint8Array(buffer), expectedBytes)
  })

  it('does not read LazyContent until consumed and supports multiple reads', async () => {
    let calls: [number | undefined, number | undefined][] = []
    let content = createLazyContent('hello world', {
      onStream: (start, end) => calls.push([start, end]),
    })

    let blob = new LazyBlob(content)
    let slice = blob.slice(0, 5)
    assert.deepEqual(calls, [])

    assert.equal(await blob.text(), 'hello world')
    assert.equal(await slice.text(), 'hello')
    assert.equal(await blob.text(), 'hello world')
    assert.deepEqual(calls, [
      [undefined, undefined],
      [0, 5],
      [undefined, undefined],
    ])
  })

  it('supports string, ArrayBuffer, ArrayBufferView, Blob, LazyBlob, and LazyFile parts', async () => {
    let encoder = new TextEncoder()
    let offsetView = new Uint8Array(encoder.encode('__view__').buffer, 2, 4)
    let dataView = new DataView(encoder.encode('!data!').buffer, 1, 4)
    let blob = new LazyBlob([
      'str:',
      encoder.encode('buf').buffer,
      ':',
      offsetView,
      ':',
      dataView,
      ':',
      new Blob(['blob']),
      ':',
      new LazyBlob(['lazy']),
      ':',
      new LazyFile(['file'], 'a.txt'),
    ])

    let expected = 'str:buf:view:data:blob:lazy:file'
    assert.equal(blob.size, expected.length)
    assert.equal(await blob.text(), expected)
  })

  it('handles empty parts', async () => {
    let blob = new LazyBlob([])
    assert.equal(blob.size, 0)
    assert.equal(await blob.text(), '')
    assert.deepEqual(await blob.bytes(), new Uint8Array(0))
    assert.equal((await blob.arrayBuffer()).byteLength, 0)
  })

  it('skips out-of-range parts when streaming a sliced multi-part LazyBlob', async () => {
    let streamed: string[] = []
    let part = (name: string, text: string) =>
      new LazyBlob(createLazyContent(text, { onStream: () => streamed.push(name) }))

    let blob = new LazyBlob([
      part('part1', 'aaaaa'),
      part('part2', 'bbbbb'),
      part('part3', 'ccccc'),
    ])
    let slice = blob.slice(6, 9)

    assert.equal(slice.size, 3)
    assert.equal(await slice.text(), 'bbb')
    assert.deepEqual(streamed, ['part2'])
  })

  it('reads native Blob parts without ReadableStream async iteration', async (t) => {
    t.mock.property(ReadableStream.prototype, Symbol.asyncIterator, undefined)
    let blob = new LazyBlob([new Blob(['hello']), ' world'])
    assert.equal(await blob.text(), 'hello world')
  })

  it('cancels a Blob part stream and releases its reader when a slice ends early', async (t) => {
    t.mock.property(ReadableStream.prototype, Symbol.asyncIterator, undefined)
    let cancelled = false
    let stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('hello'))
      },
      cancel() {
        cancelled = true
      },
    })
    let part = new LazyBlob({ byteLength: 10, stream: () => stream })
    let blob = new LazyBlob([part]).slice(0, 3)

    assert.equal(await blob.text(), 'hel')
    assert.equal(cancelled, true)
    assert.equal(stream.locked, false)
  })

  it('preserves read errors and releases the stream reader', async (t) => {
    t.mock.property(ReadableStream.prototype, Symbol.asyncIterator, undefined)
    let error = new Error('read failed')
    let stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.error(error)
      },
    })
    let blob = new LazyBlob({ byteLength: 1, stream: () => stream })

    await assert.rejects(blob.text(), error)
    assert.equal(stream.locked, false)
  })

  it('converts to a native Blob via toBlob()', async () => {
    let blobType = normalizeFileOrBlobType('text/plain')
    let blob = await new LazyBlob(createLazyContent('hello world'), { type: blobType }).toBlob()

    assert.equal(blob instanceof Blob, true)
    assert.equal(blob.size, 11)
    assert.equal(blob.type, blobType)
    assert.equal(await blob.text(), 'hello world')
  })

  it('slices content with default/custom type, no-arg copy, nested slices, and options.range', async () => {
    let blob = new LazyBlob(createLazyContent('hello world'), { type: 'text/plain' })

    let head = blob.slice(0, 5)
    assert.equal(head instanceof LazyBlob, true)
    assert.equal(head.size, 5)
    assert.equal(head.type, '')
    assert.equal(await head.text(), 'hello')

    let typed = blob.slice(6, 11, 'application/octet-stream')
    assert.equal(typed.type, 'application/octet-stream')
    assert.equal(await typed.text(), 'world')

    let copy = blob.slice()
    assert.equal(copy.size, 11)
    assert.equal(copy.type, '')
    assert.equal(await copy.text(), 'hello world')

    let ranged = new LazyBlob(createLazyContent('0123456789'), { range: { start: 2, end: 8 } })
    assert.equal(ranged.size, 6)
    assert.equal(await ranged.text(), '234567')

    let nested = ranged.slice(1, -1)
    assert.equal(nested.size, 4)
    assert.equal(await nested.text(), '3456')

    let chained = new LazyBlob(createLazyContent('0123456789')).slice(2, 8).slice(1, 4)
    assert.equal(chained.size, 3)
    assert.equal(await chained.text(), '345')
  })

  it('throws a TypeError from toString() to prevent misuse with Response', () => {
    let blob = new LazyBlob(createLazyContent('hello'), { type: 'text/plain' })
    assert.throws(() => blob.toString(), {
      name: 'TypeError',
      message:
        'Cannot convert LazyBlob to string. Use .stream() to get a ReadableStream for Response and other streaming APIs, or .toBlob() for non-streaming APIs that require a complete Blob (e.g. FormData). Always prefer .stream() when possible.',
    })
  })
})

describe('LazyFile', () => {
  it('exposes File metadata, defaults, instanceof, and Symbol.toStringTag', (t) => {
    let now = 1_700_000_000_000
    t.useFakeTimers({ now })

    let lazyFile = new LazyFile(createLazyContent('X'.repeat(100)), 'example.txt', {
      type: 'text/plain',
      lastModified: 1_600_000_000_000,
    })
    assert.equal(lazyFile.name, 'example.txt')
    assert.equal(lazyFile.size, 100)
    assert.equal(lazyFile.type, 'text/plain')
    assert.equal(lazyFile.lastModified, 1_600_000_000_000)
    assert.equal(lazyFile.webkitRelativePath, '')
    assert.equal(lazyFile instanceof File, false)
    assert.equal(Object.prototype.toString.call(lazyFile), '[object LazyFile]')

    let defaults = new LazyFile(['hello'], 'hello.txt')
    assert.equal(defaults.type, '')
    assert.equal(defaults.lastModified, now)
  })

  it('supports Blob, LazyFile, and string parts and slices across them', async () => {
    let parts = [
      new Blob(['  hello '], { type: 'text/plain' }),
      'world',
      new LazyFile(['!'], 'bang.txt'),
      new Blob(['  '], { type: 'text/plain' }),
      'extra stuff',
    ]
    let lazyFile = new LazyFile(parts, 'hello.txt', { type: 'text/plain' })
    assert.equal(lazyFile.size, 27)
    assert.equal(await lazyFile.slice(2, -13).text(), 'hello world!')
  })

  it("returns the file's contents via stream(), text(), bytes(), and arrayBuffer()", async () => {
    let text = 'hello world'
    let expectedBytes = new TextEncoder().encode(text)
    let lazyFile = new LazyFile(createLazyContent(text), 'hello.txt', { type: 'text/plain' })

    assert.equal(await readStreamText(lazyFile.stream()), text)
    assert.equal(await lazyFile.text(), text)
    assert.deepEqual(await lazyFile.bytes(), expectedBytes)
    assert.deepEqual(new Uint8Array(await lazyFile.arrayBuffer()), expectedBytes)
  })

  it('converts to native File and Blob via toFile() and toBlob()', async () => {
    let lastModified = 1_700_000_000_000
    let fileType = normalizeFileOrBlobType('text/plain')
    let lazyFile = new LazyFile(createLazyContent('hello world'), 'hello.txt', {
      type: fileType,
      lastModified,
    })

    let file = await lazyFile.toFile()
    assert.equal(file instanceof File, true)
    assert.equal(file.name, 'hello.txt')
    assert.equal(file.size, 11)
    assert.equal(file.type, fileType)
    assert.equal(file.lastModified, lastModified)
    assert.equal(await file.text(), 'hello world')

    let blob = await lazyFile.toBlob()
    assert.equal(blob instanceof Blob, true)
    assert.equal(blob.size, 11)
    assert.equal(blob.type, fileType)
    assert.equal(await blob.text(), 'hello world')
  })

  it('slice() handles full, out-of-bounds, and inverted slices', async () => {
    let lazyFile = new LazyFile(['hello world'], 'hello.txt', { type: 'text/plain' })

    let full = lazyFile.slice(0)
    assert.equal(full instanceof LazyBlob, true)
    assert.equal(full.size, lazyFile.size)
    assert.equal(full.type, '')
    assert.equal(await full.text(), 'hello world')

    let pastEnd = lazyFile.slice(100)
    assert.equal(pastEnd.size, 0)
    assert.equal(await pastEnd.text(), '')

    let inverted = lazyFile.slice(5, 0)
    assert.equal(inverted.size, 0)
    assert.equal(await inverted.text(), '')
  })

  it('slice() requests the resolved byte range from LazyContent.stream() and returns matching content', async () => {
    let data = Array.from({ length: 10 }, (_, i) => String(i).repeat(10)).join('')
    let ranges: [number | undefined, number | undefined][] = []
    let content = createLazyContent(data, { onStream: (start, end) => ranges.push([start, end]) })
    let lazyFile = new LazyFile(content, 'example.txt', { type: 'text/plain' })

    let positive = lazyFile.slice(10, 20)
    assert.deepEqual(ranges, [])
    assert.equal(await positive.text(), '1'.repeat(10))
    assert.equal(await lazyFile.slice(-10).text(), '9'.repeat(10))
    assert.equal(await lazyFile.slice(0, -10).text(), data.slice(0, 90))
    assert.equal(await lazyFile.slice(-20, -10).text(), '8'.repeat(10))
    assert.equal(await lazyFile.slice(20, 10).text(), '')
    assert.equal(await lazyFile.slice(20, 80).slice(-20, -10).text(), '6'.repeat(10))
    assert.deepEqual(ranges, [
      [10, 20],
      [90, 100],
      [0, 90],
      [80, 90],
      [20, 20],
      [60, 70],
    ])
  })

  it('throws a TypeError from toString() to prevent misuse with Response', () => {
    let lazyFile = new LazyFile(createLazyContent('hello'), 'hello.txt', { type: 'text/plain' })
    assert.throws(() => lazyFile.toString(), {
      name: 'TypeError',
      message:
        'Cannot convert LazyFile to string. Use .stream() to get a ReadableStream for Response and other streaming APIs, or .toFile()/.toBlob() for non-streaming APIs that require a complete File/Blob (e.g. FormData). Always prefer .stream() when possible.',
    })
  })
})
