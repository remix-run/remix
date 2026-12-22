import * as assert from '@remix-run/assert'
import { after, before, beforeEach, describe, it } from '@remix-run/test'

import { createClient } from 'redis'

import { createRedisSessionStorage } from './redis-storage.ts'

const redisUrl = process.env.SESSION_REDIS_URL
const integrationEnabled = process.env.SESSION_REDIS_INTEGRATION === '1' && redisUrl != null

describe('redis session storage integration', { skip: !integrationEnabled }, () => {
  let client: ReturnType<typeof createClient>

  before(async () => {
    client = createClient({ url: redisUrl })
    await client.connect()
  })

  beforeEach(async () => {
    await client.flushDb()
  })

  after(async () => {
    await client.quit()
  })

  it('handles unknown session IDs according to useUnknownIds', async () => {
    let defaultStorage = createRedisSessionStorage(client)
    let unknownDefault = await defaultStorage.read('unknown')
    assert.notEqual(unknownDefault.id, 'unknown')

    let reuseStorage = createRedisSessionStorage(client, { useUnknownIds: true })
    let unknownReused = await reuseStorage.read('unknown')
    assert.equal(unknownReused.id, 'unknown')
  })

  it('persists session data across requests', async () => {
    let storage = createRedisSessionStorage(client)

    let session1 = await storage.read(null)
    session1.set('count', 1)
    let cookie1 = await storage.save(session1)
    assert.equal(cookie1, session1.id)

    let session2 = await storage.read(cookie1)
    assert.equal(session2.get('count'), 1)
    session2.set('count', 2)
    let cookie2 = await storage.save(session2)

    let session3 = await storage.read(cookie2)
    assert.equal(session3.get('count'), 2)
  })

  it('clears session data and removes the redis key when destroyed', async () => {
    let storage = createRedisSessionStorage(client)

    let session1 = await storage.read(null)
    session1.set('count', 1)
    let cookie1 = await storage.save(session1)

    let session2 = await storage.read(cookie1)
    session2.destroy()
    let destroyedCookie = await storage.save(session2)

    assert.equal(session2.destroyed, true)
    assert.equal(destroyedCookie, '')
    assert.equal(await client.get('session:' + session1.id), null)

    let fromOldCookie = await storage.read(cookie1)
    assert.notEqual(fromOldCookie.id, session1.id)
    assert.equal(fromOldCookie.get('count'), undefined)
  })

  it('does not set a cookie when session data is not changed', async () => {
    let storage = createRedisSessionStorage(client)

    let session = await storage.read(null)
    let cookie = await storage.save(session)

    assert.equal(session.dirty, false)
    assert.equal(cookie, null)
    assert.equal(await client.get('session:' + session.id), null)
  })

  it('makes flash data available only on the next request', async () => {
    let storage = createRedisSessionStorage(client)

    let session1 = await storage.read(null)
    session1.flash('message', 'success!')
    assert.equal(session1.get('message'), undefined)
    let cookie1 = await storage.save(session1)

    let session2 = await storage.read(cookie1)
    assert.equal(session2.get('message'), 'success!')
    let cookie2 = await storage.save(session2)

    let session3 = await storage.read(cookie2)
    assert.equal(session3.get('message'), undefined)
  })

  it('deletes old session data when the id is regenerated with deleteOldSession', async () => {
    let storage = createRedisSessionStorage(client)

    let session1 = await storage.read(null)
    session1.set('count', 1)
    let oldCookie = await storage.save(session1)

    let session2 = await storage.read(oldCookie)
    session2.regenerateId(true)
    let newCookie = await storage.save(session2)

    assert.notEqual(session2.id, session1.id)
    assert.equal(await client.get('session:' + session1.id), null)

    let fromNew = await storage.read(newCookie)
    assert.equal(fromNew.get('count'), 1)

    let fromOld = await storage.read(oldCookie)
    assert.notEqual(fromOld.id, session1.id)
    assert.equal(fromOld.get('count'), undefined)
  })

  it('sets key expiration when ttl is configured', async () => {
    let storage = createRedisSessionStorage(client, { ttl: 300, keyPrefix: 'session:' })

    let session = await storage.read(null)
    session.set('count', 1)
    let cookie = await storage.save(session)

    assert.equal(cookie, session.id)

    let ttl = await client.ttl('session:' + session.id)
    assert.ok(ttl > 0 && ttl <= 300)
  })
})
