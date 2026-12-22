import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createRedisSessionStorage, type RedisSessionStorageClient } from './redis-storage.ts'

function createMapRedisClient() {
  let values = new Map<string, string>()
  let getCalls: string[] = []
  let setCalls: Array<[string, string]> = []

  let client: RedisSessionStorageClient = {
    async get(key) {
      getCalls.push(key)
      return values.get(key) ?? null
    },
    async set(key, value) {
      setCalls.push([key, value])
      values.set(key, value)
    },
    async del(key) {
      values.delete(key)
    },
  }

  return { client, values, getCalls, setCalls }
}

describe('redis session storage', () => {
  it('handles unknown, null, and empty session IDs according to useUnknownIds', async () => {
    let { client, values, getCalls } = createMapRedisClient()
    values.set('session:', JSON.stringify([{ count: 99 }, {}]))

    let defaultStorage = createRedisSessionStorage(client)
    let unknownDefault = await defaultStorage.read('unknown')
    assert.notEqual(unknownDefault.id, 'unknown')
    assert.ok(unknownDefault.id.length > 0)

    let reuseStorage = createRedisSessionStorage(client, { useUnknownIds: true })
    let unknownReused = await reuseStorage.read('unknown')
    assert.equal(unknownReused.id, 'unknown')

    getCalls.length = 0
    let fromNull = await reuseStorage.read(null)
    let fromEmpty = await reuseStorage.read('')
    assert.deepEqual(getCalls, [])
    assert.ok(fromNull.id.length > 0)
    assert.ok(fromEmpty.id.length > 0)
    assert.equal(fromEmpty.get('count'), undefined)
  })

  it('persists session data across requests', async () => {
    let { client } = createMapRedisClient()
    let storage = createRedisSessionStorage(client)

    let session1 = await storage.read(null)
    session1.set('count', 1)
    let cookie1 = await storage.save(session1)
    assert.equal(cookie1, session1.id)

    let session2 = await storage.read(cookie1)
    assert.equal(session2.id, session1.id)
    assert.equal(session2.get('count'), 1)
    session2.set('count', 2)
    let cookie2 = await storage.save(session2)
    assert.equal(cookie2, session1.id)

    let session3 = await storage.read(cookie2)
    assert.equal(session3.get('count'), 2)
  })

  it('clears session data and removes the redis key when destroyed', async () => {
    let { client, values } = createMapRedisClient()
    let storage = createRedisSessionStorage(client)

    let session1 = await storage.read(null)
    session1.set('count', 1)
    let cookie1 = await storage.save(session1)
    assert.ok(values.has('session:' + session1.id))

    let session2 = await storage.read(cookie1)
    session2.destroy()
    let destroyedCookie = await storage.save(session2)

    assert.equal(session2.destroyed, true)
    assert.equal(destroyedCookie, '')
    assert.equal(values.has('session:' + session1.id), false)

    let fromOldCookie = await storage.read(cookie1)
    assert.notEqual(fromOldCookie.id, session1.id)
    assert.equal(fromOldCookie.get('count'), undefined)

    let fromClearedCookie = await storage.read(destroyedCookie)
    assert.notEqual(fromClearedCookie.id, session1.id)
    assert.equal(fromClearedCookie.get('count'), undefined)
  })

  it('returns null without writing when session data is unchanged', async () => {
    let { client, setCalls } = createMapRedisClient()
    let storage = createRedisSessionStorage(client)

    let fresh = await storage.read(null)
    assert.equal(fresh.dirty, false)
    assert.equal(await storage.save(fresh), null)
    assert.equal(setCalls.length, 0)

    fresh.set('count', 1)
    let cookie = await storage.save(fresh)
    assert.equal(setCalls.length, 1)

    let unchanged = await storage.read(cookie)
    assert.equal(unchanged.dirty, false)
    assert.equal(await storage.save(unchanged), null)
    assert.equal(setCalls.length, 1)
  })

  it('makes flash data available only on the next request', async () => {
    let { client } = createMapRedisClient()
    let storage = createRedisSessionStorage(client)

    let session1 = await storage.read(null)
    assert.equal(session1.get('message'), undefined)
    session1.flash('message', 'success!')
    assert.equal(session1.get('message'), undefined)
    let cookie1 = await storage.save(session1)

    let session2 = await storage.read(cookie1)
    assert.equal(session2.get('message'), 'success!')
    let cookie2 = await storage.save(session2)

    let session3 = await storage.read(cookie2)
    assert.equal(session3.get('message'), undefined)
  })

  it('leaves old session data in storage by default when the id is regenerated', async () => {
    let { client, values } = createMapRedisClient()
    let storage = createRedisSessionStorage(client)

    let session1 = await storage.read(null)
    session1.set('count', 1)
    let oldCookie = await storage.save(session1)

    let session2 = await storage.read(oldCookie)
    session2.regenerateId()
    let newCookie = await storage.save(session2)

    assert.notEqual(session2.id, session1.id)
    assert.equal(newCookie, session2.id)
    assert.equal(values.has('session:' + session1.id), true)
    assert.equal(values.has('session:' + session2.id), true)

    let fromNew = await storage.read(newCookie)
    assert.equal(fromNew.get('count'), 1)

    let fromOld = await storage.read(oldCookie)
    assert.equal(fromOld.get('count'), 1)
  })

  it('deletes old session data when the id is regenerated with deleteOldSession', async () => {
    let { client, values } = createMapRedisClient()
    let storage = createRedisSessionStorage(client)

    let session1 = await storage.read(null)
    session1.set('count', 1)
    let oldCookie = await storage.save(session1)

    let session2 = await storage.read(oldCookie)
    session2.regenerateId(true)
    let newCookie = await storage.save(session2)

    assert.notEqual(session2.id, session1.id)
    assert.equal(newCookie, session2.id)
    assert.equal(values.has('session:' + session1.id), false)
    assert.equal(values.has('session:' + session2.id), true)

    let fromNew = await storage.read(newCookie)
    assert.equal(fromNew.get('count'), 1)

    let fromOld = await storage.read(oldCookie)
    assert.notEqual(fromOld.id, session1.id)
    assert.equal(fromOld.get('count'), undefined)
  })

  it('applies keyPrefix to read, save, and delete operations', async () => {
    let { client, values } = createMapRedisClient()
    let storage = createRedisSessionStorage(client, { keyPrefix: 'my-app:' })

    let session = await storage.read(null)
    session.set('count', 1)
    let cookie = await storage.save(session)

    assert.equal(cookie, session.id)
    assert.equal(values.has('my-app:' + session.id), true)

    let loaded = await storage.read(cookie)
    assert.equal(loaded.get('count'), 1)

    loaded.destroy()
    assert.equal(await storage.save(loaded), '')
    assert.equal(values.has('my-app:' + session.id), false)
  })

  it('uses setEx with normalized ttl when the client supports setEx', async () => {
    let setCallCount = 0
    let expireCallCount = 0
    let setExCalls: Array<[string, number, string]> = []

    let client: RedisSessionStorageClient = {
      async get() {
        return null
      },
      async set() {
        setCallCount += 1
      },
      async del() {},
      async setEx(key, ttlSeconds, value) {
        setExCalls.push([key, ttlSeconds, value])
      },
      async expire() {
        expireCallCount += 1
      },
    }

    let fractionalStorage = createRedisSessionStorage(client, { ttl: 60.9 })
    let session1 = await fractionalStorage.read(null)
    session1.set('count', 1)
    assert.equal(await fractionalStorage.save(session1), session1.id)

    let clampedStorage = createRedisSessionStorage(client, { ttl: 0 })
    let session2 = await clampedStorage.read(null)
    session2.set('count', 2)
    assert.equal(await clampedStorage.save(session2), session2.id)

    let negativeStorage = createRedisSessionStorage(client, { ttl: -5 })
    let session3 = await negativeStorage.read(null)
    session3.set('count', 3)
    assert.equal(await negativeStorage.save(session3), session3.id)

    assert.equal(setCallCount, 0)
    assert.equal(expireCallCount, 0)
    assert.deepEqual(setExCalls, [
      ['session:' + session1.id, 60, JSON.stringify(session1.data)],
      ['session:' + session2.id, 1, JSON.stringify(session2.data)],
      ['session:' + session3.id, 1, JSON.stringify(session3.data)],
    ])
  })

  it('falls back to set and expire when setEx is unavailable', async () => {
    let operations: Array<['set', string, string] | ['expire', string, number]> = []
    let expireReceiver: unknown

    let client: RedisSessionStorageClient = {
      async get() {
        return null
      },
      async set(key, value) {
        operations.push(['set', key, value])
      },
      async del() {},
      async expire(key, ttlSeconds) {
        expireReceiver = this
        operations.push(['expire', key, ttlSeconds])
      },
    }

    let storage = createRedisSessionStorage(client, { ttl: 180 })
    let session = await storage.read(null)
    session.set('count', 1)
    let cookie = await storage.save(session)

    assert.equal(cookie, session.id)
    assert.equal(expireReceiver, client)
    assert.deepEqual(operations, [
      ['set', 'session:' + session.id, JSON.stringify(session.data)],
      ['expire', 'session:' + session.id, 180],
    ])
  })

  it('throws when ttl is configured and the client does not support expiration', () => {
    let { client } = createMapRedisClient()

    assert.throws(
      () => createRedisSessionStorage(client, { ttl: 60 }),
      new Error('Redis client must implement setEx() or expire() when ttl is configured'),
    )
  })

  it('rejects with SyntaxError when stored session data is invalid JSON', async () => {
    let { client, values } = createMapRedisClient()
    let storage = createRedisSessionStorage(client)

    values.set('session:bad', '{invalid-json')

    await assert.rejects(
      async () => {
        await storage.read('bad')
      },
      { name: 'SyntaxError' },
    )
  })
})
