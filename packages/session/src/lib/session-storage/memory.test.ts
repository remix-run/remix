import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createMemorySessionStorage } from './memory.ts'

describe('memory session storage', () => {
  it('does not use unknown session IDs by default', async () => {
    let storage = createMemorySessionStorage()
    let session = await storage.read('unknown')
    assert.notEqual(session.id, 'unknown')
  })

  it('uses unknown session IDs if enabled', async () => {
    let storage = createMemorySessionStorage({ useUnknownIds: true })
    let session = await storage.read('unknown')
    assert.equal(session.id, 'unknown')

    let emptySession = await storage.read('')
    assert.notEqual(emptySession.id, '')
  })

  it('persists session data across requests', async () => {
    let storage = createMemorySessionStorage()

    async function requestIndex(cookie: string | null = null) {
      let session = await storage.read(cookie)
      session.set('count', Number(session.get('count') ?? 0) + 1)
      return {
        cookie: await storage.save(session),
        session,
      }
    }

    let response1 = await requestIndex()
    assert.equal(response1.session.get('count'), 1)

    let response2 = await requestIndex(response1.cookie)
    assert.equal(response2.session.id, response1.session.id)
    assert.equal(response2.session.get('count'), 2)

    let response3 = await requestIndex(response2.cookie)
    assert.equal(response3.session.id, response1.session.id)
    assert.equal(response3.session.get('count'), 3)
  })

  it('clears session data when the session is destroyed', async () => {
    let storage = createMemorySessionStorage()

    async function requestIndex(cookie: string | null = null) {
      let session = await storage.read(cookie)
      session.set('count', Number(session.get('count') ?? 0) + 1)
      return {
        cookie: await storage.save(session),
        session,
      }
    }

    async function requestDestroy(cookie: string | null = null) {
      let session = await storage.read(cookie)
      session.destroy()
      return {
        cookie: await storage.save(session),
        session,
      }
    }

    let response1 = await requestIndex()
    assert.equal(response1.session.get('count'), 1)

    let response2 = await requestIndex(response1.cookie)
    assert.equal(response2.session.get('count'), 2)

    let response3 = await requestDestroy(response2.cookie)
    assert.equal(response3.session.destroyed, true)
    assert.equal(response3.cookie, '')

    let response4 = await requestIndex(response3.cookie)
    assert.equal(response4.session.get('count'), 1)
    assert.notEqual(response4.session.id, response3.session.id)

    let staleResponse = await requestIndex(response2.cookie)
    assert.equal(staleResponse.session.get('count'), 1)
    assert.notEqual(staleResponse.session.id, response2.session.id)
  })

  it('does not set a cookie when session data is not changed', async () => {
    let storage = createMemorySessionStorage()

    async function requestIndex(cookie: string | null = null) {
      let session = await storage.read(cookie)
      return {
        cookie: await storage.save(session),
        session,
      }
    }

    let newResponse = await requestIndex()
    assert.equal(newResponse.session.dirty, false)
    assert.equal(newResponse.cookie, null)

    let session = await storage.read(null)
    session.set('count', 1)
    let savedCookie = await storage.save(session)

    let unchangedResponse = await requestIndex(savedCookie)
    assert.equal(unchangedResponse.session.get('count'), 1)
    assert.equal(unchangedResponse.session.dirty, false)
    assert.equal(unchangedResponse.cookie, null)
  })

  it('makes flash data available only on the next request', async () => {
    let storage = createMemorySessionStorage()

    async function requestIndex(cookie: string | null = null) {
      let session = await storage.read(cookie)
      return {
        cookie: await storage.save(session),
        session,
      }
    }

    async function requestFlash(cookie: string | null = null) {
      let session = await storage.read(cookie)
      session.flash('message', 'success!')
      return {
        cookie: await storage.save(session),
        session,
      }
    }

    let response1 = await requestIndex()
    assert.equal(response1.session.get('message'), undefined)
    assert.equal(response1.cookie, null)

    let response2 = await requestFlash(response1.cookie)
    assert.equal(response2.session.get('message'), undefined)
    assert.notEqual(response2.cookie, null)

    let response3 = await requestIndex(response2.cookie)
    assert.equal(response3.session.get('message'), 'success!')
    assert.equal(response3.cookie, response2.cookie)

    let response4 = await requestIndex(response3.cookie)
    assert.equal(response4.session.get('message'), undefined)
    assert.equal(response4.cookie, null)
  })

  it('leaves old session data in storage by default when the id is regenerated', async () => {
    let storage = createMemorySessionStorage()

    async function requestIndex(cookie: string | null = null) {
      let session = await storage.read(cookie)
      session.set('count', Number(session.get('count') ?? 0) + 1)
      return {
        cookie: await storage.save(session),
        session,
      }
    }

    async function requestLogin(cookie: string | null = null) {
      let session = await storage.read(cookie)
      session.regenerateId()
      return {
        cookie: await storage.save(session),
        session,
      }
    }

    let response1 = await requestIndex()
    assert.equal(response1.session.get('count'), 1)

    let response2 = await requestLogin(response1.cookie)
    assert.notEqual(response2.session.id, response1.session.id)

    let response3 = await requestIndex(response2.cookie)
    assert.equal(response3.session.get('count'), 2)

    let response4 = await requestIndex(response1.cookie)
    assert.equal(response4.session.get('count'), 2, 'old session data should still be in storage')
  })

  it('deletes old session data when the id is regenerated and the deleteOldSession option is true', async () => {
    let storage = createMemorySessionStorage()

    async function requestIndex(cookie: string | null = null) {
      let session = await storage.read(cookie)
      session.set('count', Number(session.get('count') ?? 0) + 1)
      return {
        cookie: await storage.save(session),
        session,
      }
    }

    async function requestLoginAndDeleteOldSession(cookie: string | null = null) {
      let session = await storage.read(cookie)
      session.regenerateId(true)
      return {
        cookie: await storage.save(session),
        session,
      }
    }

    let response1 = await requestIndex()
    assert.equal(response1.session.get('count'), 1)

    let response2 = await requestLoginAndDeleteOldSession(response1.cookie)
    assert.notEqual(response2.session.id, response1.session.id)

    let response3 = await requestIndex(response2.cookie)
    assert.equal(response3.session.get('count'), 2)

    let response4 = await requestIndex(response1.cookie)
    assert.notEqual(response4.session.id, response1.session.id)
    assert.equal(response4.session.get('count'), 1, 'old session data should be deleted')
  })
})
