import * as assert from '@remix-run/assert'
import * as net from 'node:net'
import { afterEach, beforeEach, describe, it } from '@remix-run/test'

import { createMemcacheClient } from './memcache-client.ts'

const MAX_RELATIVE_EXPIRATION_SECONDS = 60 * 60 * 24 * 30

type FakeMemcacheEntry = {
  value: Buffer
  exptime: number
}

type FakeMemcacheServerOptions = {
  rawGetResponse?: Buffer | Buffer[] | 'close'
  getResponseKey?: string
  setResponse?: string
  deleteResponse?: string
}

type FakeMemcacheServer = {
  address: string
  store: Map<string, FakeMemcacheEntry>
  received: string[]
  options: FakeMemcacheServerOptions
  close: () => Promise<void>
}

describe('memcache client', () => {
  let server: FakeMemcacheServer

  beforeEach(async () => {
    server = await startFakeMemcacheServer()
  })

  afterEach(async () => {
    await server.close()
  })

  it('sets, reads, overwrites, and deletes values', async () => {
    let client = createMemcacheClient(server.address)

    assert.equal(await client.get('missing-key'), null)

    await client.set('test-key', 'hello', 0)
    assert.equal(await client.get('test-key'), 'hello')

    await client.set('test-key', 'updated', 0)
    assert.equal(await client.get('test-key'), 'updated')

    await client.delete('test-key')
    assert.equal(await client.get('test-key'), null)

    // Deleting a missing key returns NOT_FOUND and should resolve cleanly
    await client.delete('missing-key')
  })

  it('preserves multi-byte UTF-8 values and protocol delimiters', async () => {
    let client = createMemcacheClient(server.address)
    let value = 'héllo 🎉\r\nEND\r\nworld'

    await client.set('utf8-key', value, 0)
    assert.equal(await client.get('utf8-key'), value)
  })

  it('reassembles chunked get responses across TCP packets', async () => {
    let client = createMemcacheClient(server.address)
    server.options.rawGetResponse = [
      Buffer.from('VALUE test-key'),
      Buffer.from(' 0 5\r\nhe'),
      Buffer.from('llo\r\nE'),
      Buffer.from('ND\r\n'),
    ]

    assert.equal(await client.get('test-key'), 'hello')
  })

  it('encodes relative and absolute expiration times', async (t) => {
    t.mock.method(Date, 'now', () => 1_700_000_000_999)
    let client = createMemcacheClient(server.address)

    await client.set('none', 'v', 0)
    await client.set('relative', 'v', 60)
    await client.set('max-relative', 'v', MAX_RELATIVE_EXPIRATION_SECONDS)
    await client.set('absolute', 'v', MAX_RELATIVE_EXPIRATION_SECONDS + 1)

    assert.equal(server.store.get('none')?.exptime, 0)
    assert.equal(server.store.get('relative')?.exptime, 60)
    assert.equal(server.store.get('max-relative')?.exptime, MAX_RELATIVE_EXPIRATION_SECONDS)
    assert.equal(
      server.store.get('absolute')?.exptime,
      1_700_000_000 + MAX_RELATIVE_EXPIRATION_SECONDS + 1,
    )
  })

  it('throws for invalid server addresses', () => {
    assert.throws(() => createMemcacheClient(''), /host is required/)
    assert.throws(() => createMemcacheClient('127.0.0.1/path'), /Expected format "host:port"/)
    assert.throws(() => createMemcacheClient('user@127.0.0.1:11211'), /Expected format "host:port"/)
    assert.throws(() => createMemcacheClient(':11211'), /Expected format "host:port"/)
    assert.throws(() => createMemcacheClient('127.0.0.1:65536'), /Expected format "host:port"/)
    assert.throws(() => createMemcacheClient('127.0.0.1:0'), /Invalid Memcache port/)
  })

  it('rejects malformed or truncated get responses', async () => {
    let client = createMemcacheClient(server.address)

    server.options.rawGetResponse = Buffer.from('BROKEN\r\n')
    await assert.rejects(() => client.get('test-key'), /Invalid Memcache get response: BROKEN/)

    server.options.rawGetResponse = Buffer.from('VALUE test-key 0 5\r\nhelloXXEND\r\n')
    await assert.rejects(() => client.get('test-key'), /missing value terminator/)

    server.options.rawGetResponse = Buffer.from('VALUE test-key 0 5\r\nhello\r\nBAD\r\n')
    await assert.rejects(() => client.get('test-key'), /missing END terminator/)

    server.options.rawGetResponse = 'close'
    await assert.rejects(
      () => client.get('test-key'),
      /closed the connection before response completed/,
    )

    server.options.rawGetResponse = undefined
    server.options.getResponseKey = 'different-key'
    await client.set('test-key', 'hello', 0)
    await assert.rejects(
      () => client.get('test-key'),
      /Memcache returned value for unexpected key: different-key/,
    )
  })

  it('rejects failed or malformed set and delete responses', async () => {
    let client = createMemcacheClient(server.address)

    server.options.setResponse = 'NOT_STORED'
    await assert.rejects(
      () => client.set('test-key', 'hello', 0),
      /Memcache set failed: NOT_STORED/,
    )

    server.options.setResponse = 'STORED\r\nextra'
    await assert.rejects(() => client.set('test-key', 'hello', 0), /Invalid Memcache set response/)

    server.options.deleteResponse = 'ERROR'
    await assert.rejects(() => client.delete('test-key'), /Memcache delete failed: ERROR/)
  })

  it('rejects invalid keys before writing to the socket', async () => {
    let client = createMemcacheClient(server.address)
    let invalidCases: Array<[string, RegExp]> = [
      ['', /Memcache key must not be empty/],
      ['bad\r\nflush_all', /printable ASCII characters without spaces/],
      ['bad\rkey', /printable ASCII characters without spaces/],
      ['bad\nkey', /printable ASCII characters without spaces/],
      ['bad key', /printable ASCII characters without spaces/],
      ['bad\0key', /printable ASCII characters without spaces/],
      ['bad\x1fkey', /printable ASCII characters without spaces/],
      ['bad\x7fkey', /printable ASCII characters without spaces/],
      ['bad-é', /printable ASCII characters without spaces/],
      ['a'.repeat(251), /Maximum length is 250 bytes/],
    ]

    for (let [key, pattern] of invalidCases) {
      await assert.rejects(() => client.get(key), pattern)
      await assert.rejects(() => client.set(key, 'value', 0), pattern)
      await assert.rejects(() => client.delete(key), pattern)
    }

    let maxLengthKey = `!${'a'.repeat(248)}~`
    await client.set(maxLengthKey, 'ok', 0)
    assert.equal(await client.get(maxLengthKey), 'ok')
    await client.delete(maxLengthKey)

    assert.equal(
      server.received.join(''),
      `set ${maxLengthKey} 0 0 2\r\nok\r\nget ${maxLengthKey}\r\ndelete ${maxLengthKey}\r\n`,
    )
  })
})

