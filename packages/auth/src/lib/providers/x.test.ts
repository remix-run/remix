import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie } from '@remix-run/cookie'
import { createRouter } from '@remix-run/fetch-router'
import { createMemorySessionStorage } from '@remix-run/session/memory-storage'
import { session as sessionMiddleware } from '@remix-run/session-middleware'

import { finishExternalAuth } from '../finish-external-auth.ts'
import { startExternalAuth } from '../start-external-auth.ts'
import { createRequest, mockFetch } from '../test-utils.ts'
import { createCodeChallenge } from '../utils.ts'
import { createXAuthProvider } from './x.ts'

describe('x provider', () => {
  it('redirects to the X authorization endpoint with default PKCE parameters', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createMemorySessionStorage()
    let provider = createXAuthProvider({
      clientId: 'x-client-id',
      clientSecret: 'x-client-secret',
      redirectUri: 'https://app.example.com/auth/x/callback',
    })
    let router = createRouter({
      middleware: [sessionMiddleware(cookie, storage)],
    })

    router.get('/login/x', (context) => startExternalAuth(provider, context))

    let response = await router.fetch('https://app.example.com/login/x')
    let location = new URL(response.headers.get('Location')!)

    assert.equal(response.status, 302)
    assert.equal(location.origin, 'https://x.com')
    assert.equal(location.pathname, '/i/oauth2/authorize')
    assert.equal(location.searchParams.get('client_id'), 'x-client-id')
    assert.equal(
      location.searchParams.get('redirect_uri'),
      'https://app.example.com/auth/x/callback',
    )
    assert.equal(location.searchParams.get('response_type'), 'code')
    assert.equal(location.searchParams.get('scope'), 'tweet.read users.read')
    assert.ok((location.searchParams.get('state') ?? '').length > 0)
    assert.ok((location.searchParams.get('code_challenge') ?? '').length > 0)
    assert.equal(location.searchParams.get('code_challenge_method'), 'S256')
  })

  it('uses configured scopes in the X authorization URL', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createMemorySessionStorage()
    let provider = createXAuthProvider({
      clientId: 'x-client-id',
      clientSecret: 'x-client-secret',
      redirectUri: 'https://app.example.com/auth/x/callback',
      scopes: ['users.read'],
    })
    let router = createRouter({
      middleware: [sessionMiddleware(cookie, storage)],
    })

    router.get('/login/x', (context) => startExternalAuth(provider, context))

    let response = await router.fetch('https://app.example.com/login/x')
    let location = new URL(response.headers.get('Location')!)

    assert.equal(location.searchParams.get('scope'), 'users.read')
  })

  it('normalizes X profiles and exchanges tokens with HTTP basic auth', async () => {
    let expectedChallenge: string | null = null
    let restoreFetch = mockFetch(async (input, init) => {
      let url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url

      if (url === 'https://api.x.com/2/oauth2/token') {
        let body = new URLSearchParams(String(init?.body ?? ''))
        let headers = new Headers(init?.headers)
        let codeVerifier = body.get('code_verifier')

        assert.equal(headers.get('Authorization'), `Basic ${btoa('x-client-id:x-client-secret')}`)
        assert.equal(body.get('grant_type'), 'authorization_code')
        assert.equal(body.get('code'), 'x-code')
        assert.equal(body.get('redirect_uri'), 'https://app.example.com/auth/x/callback')
        assert.ok(typeof codeVerifier === 'string' && codeVerifier.length > 0)
        assert.equal(await createCodeChallenge(codeVerifier), expectedChallenge)
        assert.equal(body.get('client_id'), null)
        assert.equal(body.get('client_secret'), null)

        return Response.json({
          access_token: 'x-token',
          token_type: 'bearer',
          scope: 'tweet.read users.read',
        })
      }

      if (
        url ===
        'https://api.x.com/2/users/me?user.fields=profile_image_url,verified,description,url'
      ) {
        return Response.json({
          data: {
            id: 'x-user-1',
            name: 'X Person',
            username: 'xperson',
            profile_image_url: 'https://example.com/x-avatar.png',
            verified: true,
          },
        })
      }

      throw new Error(`Unexpected fetch: ${url}`)
    })

    try {
      let cookie = createCookie('__session', { secrets: ['secret1'] })
      let storage = createMemorySessionStorage()
      let provider = createXAuthProvider({
        clientId: 'x-client-id',
        clientSecret: 'x-client-secret',
        redirectUri: 'https://app.example.com/auth/x/callback',
      })
      let router = createRouter({
        middleware: [sessionMiddleware(cookie, storage)],
      })

      router.get('/login/x', (context) => startExternalAuth(provider, context))
      router.get('/auth/x/callback', async (context) => {
        let { result } = await finishExternalAuth(provider, context)
        return Response.json(result)
      })

      let loginResponse = await router.fetch('https://app.example.com/login/x')
      let loginLocation = new URL(loginResponse.headers.get('Location')!)
      let state = loginLocation.searchParams.get('state')
      expectedChallenge = loginLocation.searchParams.get('code_challenge')
      let response = await router.fetch(
        createRequest(
          `https://app.example.com/auth/x/callback?code=x-code&state=${state}`,
          loginResponse,
        ),
      )

      let body = await response.json()

      assert.equal(body.provider, 'x')
      assert.deepEqual(body.account, {
        provider: 'x',
        providerAccountId: 'x-user-1',
      })
      assert.deepEqual(body.profile, {
        id: 'x-user-1',
        name: 'X Person',
        username: 'xperson',
        profile_image_url: 'https://example.com/x-avatar.png',
        verified: true,
      })
      assert.equal(body.tokens.accessToken, 'x-token')
      assert.equal(body.tokens.tokenType, 'bearer')
      assert.deepEqual(body.tokens.scope, ['tweet.read', 'users.read'])
    } finally {
      restoreFetch()
    }
  })

  it('fails when the X profile is missing required fields', async () => {
    let missingId = await finishXLogin({ name: 'X Person', username: 'xperson' })
    assert.equal(missingId.status, 400)
    assert.deepEqual(await missingId.json(), { error: 'X profile did not include a valid id.' })

    let missingUsername = await finishXLogin({ id: 'x-user-1', name: 'X Person' })
    assert.equal(missingUsername.status, 400)
    assert.deepEqual(await missingUsername.json(), {
      error: 'X profile did not include a valid username.',
    })

    let missingName = await finishXLogin({ id: 'x-user-1', username: 'xperson' })
    assert.equal(missingName.status, 400)
    assert.deepEqual(await missingName.json(), { error: 'X profile did not include a valid name.' })
  })
})

