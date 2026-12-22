import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { parseFormData } from '@remix-run/form-data-parser'

import type { FileStorage } from '../file-storage.ts'
import { createMemoryFileStorage } from './memory.ts'

// Compile-time API contract check. This expression is never executed, but TypeScript will fail
// this file if the memory backend stops advertising native File return values through FileStorage.
null as unknown as ReturnType<typeof createMemoryFileStorage> satisfies FileStorage<File>

// Native File normalizes some MIME types differently across runtimes (for example
// Bun adds charset for text types and rewrites application/javascript), so derive
// the input type from the current runtime before asserting the response headers.
function normalizeFileType(type: string): string {
  return new File([''], '', { type }).type
}

describe('createMemoryFileStorage', () => {
  it('stores, replaces, and removes files', async () => {
    let storage = createMemoryFileStorage()

    assert.equal(storage.has('missing'), false)
    assert.equal(storage.get('missing'), null)
    storage.remove('missing')
    assert.deepEqual(await storage.list(), { cursor: undefined, files: [] })

    let file = new File(['Hello, world!'], 'hello.txt', {
      type: 'text/plain',
      lastModified: 1700000000000,
    })
    await storage.set('hello', file)
    assert.equal(storage.has('hello'), true)

    let retrieved = await storage.get('hello')
    assert.ok(retrieved)
    assert.equal(retrieved instanceof File, true)
    assert.equal(retrieved.name, 'hello.txt')
    assert.equal(retrieved.type, file.type)
    assert.equal(retrieved.lastModified, 1700000000000)
    assert.equal(retrieved.size, 13)
    assert.equal(await retrieved.text(), 'Hello, world!')

    let replacement = new File(['short'], 'new.json', {
      type: 'application/json',
      lastModified: 1700000000100,
    })
    let stored = await storage.put('hello', replacement)
    assert.equal(stored instanceof File, true)
    assert.equal(stored.name, 'new.json')
    assert.equal(stored.type, replacement.type)
    assert.equal(stored.lastModified, 1700000000100)
    assert.equal(stored.size, 5)
    assert.equal(await stored.text(), 'short')
    assert.equal(await (await storage.get('hello'))?.text(), 'short')
    assert.deepEqual(await storage.list(), { cursor: undefined, files: [{ key: 'hello' }] })

    storage.remove('hello')
    assert.equal(storage.has('hello'), false)
    assert.equal(storage.get('hello'), null)
  })

  it('round-trips binary and empty files', async () => {
    let storage = createMemoryFileStorage()
    let bytes = new Uint8Array([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff])
    await storage.set(
      'bin',
      new File([bytes], 'data.bin', { type: 'application/octet-stream', lastModified: 100 }),
    )
    await storage.set('empty', new File([], 'empty.bin', { lastModified: 200 }))

    let bin = await storage.get('bin')
    assert.ok(bin)
    assert.equal(bin.size, bytes.byteLength)
    assert.deepEqual(new Uint8Array(await bin.arrayBuffer()), bytes)

    let empty = await storage.get('empty')
    assert.ok(empty)
    assert.equal(empty.size, 0)
    assert.deepEqual(new Uint8Array(await empty.arrayBuffer()), new Uint8Array())
  })

  it('lists files with pagination, prefixes, and metadata', async () => {
    let storage = createMemoryFileStorage()
    let fileType = normalizeFileType('text/plain')
    let fixtures = [
      { key: 'a', name: 'a.txt', content: 'A', lastModified: 1001 },
      { key: 'b', name: 'b.txt', content: 'BB', lastModified: 1002 },
      { key: 'b/c', name: 'bc.txt', content: 'CCC', lastModified: 1003 },
      { key: 'b/d', name: 'bd.txt', content: 'DDDD', lastModified: 1004 },
      { key: 'c', name: 'c.txt', content: 'EEEEE', lastModified: 1005 },
    ]
    for (let item of fixtures) {
      await storage.set(
        item.key,
        new File([item.content], item.name, {
          type: 'text/plain',
          lastModified: item.lastModified,
        }),
      )
    }

    let expectedKeys = fixtures.map(({ key }) => ({ key }))
    let all = await storage.list()
    assert.deepEqual(all, { cursor: undefined, files: expectedKeys })
    assert.deepEqual(await storage.list({ limit: 5 }), all)
    assert.deepEqual(await storage.list({ limit: 0 }), { cursor: undefined, files: [] })
    assert.deepEqual(await storage.list({ cursor: 'nonexistent' }), {
      cursor: undefined,
      files: [],
    })

    let withMeta = await storage.list({ includeMetadata: true })
    assert.deepEqual(withMeta, {
      cursor: undefined,
      files: fixtures.map((item) => ({
        key: item.key,
        name: item.name,
        size: item.content.length,
        type: fileType,
        lastModified: item.lastModified,
      })),
    })

    let page1 = await storage.list({ limit: 2 })
    assert.notEqual(page1.cursor, undefined)
    assert.deepEqual(page1.files, expectedKeys.slice(0, 2))

    let page2 = await storage.list({ cursor: page1.cursor })
    assert.deepEqual(page2, { cursor: undefined, files: expectedKeys.slice(2) })

    assert.deepEqual(await storage.list({ prefix: 'b' }), {
      cursor: undefined,
      files: [{ key: 'b' }, { key: 'b/c' }, { key: 'b/d' }],
    })

    let p1 = await storage.list({ prefix: 'b', limit: 2 })
    assert.notEqual(p1.cursor, undefined)
    assert.deepEqual(p1.files, [{ key: 'b' }, { key: 'b/c' }])

    let p2 = await storage.list({ prefix: 'b', limit: 2, cursor: p1.cursor })
    assert.deepEqual(p2, { cursor: undefined, files: [{ key: 'b/d' }] })
  })

  describe('integration with form-data-parser', () => {
    it('stores and lists file uploads', async () => {
      let storage = createMemoryFileStorage()
      let fileType = normalizeFileType('text/plain')
      let body = new FormData()
      body.set('a', new File(['Hello, world!'], 'hello.txt', { type: 'text/plain' }))
      let request = new Request('http://example.com', { method: 'POST', body })

      await parseFormData(request, async (file) => {
        await storage.put('hello', file)
      })

      assert.equal(storage.has('hello'), true)
      let stored = await storage.get('hello')
      assert.ok(stored)
      assert.equal(await stored.text(), 'Hello, world!')

      let { files } = await storage.list({ includeMetadata: true })
      assert.equal(files.length, 1)
      assert.equal(files[0].key, 'hello')
      assert.equal(files[0].name, 'hello.txt')
      assert.equal(files[0].size, 13)
      assert.equal(files[0].type, fileType)
      assert.equal(typeof files[0].lastModified, 'number')
      assert.ok(files[0].lastModified > 0)
    })
  })
})
