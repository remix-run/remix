import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie } from '@remix-run/cookie'
import { createRouter } from '@remix-run/fetch-router'
import { Session } from '@remix-run/session'
import { createMemorySessionStorage } from '@remix-run/session/memory-storage'
import { session as sessionMiddleware } from '@remix-run/session-middleware'

import { completeAuth } from './complete-auth.ts'
import { createRequest } from './test-utils.ts'

describe('completeAuth()', () => {
  it('rotates the session id and returns the session for auth writes', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createMemorySessionStorage()
    let router = createRouter({
      middleware: [sessionMiddleware(cookie, storage)],
    })

    router.get('/prepare', ({ get }) => {
      let session = get(Session)
      session.set('prepared', true)
      return Response.json({
        sessionId: session.id,
      })
    })
    router.post('/login', (context) => {
      let currentSession = context.get(Session)
      let beforeId = currentSession.id
      let session = completeAuth(context)

      session.set('auth', { userId: 'u1' })

      return Response.json({
        beforeId,
        afterId: session.id,
        prepared: session.get('prepared'),
        auth: session.get('auth'),
      })
    })

    router.get('/me', ({ get }) => {
      let session = get(Session)
      return Response.json({
        sessionId: session.id,
        auth: session.get('auth') ?? null,
      })
    })

    let prepareResponse = await router.fetch('https://app.example.com/prepare')
    let response = await router.fetch(
      createRequest('https://app.example.com/login', prepareResponse, {
        method: 'POST',
      }),
    )

    let body = await response.json()

    assert.notEqual(body.beforeId, body.afterId)
    assert.equal(body.prepared, true)
    assert.deepEqual(body.auth, {
      userId: 'u1',
    })
    assert.equal(response.headers.getSetCookie().length, 1)

    let newSessionResponse = await router.fetch(
      createRequest('https://app.example.com/me', response),
    )
    assert.deepEqual(await newSessionResponse.json(), {
      sessionId: body.afterId,
      auth: { userId: 'u1' },
    })

    let oldSessionResponse = await router.fetch(
      createRequest('https://app.example.com/me', prepareResponse),
    )
    let oldSessionBody = await oldSessionResponse.json()
    assert.notEqual(oldSessionBody.sessionId, body.beforeId)
    assert.equal(oldSessionBody.auth, null)
  })

  it('throws when session middleware has not run', async () => {
    let router = createRouter()
    router.post('/login', (context) => {
      completeAuth(context)
      return new Response('ok')
    })

    await assert.rejects(
      () => router.fetch('https://app.example.com/login', { method: 'POST' }),
      new Error('Session not found. Make sure session() middleware runs before completeAuth().'),
    )
  })
})