async function finishXLogin(profileData: Record<string, unknown>): Promise<Response> {
  let restoreFetch = mockFetch(async (input) => {
    let url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url

    if (url === 'https://api.x.com/2/oauth2/token') {
      return Response.json({
        access_token: 'x-token',
        token_type: 'bearer',
        scope: 'tweet.read users.read',
      })
    }

    if (
      url === 'https://api.x.com/2/users/me?user.fields=profile_image_url,verified,description,url'
    ) {
      return Response.json({ data: profileData })
    }

    throw new Error(`Unexpected fetch: ${url}`)
  })

  try {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createMemorySessionStorage()
    let provider = createXAuthProvider({
      clientId: 'x-client-id',
      clientSecret: 'x-client-secret',
      redirectUri: 'https://app.example.com/auth/x/callback',
    })
    let router = createRouter({
      middleware: [sessionMiddleware(cookie, storage)],
    })

    router.get('/login/x', (context) => startExternalAuth(provider, context))
    router.get('/auth/x/callback', async (context) => {
      try {
        let { result } = await finishExternalAuth(provider, context)
        return Response.json(result)
      } catch (error) {
        return Response.json(
          {
            error: error instanceof Error ? error.message : 'unknown',
          },
          { status: 400 },
        )
      }
    })

    let loginResponse = await router.fetch('https://app.example.com/login/x')
    let state = new URL(loginResponse.headers.get('Location')!).searchParams.get('state')
    return await router.fetch(
      createRequest(
        `https://app.example.com/auth/x/callback?code=x-code&state=${state}`,
        loginResponse,
      ),
    )
  } finally {
    restoreFetch()
  }
}
