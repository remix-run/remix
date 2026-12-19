import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie } from '@remix-run/cookie'
import { createRouter } from '@remix-run/fetch-router'
import { createMemorySessionStorage } from '@remix-run/session/memory-storage'
import { session as sessionMiddleware } from '@remix-run/session-middleware'

import { finishExternalAuth } from '../finish-external-auth.ts'
import { startExternalAuth } from '../start-external-auth.ts'
import { createRequest, mockFetch } from '../test-utils.ts'
import { createFacebookAuthProvider } from './facebook.ts'

describe('facebook provider', () => {
  it('redirects to the Facebook authorization endpoint with default and configured scopes', async () => {
    let defaultProvider = createFacebookAuthProvider({
      clientId: 'facebook-client-id',
      clientSecret: 'facebook-client-secret',
      redirectUri: 'https://app.example.com/auth/facebook/callback',
    })
    let customProvider = createFacebookAuthProvider({
      clientId: 'facebook-client-id',
      clientSecret: 'facebook-client-secret',
      redirectUri: 'https://app.example.com/auth/facebook/callback',
      scopes: ['email'],
    })
    let router = createRouter({
      middleware: [
        sessionMiddleware(
          createCookie('__session', { secrets: ['secret1'] }),
          createMemorySessionStorage(),
        ),
      ],
    })
    router.get('/login/default', (context) => startExternalAuth(defaultProvider, context))
    router.get('/login/custom', (context) => startExternalAuth(customProvider, context))

    let response = await router.fetch('https://app.example.com/login/default')
    let location = new URL(response.headers.get('Location')!)

    assert.equal(response.status, 302)
    assert.equal(location.origin, 'https://www.facebook.com')
    assert.equal(location.pathname, '/dialog/oauth')
    assert.equal(location.searchParams.get('client_id'), 'facebook-client-id')
    assert.equal(
      location.searchParams.get('redirect_uri'),
      'https://app.example.com/auth/facebook/callback',
    )
    assert.equal(location.searchParams.get('response_type'), 'code')
    assert.equal(location.searchParams.get('scope'), 'public_profile email')
    assert.ok((location.searchParams.get('state') ?? '').length > 0)
    assert.ok((location.searchParams.get('code_challenge') ?? '').length > 0)
    assert.equal(location.searchParams.get('code_challenge_method'), 'S256')

    let customResponse = await router.fetch('https://app.example.com/login/custom')
    assert.equal(
      new URL(customResponse.headers.get('Location')!).searchParams.get('scope'),
      'email',
    )
  })

  it('normalizes Facebook profiles and tokens', async (t) => {
    t.useFakeTimers({ now: new Date('2030-01-01T00:00:00Z') })

    let response = await finishFacebookLogin({
      id: 'fb_123',
      name: 'Michael Jackson',
      email: 'mj@example.com',
      picture: { data: { url: 'https://example.com/avatar.png' } },
    })
    let body = await response.json()

    assert.equal(body.provider, 'facebook')
    assert.deepEqual(body.account, { provider: 'facebook', providerAccountId: 'fb_123' })
    assert.deepEqual(body.profile, {
      id: 'fb_123',
      name: 'Michael Jackson',
      email: 'mj@example.com',
      picture: { data: { url: 'https://example.com/avatar.png' } },
    })
    assert.equal(body.tokens.accessToken, 'facebook-token')
    assert.equal(body.tokens.tokenType, 'bearer')
    assert.equal(body.tokens.expiresAt, '2030-01-01T01:00:00.000Z')
  })

  it('fails when the Facebook profile does not include a valid id', async () => {
    let response = await finishFacebookLogin({
      name: 'Michael Jackson',
      email: 'mj@example.com',
    })

    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), {
      error: 'Facebook profile did not include a valid id.',
    })
  })
})

async function finishFacebookLogin(profile: Record<string, unknown>): Promise<Response> {
  let restoreFetch = mockFetch(async (input) => {
    let url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url

    if (url === 'https://graph.facebook.com/oauth/access_token') {
      return Response.json({
        access_token: 'facebook-token',
        token_type: 'bearer',
        expires_in: 3600,
      })
    }

    if (url === 'https://graph.facebook.com/me?fields=id,name,email,picture') {
      return Response.json(profile)
    }

    throw new Error(`Unexpected fetch: ${url}`)
  })

  try {
    let provider = createFacebookAuthProvider({
      clientId: 'facebook-client-id',
      clientSecret: 'facebook-client-secret',
      redirectUri: 'https://app.example.com/auth/facebook/callback',
    })
    let router = createRouter({
      middleware: [
        sessionMiddleware(
          createCookie('__session', { secrets: ['secret1'] }),
          createMemorySessionStorage(),
        ),
      ],
    })

    router.get('/login/facebook', (context) => startExternalAuth(provider, context))
    router.get('/auth/facebook/callback', async (context) => {
      try {
        let { result } = await finishExternalAuth(provider, context)
        return Response.json(result)
      } catch (error) {
        return Response.json(
          { error: error instanceof Error ? error.message : 'unknown' },
          { status: 400 },
        )
      }
    })

    let loginResponse = await router.fetch('https://app.example.com/login/facebook')
    let state = new URL(loginResponse.headers.get('Location')!).searchParams.get('state')
    return await router.fetch(
      createRequest(
        `https://app.example.com/auth/facebook/callback?code=facebook-code&state=${state}`,
        loginResponse,
      ),
    )
  } finally {
    restoreFetch()
  }
}
