import * as assert from '@remix-run/assert'
import * as net from 'node:net'
import { afterEach, beforeEach, describe, it } from '@remix-run/test'

import type { Session, SessionStorage } from '@remix-run/session'
import { createMemcacheSessionStorage } from './memcache-storage.ts'

const MAX_RELATIVE_EXPIRATION_SECONDS = 60 * 60 * 24 * 30

type FakeMemcacheEntry = {
  value: Buffer
  exptime: number
}

type FakeMemcacheServer = {
  address: string
  store: Map<string, FakeMemcacheEntry>
  close: () => Promise<void>
}

describe('memcache session storage', () => {
  let server: FakeMemcacheServer

  beforeEach(async () => {
    server = await startFakeMemcacheServer()
  })

  afterEach(async () => {
    await server.close()
  })

  it('rejects unknown session IDs by default and reuses them when useUnknownIds is enabled', async () => {
    let defaultStorage = createMemcacheSessionStorage(server.address)
    let session1 = await defaultStorage.read('unknown')
    assert.notEqual(session1.id, 'unknown')

    let reuseStorage = createMemcacheSessionStorage(server.address, { useUnknownIds: true })
    let session2 = await reuseStorage.read('unknown')
    assert.equal(session2.id, 'unknown')
  })

  it('persists session data across requests', async () => {
    let storage = createMemcacheSessionStorage(server.address)

    let r1 = await runRequest(storage, null, incrementCount)
    assert.equal(r1.session.get('count'), 1)
    assert.equal(r1.cookie, r1.session.id)

    let r2 = await runRequest(storage, r1.cookie, incrementCount)
    assert.equal(r2.session.get('count'), 2)

    let r3 = await runRequest(storage, r2.cookie, incrementCount)
    assert.equal(r3.session.get('count'), 3)
  })

  it('deletes session data from Memcache when the session is destroyed', async () => {
    let storage = createMemcacheSessionStorage(server.address)

    let r1 = await runRequest(storage, null, incrementCount)
    let r2 = await runRequest(storage, r1.cookie, incrementCount)
    assert.equal(r2.session.get('count'), 2)

    let destroyed = await runRequest(storage, r2.cookie, (s) => s.destroy())
    assert.equal(destroyed.session.destroyed, true)
    assert.equal(destroyed.cookie, '')
    assert.equal(server.store.size, 0)

    // Re-reading the destroyed session ID must not recover old data
    let after = await runRequest(storage, r2.cookie, incrementCount)
    assert.equal(after.session.get('count'), 1)
    assert.notEqual(after.session.id, r2.session.id)
  })

  it('does not write or return a cookie when session data is unchanged', async () => {
    let storage = createMemcacheSessionStorage(server.address)

    let response = await runRequest(storage)
    assert.equal(response.session.dirty, false)
    assert.equal(response.cookie, null)
    assert.equal(server.store.size, 0)
  })

  it('makes flash data available only on the next request', async () => {
    let storage = createMemcacheSessionStorage(server.address)

    let r1 = await runRequest(storage)
    assert.equal(r1.session.get('message'), undefined)

    let r2 = await runRequest(storage, r1.cookie, (s) => s.flash('message', 'success!'))
    assert.equal(r2.session.get('message'), undefined)

    let r3 = await runRequest(storage, r2.cookie)
    assert.equal(r3.session.get('message'), 'success!')

    let r4 = await runRequest(storage, r3.cookie)
    assert.equal(r4.session.get('message'), undefined)
  })

  it('leaves old session data in storage by default when the id is regenerated', async () => {
    let storage = createMemcacheSessionStorage(server.address)

    let r1 = await runRequest(storage, null, incrementCount)
    let r2 = await runRequest(storage, r1.cookie, (s) => s.regenerateId())
    assert.notEqual(r2.session.id, r1.session.id)

    let r3 = await runRequest(storage, r2.cookie, incrementCount)
    assert.equal(r3.session.get('count'), 2)

    let r4 = await runRequest(storage, r1.cookie, incrementCount)
    assert.equal(r4.session.get('count'), 2, 'old session data should still be in storage')
  })

  it('deletes old session data when the id is regenerated with deleteOldSession', async () => {
    let storage = createMemcacheSessionStorage(server.address)

    let r1 = await runRequest(storage, null, incrementCount)
    let r2 = await runRequest(storage, r1.cookie, (s) => s.regenerateId(true))
    assert.notEqual(r2.session.id, r1.session.id)

    let r3 = await runRequest(storage, r2.cookie, incrementCount)
    assert.equal(r3.session.get('count'), 2)

    let r4 = await runRequest(storage, r1.cookie, incrementCount)
    assert.equal(r4.session.get('count'), 1, 'old session data should be deleted')
  })

  it('isolates sessions by keyPrefix using hashed keys', async () => {
    let storageA = createMemcacheSessionStorage(server.address, {
      keyPrefix: 'app-a:',
      useUnknownIds: true,
    })
    let storageB = createMemcacheSessionStorage(server.address, {
      keyPrefix: 'app-b:',
      useUnknownIds: true,
    })

    await runRequest(storageA, 'shared-id', (s) => s.set('owner', 'a'))
    await runRequest(storageB, 'shared-id', (s) => s.set('owner', 'b'))

    assert.equal((await storageA.read('shared-id')).get('owner'), 'a')
    assert.equal((await storageB.read('shared-id')).get('owner'), 'b')

    let keys = [...server.store.keys()]
    assert.equal(keys.length, 2)
    assert.ok(keys.every((key) => /^app-[ab]:[0-9a-f]{64}$/.test(key)))
  })

  it('forwards ttlSeconds to Memcache including values exceeding 30 days', async (t) => {
    t.mock.method(Date, 'now', () => 1_700_000_000_000)

    let defaultStorage = createMemcacheSessionStorage(server.address, { keyPrefix: 't0:' })
    let relativeStorage = createMemcacheSessionStorage(server.address, {
      keyPrefix: 't1:',
      ttlSeconds: 300,
    })
    let longStorage = createMemcacheSessionStorage(server.address, {
      keyPrefix: 't2:',
      ttlSeconds: MAX_RELATIVE_EXPIRATION_SECONDS + 1,
    })

    await runRequest(defaultStorage, null, incrementCount)
    await runRequest(relativeStorage, null, incrementCount)
    let longResponse = await runRequest(longStorage, null, incrementCount)

    let exptimes = new Map(
      [...server.store.entries()].map(([key, entry]) => [key.slice(0, 3), entry.exptime]),
    )
    assert.equal(exptimes.get('t0:'), 0)
    assert.equal(exptimes.get('t1:'), 300)
    assert.equal(exptimes.get('t2:'), 1_700_000_000 + MAX_RELATIVE_EXPIRATION_SECONDS + 1)

    let next = await runRequest(longStorage, longResponse.cookie, incrementCount)
    assert.equal(next.session.get('count'), 2)
  })

  it('throws when stored session data is invalid JSON', async () => {
    let storage = createMemcacheSessionStorage(server.address)
    let r1 = await runRequest(storage, null, incrementCount)
    let [storedKey] = server.store.keys()

    server.store.set(storedKey, { value: Buffer.from('{not-json'), exptime: 0 })

    await assert.rejects(
      () => storage.read(r1.cookie),
      new RegExp(`Failed to parse session data for session ID ${r1.session.id}:`),
    )
  })

  it('validates configuration options', () => {
    assert.throws(
      () => createMemcacheSessionStorage(server.address, { ttlSeconds: -1 }),
      /ttlSeconds must be a non-negative integer/,
    )
    assert.throws(
      () => createMemcacheSessionStorage(server.address, { ttlSeconds: 1.5 }),
      /ttlSeconds must be a non-negative integer/,
    )
    assert.throws(
      () => createMemcacheSessionStorage(server.address, { ttlSeconds: Number.NaN }),
      /ttlSeconds must be a non-negative integer/,
    )
    assert.throws(
      () => createMemcacheSessionStorage(server.address, { keyPrefix: 'invalid prefix' }),
      /keyPrefix may only contain printable ASCII characters without spaces/,
    )
    assert.throws(
      () => createMemcacheSessionStorage(server.address, { keyPrefix: 'bad\nprefix' }),
      /keyPrefix may only contain printable ASCII characters without spaces/,
    )
    assert.throws(
      () => createMemcacheSessionStorage(server.address, { keyPrefix: 'é' }),
      /keyPrefix may only contain printable ASCII characters without spaces/,
    )
    assert.throws(
      () => createMemcacheSessionStorage(server.address, { keyPrefix: 'a'.repeat(187) }),
      /Maximum length is 186 bytes/,
    )

    // Boundary valid prefixes
    createMemcacheSessionStorage(server.address, { keyPrefix: '' })
    createMemcacheSessionStorage(server.address, { keyPrefix: 'a'.repeat(186) })
  })
})

