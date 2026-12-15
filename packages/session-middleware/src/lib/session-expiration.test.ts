import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie, type CookieOptions } from '@remix-run/cookie'
import { createRouter } from '@remix-run/fetch-router'
import { SetCookie } from '@remix-run/headers/set-cookie'
import type { SessionStorage } from '@remix-run/session'
import { createCookieSessionStorage } from '@remix-run/session/cookie-storage'
import { createMemorySessionStorage } from '@remix-run/session/memory-storage'

import { session } from './session.ts'

describe('session expiration', () => {
  it('enforces Max-Age at the expiration boundary', async (t) => {
    let timers = t.useFakeTimers({ now: 1_000_000 })
    let request = createRequests({ maxAge: 60 })
    let response = await request('/start')

    timers.advance(59_999)
    let beforeExpiry = await request('/', response)
    assert.equal(await beforeExpiry.text(), '123')
    assert.deepEqual(beforeExpiry.headers.getSetCookie(), [])

    timers.advance(1)
    assert.equal(await (await request('/', response)).text(), 'none')
  })

  it('enforces an absolute Expires date without renewing it on writes', async (t) => {
    let timers = t.useFakeTimers({ now: 1_000_000 })
    let request = createRequests({ expires: new Date(Date.now() + 60_000) })
    let response = await request('/start')

    timers.advance(30_000)
    let updated = await request('/update', response)
    assert.equal(await (await request('/', updated)).text(), '123')

    timers.advance(30_000)
    assert.equal(await (await request('/', updated)).text(), 'none')
  })

  it('gives Max-Age precedence over Expires and renews it only on writes', async (t) => {
    let timers = t.useFakeTimers({ now: 1_000_000 })
    let request = createRequests({ maxAge: 60, expires: new Date(Date.now() - 1_000) })
    let response = await request('/start')

    timers.advance(30_000)
    let updated = await request('/update', response)

    timers.advance(30_000)
    assert.equal(await (await request('/', response)).text(), 'none')
    assert.equal(await (await request('/', updated)).text(), '123')

    timers.advance(30_000)
    assert.equal(await (await request('/', updated)).text(), 'none')
  })

  it('matches the whole-second precision of the Expires header', async (t) => {
    let timers = t.useFakeTimers({ now: 1_000_000 })
    let request = createRequests({ expires: new Date(Date.now() + 60_500) })
    let response = await request('/start')

    timers.advance(59_999)
    assert.equal(await (await request('/', response)).text(), '123')

    timers.advance(1)
    assert.equal(await (await request('/', response)).text(), 'none')
  })

  it('starts a new session for malformed or incomplete expiration metadata', async (t) => {
    t.useFakeTimers({ now: 1_000_000 })
    let storage = createMemorySessionStorage()
    let save = t.mock.method(storage, 'save')
    let request = createRequests({ maxAge: 60 }, storage)
    await request('/start')
    let validId = await save.mock.calls[0].result
    assert.ok(validId)

    let cookie = createCookie('__session', { secrets: ['test-secret'] })
    let malformedValues = [
      '{',
      'null',
      JSON.stringify({ value: validId }),
      JSON.stringify({ value: 123, expires: Date.now() + 60_000 }),
      `{"value":${JSON.stringify(validId)},"expires":1e400}`,
    ]

    for (let value of malformedValues) {
      let response = new Response(null, {
        headers: { 'Set-Cookie': await cookie.serialize(value) },
      })
      assert.equal(await (await request('/', response)).text(), 'none')
    }
  })

  it('expires immediately for zero and negative Max-Age', async (t) => {
    t.useFakeTimers({ now: 1_000_000 })
    let zero = createRequests({ maxAge: 0 })
    assert.equal(await (await zero('/', await zero('/start'))).text(), 'none')

    let negative = createRequests({ maxAge: -1 })
    assert.equal(await (await negative('/', await negative('/start'))).text(), 'none')
  })

  it('preserves sessions without a configured lifetime', async (t) => {
    let timers = t.useFakeTimers({ now: 1_000_000 })
    let request = createRequests({})
    let response = await request('/start')

    timers.advance(365 * 24 * 60 * 60 * 1000)
    assert.equal(await (await request('/', response)).text(), '123')
  })

  it('requires timestamped cookies when a lifetime is configured', async () => {
    let storage = createMemorySessionStorage()
    let previous = createRequests({}, storage)
    let response = await previous('/start')

    let current = createRequests({ maxAge: 60 }, storage)
    assert.equal(await (await current('/', response)).text(), 'none')
  })

  it('preserves the empty cookie value when a session is destroyed', async (t) => {
    t.useFakeTimers({ now: 1_000_000 })
    let request = createRequests({ maxAge: 60 })
    let response = await request('/destroy', await request('/start'))
    let cookie = new SetCookie(response.headers.getSetCookie()[0])

    assert.equal(cookie.value, '')
    assert.equal(await (await request('/', response)).text(), 'none')
  })

  it('passes only unexpired storage values to a custom backend', async (t) => {
    let timers = t.useFakeTimers({ now: 1_000_000 })
    let storage = createMemorySessionStorage()
    let read = t.mock.method(storage, 'read')
    let save = t.mock.method(storage, 'save')
    let request = createRequests({ maxAge: 60 }, storage)
    let response = await request('/start')
    let storedValue = await save.mock.calls[0].result

    assert.equal(await (await request('/', response)).text(), '123')
    assert.deepEqual(read.mock.calls[1].arguments, [storedValue])

    timers.advance(60_000)
    assert.equal(await (await request('/', response)).text(), 'none')
    assert.deepEqual(read.mock.calls[2].arguments, [null])
  })
})

function createRequests(
  options: CookieOptions,
  storage: SessionStorage = createCookieSessionStorage(),
) {
  let cookie = createCookie('__session', { secrets: ['test-secret'], ...options })
  let router = createRouter({ middleware: [session(cookie, storage)] })
  router.get('/start', ({ session }) => {
    session.set('userId', '123')
    return new Response('ok')
  })
  router.get('/update', ({ session }) => {
    session.set('updated', true)
    return new Response('ok')
  })
  router.get('/destroy', ({ session }) => {
    session.destroy()
    return new Response('ok')
  })
  router.get('/', ({ session }) => new Response(String(session.get('userId') ?? 'none')))

  return async (path: string, fromResponse?: Response) => {
    let headers = new Headers()
    if (fromResponse) {
      let cookie = new SetCookie(fromResponse.headers.getSetCookie()[0])
      headers.set('Cookie', `${cookie.name}=${cookie.value}`)
    }
    return router.fetch(`https://app.example${path}`, { headers })
  }
}
