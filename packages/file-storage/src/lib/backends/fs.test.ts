import * as assert from '@remix-run/assert'
import { afterEach, beforeEach, describe, it } from '@remix-run/test'
import * as fs from 'node:fs'
import fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { parseFormData } from '@remix-run/form-data-parser'
import { parseFormData as parseFutureFormData } from '@remix-run/form-data-parser/future'
import { LazyFile } from '@remix-run/lazy-file'

import type { FileLike, FileStorage } from '../file-storage.ts'
import { createFsFileStorage } from './fs.ts'

// Compile-time API contract checks. These expressions are never executed, but TypeScript will
// fail this file if FileLike stops accepting native File/LazyFile values, or if the filesystem
// backend stops advertising LazyFile return values through FileStorage.
null as unknown as File satisfies FileLike
null as unknown as LazyFile satisfies FileLike
null as unknown as ReturnType<typeof createFsFileStorage> satisfies FileStorage<LazyFile>

function normalizeFileType(type: string): string {
  return new File([''], '', { type }).type
}

function findMetadataPath(directory: string): string {
  for (let subdir of fs.readdirSync(directory)) {
    let subdirPath = path.join(directory, subdir)
    if (!fs.statSync(subdirPath).isDirectory()) continue

    for (let entry of fs.readdirSync(subdirPath)) {
      if (entry.endsWith('.meta.json')) {
        return path.join(subdirPath, entry)
      }
    }
  }

  assert.fail('Expected metadata file')
}

function listEntries(directory: string): string[] {
  return fs
    .readdirSync(directory, { recursive: true })
    .map((entry) => String(entry))
    .sort()
}