function incrementCount(session: Session): void {
  session.set('count', Number(session.get('count') ?? 0) + 1)
}

async function runRequest(
  storage: SessionStorage,
  cookie: string | null = null,
  mutate?: (session: Session) => void,
) {
  let session = await storage.read(cookie)
  mutate?.(session)
  return {
    cookie: await storage.save(session),
    session,
  }
}

async function startFakeMemcacheServer(): Promise<FakeMemcacheServer> {
  return await new Promise((resolve, reject) => {
    let store = new Map<string, FakeMemcacheEntry>()

    let server = net.createServer((socket) => {
      socket.on('error', () => {
        // The client closes each request socket with socket.destroy() after reading
        // a response, which can emit a reset on the server socket on Windows.
      })

      let buffer = Buffer.alloc(0)
      let pendingSet: { key: string; exptime: number; bytes: number } | undefined

      socket.on('data', (chunk) => {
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
            socket.write('STORED\r\n')
            continue
          }

          let lineEnd = buffer.indexOf('\r\n')
          if (lineEnd === -1) return

          let line = buffer.subarray(0, lineEnd).toString('utf8')
          buffer = buffer.subarray(lineEnd + 2)

          let getMatch = /^get (\S+)$/.exec(line)
          if (getMatch) {
            let key = getMatch[1]
            let entry = store.get(key)
            if (entry == null) {
              socket.write('END\r\n')
              continue
            }

            let header = `VALUE ${key} 0 ${entry.value.byteLength}\r\n`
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
