import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createRouter, type Middleware } from '@remix-run/fetch-router'

import { Auth, auth, type AuthScheme, type AuthState } from './auth.ts'
import { requireAuth, type RequireAuthOptions } from './require-auth.ts'

function createProtectedRouter(
  authenticate: AuthScheme['authenticate'],
  options?: RequireAuthOptions,
) {
  let handlerCalled = false
  let router = createRouter({
    middleware: [
      auth({
        schemes: [{ name: 'bearer', authenticate }],
      }),
      requireAuth(options),
    ],
  })

  router.get('/private', () => {
    handlerCalled = true
    return new Response('OK')
  })

  return {
    router,
    wasHandlerCalled: () => handlerCalled,
  }
}

describe('requireAuth middleware', () => {
  it('passes through when request is authenticated', async () => {
    let { router, wasHandlerCalled } = createProtectedRouter(() => ({
      status: 'success',
      identity: { id: 123 },
    }))

    let response = await router.fetch('https://remix.run/private')

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'OK')
    assert.equal(wasHandlerCalled(), true)
  })

  it('installs context.auth when auth state was set without a direct property', async () => {
    let direct: unknown
    let keyed: unknown

    let loadAuth: Middleware<{ key: typeof Auth; value: AuthState<{ id: number }> }> = (
      context,
      next,
    ) => {
      context.set(Auth, {
        ok: true,
        identity: { id: 123 },
        method: 'custom',
      })
      return next()
    }
    let router = createRouter({
      middleware: [loadAuth, requireAuth<{ id: number }>()] as const,
    })

    router.get('/', (context) => {
      direct = context.auth
      keyed = context.get(Auth)
      return new Response('OK')
    })

    let response = await router.fetch('https://remix.run/')

    assert.equal(response.status, 200)
    assert.equal(direct, keyed)
    assert.deepEqual(direct, {
      ok: true,
      identity: { id: 123 },
      method: 'custom',
    })
  })

  it('returns default 401 response without WWW-Authenticate when unauthenticated', async () => {
    let { router, wasHandlerCalled } = createProtectedRouter(() => null)

    let response = await router.fetch('https://remix.run/private')

    assert.equal(response.status, 401)
    assert.equal(await response.text(), 'Unauthorized')
    assert.equal(response.headers.get('WWW-Authenticate'), null)
    assert.equal(wasHandlerCalled(), false)
  })

  it('supports a custom failure response callback', async () => {
    let { router, wasHandlerCalled } = createProtectedRouter(
      () => ({
        status: 'failure',
        code: 'invalid_credentials',
        message: 'Bad token',
      }),
      {
        async onFailure(context, authState) {
          return Response.json(
            {
              path: context.url.pathname,
              error: authState.error?.message,
            },
            { status: 401 },
          )
        },
      },
    )

    let response = await router.fetch('https://remix.run/private')

    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), {
      path: '/private',
      error: 'Bad token',
    })
    assert.equal(response.headers.get('WWW-Authenticate'), null)
    assert.equal(wasHandlerCalled(), false)
  })

  it('adds WWW-Authenticate header to default and custom responses when challenge is present', async () => {
    let failWithChallenge: AuthScheme['authenticate'] = () => ({
      status: 'failure',
      code: 'invalid_credentials',
      message: 'Invalid token',
      challenge: 'Bearer realm="api"',
    })

    let defaultCase = createProtectedRouter(failWithChallenge)
    let defaultResponse = await defaultCase.router.fetch('https://remix.run/private')

    assert.equal(defaultResponse.status, 401)
    assert.equal(await defaultResponse.text(), 'Unauthorized')
    assert.equal(defaultResponse.headers.get('WWW-Authenticate'), 'Bearer realm="api"')

    let customCase = createProtectedRouter(failWithChallenge, {
      onFailure() {
        return new Response('Denied', {
          status: 401,
          headers: { 'X-Auth-Reason': 'expired' },
        })
      },
    })
    let customResponse = await customCase.router.fetch('https://remix.run/private')

    assert.equal(customResponse.status, 401)
    assert.equal(await customResponse.text(), 'Denied')
    assert.equal(customResponse.headers.get('X-Auth-Reason'), 'expired')
    assert.equal(customResponse.headers.get('WWW-Authenticate'), 'Bearer realm="api"')
  })

  it('does not overwrite existing WWW-Authenticate header', async () => {
    let { router } = createProtectedRouter(
      () => ({
        status: 'failure',
        code: 'invalid_credentials',
        message: 'Invalid token',
        challenge: 'Bearer realm="api"',
      }),
      {
        onFailure() {
          return new Response('Forbidden', {
            status: 403,
            headers: {
              'WWW-Authenticate': 'Custom realm="admin"',
            },
          })
        },
      },
    )

    let response = await router.fetch('https://remix.run/private')

    assert.equal(response.status, 403)
    assert.equal(await response.text(), 'Forbidden')
    assert.equal(response.headers.get('WWW-Authenticate'), 'Custom realm="admin"')
  })

  it('throws a clear error when auth middleware did not run first', async () => {
    let router = createRouter({
      middleware: [requireAuth()],
    })

    router.get('/', () => new Response('OK'))

    await assert.rejects(async () => {
      await router.fetch('https://remix.run/')
    }, new Error('Auth state not found. Make sure auth() middleware runs before requireAuth().'))
  })
})
