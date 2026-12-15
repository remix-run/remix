import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import type { Session, SessionStorage } from '@remix-run/session'
import {
  createMemcacheSessionStorage,
  type MemcacheSessionStorageOptions,
} from './memcache-storage.ts'

const integrationEnabled =
  process.env.SESSION_MEMCACHE_INTEGRATION === '1' &&
  typeof process.env.SESSION_MEMCACHE_SERVER === 'string'

describe('memcache session storage integration', { skip: !integrationEnabled }, () => {
  it('does not use unknown session IDs by default', async () => {
    let storage = createIntegrationStorage()
    let session = await storage.read('unknown')
    assert.notEqual(session.id, 'unknown')
  })

  it('uses unknown session IDs if enabled', async () => {
    let storage = createIntegrationStorage({ useUnknownIds: true })
    let session = await storage.read('unknown')
    assert.equal(session.id, 'unknown')
  })

  it('persists session data across requests', async () => {
    let storage = createIntegrationStorage()

    let r1 = await runRequest(storage, null, incrementCount)
    assert.equal(r1.session.get('count'), 1)

    let r2 = await runRequest(storage, r1.cookie, incrementCount)
    assert.equal(r2.session.get('count'), 2)

    let r3 = await runRequest(storage, r2.cookie, incrementCount)
    assert.equal(r3.session.get('count'), 3)
  })

  it('clears session data when the session is destroyed', async () => {
    let storage = createIntegrationStorage()

    let r1 = await runRequest(storage, null, incrementCount)
    let r2 = await runRequest(storage, r1.cookie, incrementCount)
    assert.equal(r2.session.get('count'), 2)

    let destroyed = await runRequest(storage, r2.cookie, (s) => s.destroy())
    assert.equal(destroyed.session.destroyed, true)
    assert.equal(destroyed.cookie, '')

    // Re-read with the destroyed session ID to prove Memcache actually deleted it
    let after = await runRequest(storage, r2.cookie, incrementCount)
    assert.equal(after.session.get('count'), 1)
    assert.notEqual(after.session.id, r2.session.id)
  })

  it('does not set a cookie when session data is not changed', async () => {
    let storage = createIntegrationStorage()

    let response = await runRequest(storage)
    assert.equal(response.session.dirty, false)
    assert.equal(response.cookie, null)
  })

  it('makes flash data available only on the next request', async () => {
    let storage = createIntegrationStorage()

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
    let storage = createIntegrationStorage()

    let r1 = await runRequest(storage, null, incrementCount)
    let r2 = await runRequest(storage, r1.cookie, (s) => s.regenerateId())
    assert.notEqual(r2.session.id, r1.session.id)

    let r3 = await runRequest(storage, r2.cookie, incrementCount)
    assert.equal(r3.session.get('count'), 2)

    let r4 = await runRequest(storage, r1.cookie, incrementCount)
    assert.equal(r4.session.get('count'), 2, 'old session data should still be in storage')
  })

  it('deletes old session data when the id is regenerated and deleteOldSession is true', async () => {
    let storage = createIntegrationStorage()

    let r1 = await runRequest(storage, null, incrementCount)
    let r2 = await runRequest(storage, r1.cookie, (s) => s.regenerateId(true))
    assert.notEqual(r2.session.id, r1.session.id)

    let r3 = await runRequest(storage, r2.cookie, incrementCount)
    assert.equal(r3.session.get('count'), 2)

    let r4 = await runRequest(storage, r1.cookie, incrementCount)
    assert.equal(r4.session.get('count'), 1, 'old session data should be deleted')
  })
})

function createIntegrationStorage(options?: MemcacheSessionStorageOptions): SessionStorage {
  return createMemcacheSessionStorage(process.env.SESSION_MEMCACHE_SERVER as string, {
    ...options,
    keyPrefix: `remix:session:integration:${crypto.randomUUID()}:`,
  })
}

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
