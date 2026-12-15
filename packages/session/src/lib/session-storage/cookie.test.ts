import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookieSessionStorage } from './cookie.ts'

describe('cookie session storage', () => {
  it('persists session data across requests', async () => {
    let storage = createCookieSessionStorage()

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
    let storage = createCookieSessionStorage()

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
    assert.notEqual(response4.session.id, response2.session.id)
    assert.equal(response4.session.get('count'), 1)
  })

  it('does not set a cookie when session data is not changed', async () => {
    let storage = createCookieSessionStorage()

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

  it('starts a new session when the cookie is invalid JSON', async () => {
    let storage = createCookieSessionStorage()
    let session = await storage.read('not-valid-json')
    assert.equal(session.size, 0)
    assert.equal(session.dirty, false)
    assert.equal(await storage.save(session), null)
  })

  it('makes flash data available only on the next request', async () => {
    let storage = createCookieSessionStorage()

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
    assert.notEqual(response3.cookie, null)

    let response4 = await requestIndex(response3.cookie)
    assert.equal(response4.session.get('message'), undefined)
    assert.equal(response4.cookie, null)
  })

  it('leaves old session data in storage by default when the id is regenerated', async () => {
    let storage = createCookieSessionStorage()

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

  it('logs a warning when the id is regenerated and the deleteOldSession option is true', async (t) => {
    let consoleWarn = t.mock.method(console, 'warn', () => {})

    let storage = createCookieSessionStorage()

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

    assert.equal(consoleWarn.mock.calls.length, 1)
    let warning = consoleWarn.mock.calls[0].arguments[0] as string
    assert.equal(
      warning,
      `Session ID ${response1.session.id} was regenerated, but the old session cannot be deleted when using cookie storage`,
    )
  })

  it('does not log a warning when a regenerated session is destroyed', async (t) => {
    let consoleWarn = t.mock.method(console, 'warn', () => {})
    let storage = createCookieSessionStorage()

    let initial = await storage.read(null)
    initial.set('user', 'alice')
    let cookie = await storage.save(initial)

    let session = await storage.read(cookie)
    session.regenerateId(false)
    session.destroy()

    assert.equal(await storage.save(session), '')
    assert.equal(consoleWarn.mock.calls.length, 0)
  })
})
