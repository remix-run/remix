import * as assert from '@remix-run/assert'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, it } from '@remix-run/test'

import { openLazyFile, writeFile } from './fs.ts'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-test-'))
})

afterEach(() => {
  if (tmpDir) {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

function createTestFile(filename: string, content: string | Uint8Array = 'test content'): string {
  let filePath = path.join(tmpDir, filename)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
  return filePath
}

function createPatternedBytes(size: number): Uint8Array {
  let bytes = new Uint8Array(size)
  for (let i = 0; i < size; i++) {
    bytes[i] = (i * 31 + (i >> 8)) & 0xff
  }
  return bytes
}

describe('openLazyFile', () => {
  it('opens a file with inferred metadata and reads content', async () => {
    let txtPath = createTestFile('test.txt', 'hello world')
    let htmlPath = createTestFile('test.html', '<html></html>')
    let jsonPath = createTestFile('test.json', '{}')
    let unknownPath = createTestFile('test.unknownext', 'raw')
    let stats = fs.statSync(txtPath)

    let lazyFile = openLazyFile(txtPath)

    assert.equal(lazyFile.name, txtPath)
    assert.equal(lazyFile.size, 11)
    assert.equal(lazyFile.type, 'text/plain')
    assert.equal(lazyFile.lastModified, stats.mtimeMs)
    assert.equal(await lazyFile.text(), 'hello world')
    assert.deepEqual(
      new Uint8Array(await lazyFile.arrayBuffer()),
      new TextEncoder().encode('hello world'),
    )

    assert.equal(openLazyFile(htmlPath).type, 'text/html')
    assert.equal(openLazyFile(jsonPath).type, 'application/json')
    assert.equal(openLazyFile(unknownPath).type, '')
  })

  it('overrides metadata via options', () => {
    let filePath = createTestFile('test.txt', 'content')
    let customTime = 1_700_000_000_000

    let lazyFile = openLazyFile(filePath, {
      name: 'custom.txt',
      type: 'application/custom',
      lastModified: customTime,
    })

    assert.equal(lazyFile.name, 'custom.txt')
    assert.equal(lazyFile.type, 'application/custom')
    assert.equal(lazyFile.lastModified, customTime)
  })

  it('streams byte ranges via slice()', async () => {
    let filePath = createTestFile('range.txt', '0123456789abcdef')
    let lazyFile = openLazyFile(filePath)

    assert.equal(await lazyFile.slice(0, 5).text(), '01234')
    assert.equal(await lazyFile.slice(5, 10).text(), '56789')
    assert.equal(await lazyFile.slice(10).text(), 'abcdef')
  })

  it('handles empty files', async () => {
    let filePath = createTestFile('empty.txt', '')
    let lazyFile = openLazyFile(filePath)

    assert.equal(lazyFile.size, 0)
    assert.equal(await lazyFile.text(), '')
  })

  it('streams multi-chunk files in exact byte order', async () => {
    let expected = createPatternedBytes(150_000)
    let filePath = createTestFile('large.bin', expected)
    let lazyFile = openLazyFile(filePath)
    let chunks: Uint8Array[] = []

    for await (let chunk of lazyFile.stream()) {
      chunks.push(chunk)
    }

    assert.equal(lazyFile.size, expected.byteLength)
    assert.ok(chunks.length > 1)
    assert.deepEqual(new Uint8Array(Buffer.concat(chunks)), expected)
  })

  it('closes the file when a stream is canceled after a partial read', async (t) => {
    let filePath = createTestFile('large.txt', 'x'.repeat(1024 * 1024))
    let destroy = t.mock.method(fs.ReadStream.prototype, 'destroy')

    let reader = openLazyFile(filePath).stream().getReader()
    await reader.read()
    await reader.cancel()

    let streams = new Set(destroy.mock.calls.map((call) => call.result as fs.ReadStream))
    assert.equal(streams.size, 1)
    let [readStream] = streams
    assert.equal(readStream.path, filePath)
    assert.equal(readStream.closed, true)
  })

  it('does not open the file until the stream is read', async (t) => {
    let filePath = createTestFile('test.txt', 'hello world')
    let construct = t.mock.method(fs.ReadStream.prototype, '_construct')

    let reader = openLazyFile(filePath).stream().getReader()
    assert.equal(construct.mock.callCount(), 0)

    let { value } = await reader.read()
    assert.equal(construct.mock.callCount(), 1)
    assert.equal(new TextDecoder().decode(value), 'hello world')
    assert.equal((await reader.read()).done, true)
  })

  it('handles empty slices as empty content', async () => {
    let filePath = createTestFile('test.txt', 'hello world')
    let lazyFile = openLazyFile(filePath)

    assert.equal(await lazyFile.slice(0, 0).text(), '')
    assert.equal(await lazyFile.slice(3, 3).text(), '')
    assert.equal(await lazyFile.slice(8, 2).text(), '')
    assert.equal(await lazyFile.slice(lazyFile.size).text(), '')
    assert.equal(await lazyFile.slice(0, 5).text(), 'hello')

    let emptyPath = createTestFile('empty.txt', '')
    assert.equal(await openLazyFile(emptyPath).slice().text(), '')
  })

  it('throws for non-existent paths and directories', () => {
    let nonExistentPath = path.join(tmpDir, 'nonexistent.txt')
    assert.throws(
      () => openLazyFile(nonExistentPath),
      (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
    )

    let dirPath = path.join(tmpDir, 'testdir')
    fs.mkdirSync(dirPath)
    assert.throws(
      () => openLazyFile(dirPath),
      (error: Error) => error.message === `Path "${dirPath}" is not a file`,
    )
  })
})

describe('writeFile', () => {
  it('writes to a path, file descriptor, and FileHandle', async () => {
    let sourcePath = createTestFile('source.txt', 'test content')
    let lazyFile = openLazyFile(sourcePath)

    let pathDest = path.join(tmpDir, 'path-dest.txt')
    await writeFile(pathDest, lazyFile)
    assert.equal(fs.readFileSync(pathDest, 'utf-8'), 'test content')

    let fdDest = path.join(tmpDir, 'fd-dest.txt')
    let fd = fs.openSync(fdDest, 'w')
    await writeFile(fd, lazyFile)
    assert.equal(fs.readFileSync(fdDest, 'utf-8'), 'test content')

    let handleDest = path.join(tmpDir, 'handle-dest.txt')
    let handle = await fsp.open(handleDest, 'w')
    await writeFile(handle, new Blob(['from blob']))
    await handle.close()
    assert.equal(fs.readFileSync(handleDest, 'utf-8'), 'from blob')
  })

  it('writes empty and binary files without corruption', async () => {
    let emptyDest = path.join(tmpDir, 'empty.dat')
    await writeFile(emptyDest, new Blob([]))
    assert.equal(fs.readFileSync(emptyDest).byteLength, 0)

    let binaryData = new Uint8Array([0x00, 0x01, 0x02, 0xff, 0xfe, 0xfd])
    let sourcePath = createTestFile('binary.dat', binaryData)
    let binaryDest = path.join(tmpDir, 'dest.dat')
    await writeFile(binaryDest, openLazyFile(sourcePath))
    assert.deepEqual(new Uint8Array(fs.readFileSync(binaryDest)), binaryData)
  })

  it('writes multi-chunk files with backpressure in exact byte order', async () => {
    let expected = createPatternedBytes(150_000)
    let sourcePath = createTestFile('large.bin', expected)
    let destPath = path.join(tmpDir, 'large-dest.bin')

    await writeFile(destPath, openLazyFile(sourcePath))

    assert.deepEqual(new Uint8Array(fs.readFileSync(destPath)), expected)
  })

  it('rejects when destination parent directory does not exist', async () => {
    let destPath = path.join(tmpDir, 'missing', 'dir', 'dest.txt')

    await assert.rejects(
      () => writeFile(destPath, new Blob(['content'])),
      (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
    )
  })

  it('rejects when the source stream fails', async () => {
    let destPath = path.join(tmpDir, 'dest.txt')

    await assert.rejects(
      () =>
        writeFile(destPath, {
          stream() {
            let sent = false
            return new ReadableStream({
              pull(controller) {
                if (!sent) {
                  sent = true
                  controller.enqueue(new Uint8Array([1, 2, 3]))
                } else {
                  controller.error(new Error('stream failed'))
                }
              },
            })
          },
        }),
      (error: Error) => error.message === 'stream failed',
    )
  })
})