async function startFakeMemcacheServer(): Promise<FakeMemcacheServer> {
  return await new Promise((resolve, reject) => {
    let store = new Map<string, FakeMemcacheEntry>()
    let received: string[] = []
    let options: FakeMemcacheServerOptions = {}

    let server = net.createServer((socket) => {
      socket.on('error', () => {
        // The client closes each request socket with socket.destroy() after reading
        // a response, which can emit a reset on the server socket on Windows.
      })

      let buffer = Buffer.alloc(0)
      let pendingSet: { key: string; exptime: number; bytes: number } | undefined

      socket.on('data', (chunk) => {
        received.push(chunk.toString('utf8'))
        buffer = Buffer.concat([buffer, chunk])

        while (true) {
          if (pendingSet) {
            let expected = pendingSet.bytes + 2
            if (buffer.length < expected) return

            let value = buffer.subarray(0, pendingSet.bytes)
            let suffix = buffer.subarray(pendingSet.bytes, expected)
            buffer = buffer.subarray(expected)

            if (!suffix.equals(Buffer.from('\r\n'))) {
              socket.write('CLIENT_ERROR bad data chunk\r\n')
              socket.end()
              return
            }

            store.set(pendingSet.key, {
              value: Buffer.from(value),
              exptime: pendingSet.exptime,
            })
            pendingSet = undefined
            socket.write(`${options.setResponse ?? 'STORED'}\r\n`)
            continue
          }

          let lineEnd = buffer.indexOf('\r\n')
          if (lineEnd === -1) return

          let line = buffer.subarray(0, lineEnd).toString('utf8')
          buffer = buffer.subarray(lineEnd + 2)

          let getMatch = /^get (\S+)$/.exec(line)
          if (getMatch) {
            if (options.rawGetResponse === 'close') {
              socket.end()
              return
            }
            if (Array.isArray(options.rawGetResponse)) {
              writeChunks(socket, options.rawGetResponse)
              continue
            }
            if (options.rawGetResponse) {
              socket.write(options.rawGetResponse)
              continue
            }

            let key = getMatch[1]
            let entry = store.get(key)
            if (entry == null) {
              socket.write('END\r\n')
              continue
            }

            let responseKey = options.getResponseKey ?? key
            let header = `VALUE ${responseKey} 0 ${entry.value.byteLength}\r\n`
            socket.write(
              Buffer.concat([Buffer.from(header), entry.value, Buffer.from('\r\nEND\r\n')]),
            )
            continue
          }

          let setMatch = /^set (\S+) (\d+) (\d+) (\d+)$/.exec(line)
          if (setMatch) {
            pendingSet = {
              key: setMatch[1],
              exptime: Number(setMatch[3]),
              bytes: Number(setMatch[4]),
            }
            continue
          }

          let deleteMatch = /^delete (\S+)$/.exec(line)
          if (deleteMatch) {
            if (options.deleteResponse) {
              socket.write(`${options.deleteResponse}\r\n`)
              continue
            }

            let deleted = store.delete(deleteMatch[1])
            socket.write(deleted ? 'DELETED\r\n' : 'NOT_FOUND\r\n')
            continue
          }

          socket.write('ERROR\r\n')
        }
      })
    })

    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      let address = server.address()
      if (address == null || typeof address === 'string') {
        reject(new Error('Failed to resolve fake Memcache server address'))
        return
      }

      resolve({
        address: `127.0.0.1:${address.port}`,
        store,
        received,
        options,
        close: async () => {
          await new Promise<void>((resolveClose, rejectClose) => {
            server.close((error) => {
              if (error) rejectClose(error)
              else resolveClose()
            })
          })
        },
      })
    })
  })
}

function writeChunks(socket: net.Socket, chunks: Buffer[], index = 0): void {
  if (index >= chunks.length || socket.destroyed) return
  socket.write(chunks[index], () => {
    writeChunks(socket, chunks, index + 1)
  })
}