describe('createFsFileStorage', () => {
  let tmpDir: string
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-file-storage-test-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('creates missing directories recursively and rejects file paths', async () => {
    let nestedDir = path.join(tmpDir, 'nested', 'storage')
    let storage = createFsFileStorage(nestedDir)
    await storage.set('hello', new File(['Hello!'], 'hello.txt', { type: 'text/plain' }))
    assert.equal(await (await storage.get('hello'))?.text(), 'Hello!')

    let filePath = path.join(tmpDir, 'not-a-directory')
    fs.writeFileSync(filePath, 'I am a file')
    assert.throws(
      () => createFsFileStorage(filePath),
      new Error(`Path "${filePath}" is not a directory`),
    )
  })

  it('stores, replaces, and removes files', async () => {
    let storage = createFsFileStorage(tmpDir)

    assert.equal(await storage.has('missing'), false)
    assert.equal(await storage.get('missing'), null)
    await storage.remove('missing')
    assert.deepEqual(await storage.list(), { cursor: undefined, files: [] })

    let file = new File(['Hello, world!'], 'hello.txt', {
      type: 'text/plain',
      lastModified: 1700000000000,
    })
    await storage.set('hello', file)
    assert.equal(await storage.has('hello'), true)
    assert.ok(listEntries(tmpDir).length > 0)

    let retrieved = await storage.get('hello')
    assert.ok(retrieved)
    assert.equal(retrieved instanceof LazyFile, true)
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
    assert.equal(stored instanceof LazyFile, true)
    assert.equal(stored.name, 'new.json')
    assert.equal(stored.type, replacement.type)
    assert.equal(stored.lastModified, 1700000000100)
    assert.equal(stored.size, 5)
    assert.equal(await stored.text(), 'short')
    assert.equal(await (await storage.get('hello'))?.text(), 'short')
    assert.deepEqual((await storage.list({ includeMetadata: true })).files, [
      {
        key: 'hello',
        name: 'new.json',
        size: 5,
        type: replacement.type,
        lastModified: 1700000000100,
      },
    ])

    await storage.remove('hello')
    assert.equal(await storage.has('hello'), false)
    assert.equal(await storage.get('hello'), null)
    assert.deepEqual(listEntries(tmpDir), [])
  })

  it('round-trips binary, empty, and special-character keys', async () => {
    let storage = createFsFileStorage(tmpDir)
    let bytes = new Uint8Array([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff])
    let specialKey = '../escape/../../file:name?*'

    await storage.set(
      'bin',
      new File([bytes], 'data.bin', { type: 'application/octet-stream', lastModified: 100 }),
    )
    await storage.set('empty', new File([], 'empty.bin', { lastModified: 200 }))
    await storage.set(specialKey, new File(['safe'], 'avatar.txt', { type: 'text/plain' }))
    await storage.set('users/bob/avatar', new File(['bob'], 'avatar.txt', { type: 'text/plain' }))

    let bin = await storage.get('bin')
    assert.ok(bin)
    assert.equal(bin.size, bytes.byteLength)
    assert.deepEqual(new Uint8Array(await bin.arrayBuffer()), bytes)

    let empty = await storage.get('empty')
    assert.ok(empty)
    assert.equal(empty.size, 0)
    assert.deepEqual(new Uint8Array(await empty.arrayBuffer()), new Uint8Array())

    let special = await storage.get(specialKey)
    let bob = await storage.get('users/bob/avatar')
    assert.ok(special && bob)
    assert.equal(await special.text(), 'safe')
    assert.equal(await bob.text(), 'bob')
    assert.equal(special.name, 'avatar.txt')
    assert.equal(bob.name, 'avatar.txt')
  })

  it('preserves the previous entry when an upload stream fails', async () => {
    let storage = createFsFileStorage(tmpDir)
    let original = new File(['original content'], 'original.txt', {
      type: 'text/plain',
      lastModified: 123,
    })
    await storage.set('file', original)
    let entries = listEntries(tmpDir)
    let failure = new Error('Upload interrupted')
    let upload = new LazyFile(
      {
        byteLength: 100_000,
        stream() {
          let sent = false
          return new ReadableStream({
            pull(controller) {
              if (sent) throw failure
              sent = true
              controller.enqueue(new Uint8Array(64 * 1024).fill(65))
            },
          })
        },
      },
      'replacement.txt',
    )

    await assert.rejects(async () => storage.set('file', upload), failure)

    let stored = await storage.get('file')
    assert.ok(stored)
    assert.equal(await stored.text(), 'original content')
    assert.equal(stored.name, original.name)
    assert.equal(stored.type, original.type)
    assert.equal(stored.lastModified, original.lastModified)
    assert.deepEqual(listEntries(tmpDir), entries)
  })

  it('preserves the previous entry when metadata staging fails', async (t) => {
    let storage = createFsFileStorage(tmpDir)
    await storage.set('file', new File(['original'], 'original.txt'))
    let entries = listEntries(tmpDir)
    let failure = new Error('Cannot create temporary metadata')
    let originalOpen = fsp.open
    let opens = 0
    t.mock.method(fsp, 'open', async (...args: Parameters<typeof fsp.open>) => {
      if (++opens === 2) throw failure
      return originalOpen(...args)
    })

    await assert.rejects(
      async () => storage.set('file', new File(['replacement'], 'new.txt')),
      failure,
    )

    let stored = await storage.get('file')
    assert.ok(stored)
    assert.equal(await stored.text(), 'original')
    assert.equal(stored.name, 'original.txt')
    assert.deepEqual(listEntries(tmpDir), entries)
  })

  it('retains new content with old metadata after a failed publication and repairs it on retry', async (t) => {
    let storage = createFsFileStorage(tmpDir)
    let original = new File(['old'], 'old.txt', { type: 'text/plain', lastModified: 123 })
    await storage.set('file', original)
    let metaPath = findMetadataPath(tmpDir)
    let failure = new Error('Metadata replacement failed')
    let originalRename = fsp.rename
    let rename = t.mock.method(fsp, 'rename', async (...args: Parameters<typeof fsp.rename>) => {
      if (args[1] === metaPath) throw failure
      return originalRename(...args)
    })
    let replacement = new File(['replacement content'], 'new.json', {
      type: 'application/json',
      lastModified: 456,
    })

    await assert.rejects(async () => storage.set('file', replacement), failure)
    assert.equal(
      listEntries(tmpDir).some((entry) => entry.endsWith('.upload')),
      false,
    )

    let stored = await storage.get('file')
    assert.ok(stored)
    assert.equal(await stored.text(), 'replacement content')
    assert.equal(stored.size, replacement.size)
    assert.equal(stored.name, original.name)
    assert.equal(stored.type, original.type)
    assert.equal(stored.lastModified, original.lastModified)
    assert.equal((await storage.list({ includeMetadata: true })).files[0].size, original.size)

    rename.mock.restore?.()
    let repaired = await storage.put('file', replacement)
    assert.equal(await repaired.text(), 'replacement content')
    assert.equal(repaired.name, replacement.name)
    assert.equal(repaired.type, replacement.type)
    assert.equal(repaired.lastModified, replacement.lastModified)
    assert.equal((await storage.list({ includeMetadata: true })).files[0].size, replacement.size)
  })

  it('keeps a new key unpublished when the metadata rename fails', async (t) => {
    let storage = createFsFileStorage(tmpDir)
    let failure = new Error('Metadata replacement failed')
    let originalRename = fsp.rename
    t.mock.method(fsp, 'rename', async (...args: Parameters<typeof fsp.rename>) => {
      if (String(args[1]).endsWith('.meta.json')) throw failure
      return originalRename(...args)
    })

    await assert.rejects(
      async () => storage.set('file', new File(['new content'], 'new.txt')),
      failure,
    )

    assert.equal(await storage.get('file'), null)
    assert.equal(await storage.has('file'), false)
    assert.deepEqual((await storage.list()).files, [])
    assert.equal(
      listEntries(tmpDir).some((entry) => entry.endsWith('.upload')),
      false,
    )
  })

  it('preserves separate content and metadata modes when replacing files', async () => {
    let storage = createFsFileStorage(tmpDir)
    await storage.set('file', new File(['original'], 'original.txt'))
    let metaPath = findMetadataPath(tmpDir)
    let dataPath = metaPath.replace(/\.meta\.json$/, '.dat')
    fs.chmodSync(dataPath, 0o640)
    fs.chmodSync(metaPath, 0o600)
    let dataMode = fs.statSync(dataPath).mode & 0o777
    let metaMode = fs.statSync(metaPath).mode & 0o777
    let previousUmask = process.umask(0o077)
    try {
      await storage.set('file', new File(['replacement'], 'new.txt'))
    } finally {
      process.umask(previousUmask)
    }

    assert.equal(fs.statSync(dataPath).mode & 0o777, dataMode)
    assert.equal(fs.statSync(metaPath).mode & 0o777, metaMode)
  })

  it('keeps the storage format readable and writable by older versions', async () => {
    let hash = Buffer.from(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode('file')),
    ).toString('hex')
    let directory = path.join(tmpDir, hash.slice(0, 2))
    let dataPath = path.join(directory, `${hash}.dat`)
    let metaPath = path.join(directory, `${hash}.meta.json`)
    fs.mkdirSync(directory)
    fs.writeFileSync(dataPath, 'old')
    fs.writeFileSync(
      metaPath,
      JSON.stringify({
        key: 'file',
        name: 'old.txt',
        type: 'text/plain',
        size: 3,
        lastModified: 123,
      }),
    )
    let storage = createFsFileStorage(tmpDir)
    assert.equal(await (await storage.get('file'))?.text(), 'old')

    await storage.put(
      'file',
      new File(['replacement'], 'new.txt', { type: 'text/plain', lastModified: 456 }),
    )

    assert.equal(fs.readFileSync(dataPath, 'utf-8'), 'replacement')
    assert.deepEqual(JSON.parse(fs.readFileSync(metaPath, 'utf-8')), {
      key: 'file',
      name: 'new.txt',
      type: normalizeFileType('text/plain'),
      size: 11,
      lastModified: 456,
    })
    assert.deepEqual(fs.readdirSync(directory).sort(), [`${hash}.dat`, `${hash}.meta.json`])
  })

  it('lists files with pagination, prefixes, and metadata', async () => {
    let storage = createFsFileStorage(tmpDir)
    let fileType = normalizeFileType('text/plain')
    let fixtures = [
      { key: 'a', name: 'a.txt', content: 'A', lastModified: 1001 },
      { key: 'b', name: 'b.txt', content: 'BB', lastModified: 1002 },
      { key: 'b/c', name: 'bc.txt', content: 'CCC', lastModified: 1003 },
      { key: 'b/d', name: 'bd.txt', content: 'DDDD', lastModified: 1004 },
      { key: 'c', name: 'c.txt', content: 'EEEEE', lastModified: 1005 },
    ]
    let byKey = <item extends { key: string }>(items: item[]) =>
      [...items].sort((a, b) => a.key.localeCompare(b.key))
    await Promise.all(
      fixtures.map((item) =>
        storage.set(
          item.key,
          new File([item.content], item.name, {
            type: 'text/plain',
            lastModified: item.lastModified,
          }),
        ),
      ),
    )

    let expectedKeys = fixtures.map(({ key }) => ({ key }))
    let all = await storage.list()
    assert.equal(all.cursor, undefined)
    assert.deepEqual(byKey(all.files), expectedKeys)

    let exact = await storage.list({ limit: 5 })
    assert.equal(exact.cursor, undefined)
    assert.deepEqual(byKey(exact.files), expectedKeys)

    assert.deepEqual(await storage.list({ limit: 0 }), { cursor: undefined, files: [] })
    assert.deepEqual(await storage.list({ cursor: 'nonexistent' }), {
      cursor: undefined,
      files: [],
    })

    let withMeta = await storage.list({ includeMetadata: true })
    assert.equal(withMeta.cursor, undefined)
    assert.deepEqual(
      byKey(withMeta.files),
      fixtures.map((item) => ({
        key: item.key,
        name: item.name,
        size: item.content.length,
        type: fileType,
        lastModified: item.lastModified,
      })),
    )

    let page1 = await storage.list({ limit: 2 })
    assert.notEqual(page1.cursor, undefined)
    assert.equal(page1.files.length, 2)

    let page2 = await storage.list({ cursor: page1.cursor })
    assert.equal(page2.cursor, undefined)
    assert.equal(page2.files.length, 3)
    assert.deepEqual(byKey([...page1.files, ...page2.files]), expectedKeys)

    let prefixed = await storage.list({ prefix: 'b' })
    assert.equal(prefixed.cursor, undefined)
    assert.deepEqual(byKey(prefixed.files), [{ key: 'b' }, { key: 'b/c' }, { key: 'b/d' }])

    let p1 = await storage.list({ prefix: 'b', limit: 2 })
    assert.notEqual(p1.cursor, undefined)
    assert.equal(p1.files.length, 2)

    let p2 = await storage.list({ prefix: 'b', limit: 2, cursor: p1.cursor })
    assert.equal(p2.cursor, undefined)
    assert.equal(p2.files.length, 1)
    assert.deepEqual(byKey([...p1.files, ...p2.files]), [
      { key: 'b' },
      { key: 'b/c' },
      { key: 'b/d' },
    ])
  })

  it('handles concurrent writes to different keys', async () => {
    let storage = createFsFileStorage(tmpDir)
    let file1 = new File(['Hello, world!'], 'hello1.txt', {
      type: 'text/plain',
      lastModified: 1700000000000,
    })
    let file2 = new File(['Hello, universe!'], 'hello2.txt', {
      type: 'text/plain',
      lastModified: 1700000000001,
    })
    await Promise.all([storage.set('one', file1), storage.set('two', file2)])

    let retrieved1 = await storage.get('one')
    let retrieved2 = await storage.get('two')
    assert.ok(retrieved1 && retrieved2)
    assert.equal(await retrieved1.text(), 'Hello, world!')
    assert.equal(retrieved1.name, 'hello1.txt')
    assert.equal(retrieved1.type, file1.type)
    assert.equal(retrieved1.lastModified, 1700000000000)
    assert.equal(retrieved1.size, 13)
    assert.equal(await retrieved2.text(), 'Hello, universe!')
    assert.equal(retrieved2.name, 'hello2.txt')
    assert.equal(retrieved2.type, file2.type)
    assert.equal(retrieved2.lastModified, 1700000000001)
    assert.equal(retrieved2.size, 16)
  })

  describe('integration with form-data-parser', () => {
    it('stores streaming uploads from the future parser', async () => {
      let storage = createFsFileStorage(tmpDir)
      let body = new FormData()
      body.set('avatar', new File(['new avatar'], 'avatar.txt', { type: 'text/plain' }))
      let request = new Request('http://example.com', { method: 'POST', body })

      let formData = await parseFutureFormData(request, async (file) => {
        assert.throws(() => file.size, /not known until its contents have been read/)
        await storage.set('avatar', file)
        return 'avatar'
      })

      assert.equal(formData.get('avatar'), 'avatar')
      let stored = await storage.get('avatar')
      assert.ok(stored)
      assert.equal(await stored.text(), 'new avatar')
      assert.equal(stored.name, 'avatar.txt')
      assert.equal(stored.type, normalizeFileType('text/plain'))
      assert.equal(stored.size, 10)
      assert.equal((await storage.list({ includeMetadata: true })).files[0].size, 10)
    })

    it('stores and lists file uploads', async () => {
      let storage = createFsFileStorage(tmpDir)
      let fileType = normalizeFileType('text/plain')
      let body = new FormData()
      body.set('hello', new File(['Hello, world!'], 'hello.txt', { type: 'text/plain' }))
      let request = new Request('http://example.com', { method: 'POST', body })

      await parseFormData(request, async (file) => {
        await storage.set('hello', file)
      })

      assert.equal(await storage.has('hello'), true)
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
