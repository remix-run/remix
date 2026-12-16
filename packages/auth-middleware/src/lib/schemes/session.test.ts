import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie } from '@remix-run/cookie'
import { createRouter, RequestContext } from '@remix-run/fetch-router'
import { createSession, Session } from '@remix-run/session'
import { createMemorySessionStorage } from '@remix-run/session/memory-storage'
import { session as sessionMiddleware } from '@remix-run/session-middleware'

import { Auth, auth } from '../auth.ts'
import { requireAuth } from '../require-auth.ts'
import { createSessionAuthScheme } from './session.ts'

function createSessionContext(entries?: Record<string, unknown>): {
  context: RequestContext
  session: Session
} {
  let context = new RequestContext(new Request('https://remix.run/'))
  let session = createSession()

  if (entries != null) {
    for (let [key, value] of Object.entries(entries)) {
      session.set(key, value)
    }
  }

  context.set(Session, session)

  return { context, session }
}

describe('createSessionAuthScheme', () => {
  it('throws when Session is not available in request context', async () => {
    let scheme = createSessionAuthScheme({
      read() {
        return null
      },
      verify() {
        return { id: 'u1' }
      },
    })

    await assert.rejects(async () => {
      await scheme.authenticate(new RequestContext(new Request('https://remix.run/')))
    }, new Error('Session not found. Make sure session() middleware runs before createSessionAuthScheme().'))
  })

  it('skips when read() returns null or undefined', async () => {
    let nullScheme = createSessionAuthScheme({
      read() {
        return null
      },
      verify() {
        return { id: 'u1' }
      },
    })
    let undefinedScheme = createSessionAuthScheme({
      read(session) {
        return session.get('auth')
      },
      verify() {
        return { id: 'u1' }
      },
    })

    let { context } = createSessionContext()

    assert.equal(await nullScheme.authenticate(context), undefined)
    assert.equal(await undefinedScheme.authenticate(context), undefined)
  })

  it('authenticates when verify() returns an identity', async () => {
    let readContext: RequestContext | undefined
    let verifyContext: RequestContext | undefined

    let scheme = createSessionAuthScheme({
      read(session, context) {
        readContext = context
        return session.get('auth') as { userId: string } | undefined
      },
      verify(value, context) {
        verifyContext = context
        return { id: value.userId, role: 'admin' }
      },
    })

    assert.equal(scheme.name, 'session')

    let { context } = createSessionContext({ auth: { userId: 'u1' } })
    let result = await scheme.authenticate(context)

    assert.deepEqual(result, {
      status: 'success',
      identity: { id: 'u1', role: 'admin' },
    })
    assert.equal(readContext, context)
    assert.equal(verifyContext, context)

    let customScheme = createSessionAuthScheme({
      name: 'member-session',
      read(session) {
        return session.get('auth') as { userId: string } | undefined
      },
      verify(value) {
        return { id: value.userId }
      },
    })

    assert.equal(customScheme.name, 'member-session')
    assert.deepEqual(await customScheme.authenticate(context), {
      status: 'success',
      identity: { id: 'u1' },
    })
  })

  it('fails with default error details when verify() returns null', async () => {
    let scheme = createSessionAuthScheme({
      read(session) {
        return session.get('auth')
      },
      verify() {
        return null
      },
    })

    let { context } = createSessionContext({ auth: { userId: 'u1' } })
    let result = await scheme.authenticate(context)

    assert.deepEqual(result, {
      status: 'failure',
      code: 'invalid_credentials',
      message: 'Invalid session',
    })
  })

  it('invalidates session and reports custom code and message when verify() returns null', async () => {
    let invalidatedContext: RequestContext | undefined

    let scheme = createSessionAuthScheme({
      read(session) {
        return session.get('auth')
      },
      verify() {
        return null
      },
      async invalidate(session, context) {
        invalidatedContext = context
        session.unset('auth')
      },
      code: 'missing_credentials',
      message: 'Session is no longer valid',
    })

    let { context, session } = createSessionContext({ auth: { userId: 'u1' } })
    let result = await scheme.authenticate(context)

    assert.deepEqual(result, {
      status: 'failure',
      code: 'missing_credentials',
      message: 'Session is no longer valid',
    })
    assert.equal(session.get('auth'), undefined)
    assert.equal(invalidatedContext, context)
  })

  it('persists invalidated session auth before requireAuth() returns 401', async () => {
    let invalidated = false
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createMemorySessionStorage()
    let router = createRouter({
      middleware: [
        sessionMiddleware(cookie, storage),
        auth({
          schemes: [
            createSessionAuthScheme({
              read(session) {
                return session.get('auth')
              },
              verify() {
                return null
              },
              invalidate(session) {
                invalidated = true
                session.unset('auth')
              },
              message: 'Session expired',
            }),
          ],
        }),
      ],
    })

    router.get('/seed', ({ get }) => {
      let session = get(Session)
      session.set('auth', { userId: 'u1' })
      return new Response('Seeded')
    })

    router.get('/protected', {
      middleware: [requireAuth()],
      handler: () => new Response('OK'),
    })

    router.get('/inspect', ({ get }) =>
      Response.json({
        auth: get(Auth),
        sessionAuth: get(Session).get('auth') ?? null,
      }),
    )

    let seedResponse = await router.fetch('https://remix.run/seed')
    let protectedResponse = await router.fetch(
      createRequest('https://remix.run/protected', seedResponse),
    )

    assert.equal(protectedResponse.status, 401)
    assert.equal(await protectedResponse.text(), 'Unauthorized')
    assert.equal(invalidated, true)

    let inspectResponse = await router.fetch(
      createRequest('https://remix.run/inspect', protectedResponse),
    )

    assert.deepEqual(await inspectResponse.json(), {
      auth: {
        ok: false,
      },
      sessionAuth: null,
    })
  })
})

function createRequest(url: string, fromResponse?: Response): Request {
  let headers = new Headers()

  if (fromResponse != null) {
    let cookieValues = fromResponse.headers.getSetCookie().map((value) => value.split(';', 1)[0])

    if (cookieValues.length > 0) {
      headers.set('Cookie', cookieValues.join('; '))
    }
  }

  return new Request(url, { headers })
}
