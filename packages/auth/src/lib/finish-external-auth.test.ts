import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie } from '@remix-run/cookie'
import { createRouter } from '@remix-run/fetch-router'
import { Session } from '@remix-run/session'
import { createMemorySessionStorage } from '@remix-run/session/memory-storage'
import { session as sessionMiddleware } from '@remix-run/session-middleware'

import { finishExternalAuth } from './finish-external-auth.ts'
import { createOAuthProvider } from './provider.ts'
import { createGitHubAuthProvider } from './providers/github.ts'
import { createGoogleAuthProvider } from './providers/google.ts'
import { startExternalAuth } from './start-external-auth.ts'
import { createRequest, mockFetch } from './test-utils.ts'
import { createCodeChallenge } from './utils.ts'

describe('finishExternalAuth()', () => {
  it('drops authority references from previously stored return targets', async () => {
    let provider = createOAuthProvider('test', {
      createAuthorizationURL: () => new URL('https://provider.example/authorize'),
      async handleCallback() {
        return {
          provider: 'test',
          account: { provider: 'test', providerAccountId: '123' },
          profile: {},
          tokens: { accessToken: 'test-token' },
        }
      },
    })
    let router = createSessionRouter()
    router.get('/', async (context) => {
      context.session.set('__auth', {
        provider: 'test',
        state: 'test-state',
        codeVerifier: 'test-verifier',
        returnTo: '//other.example',
      })
      let { returnTo } = await finishExternalAuth(provider, context)
      return new Response(null, { status: 302, headers: { Location: returnTo ?? '/' } })
    })

    let response = await router.fetch('https://app.example/?state=test-state')
    assert.equal(response.headers.get('Location'), '/')
  })

  it('completes a Google callback, verifies PKCE, preserves returnTo, and clears the transaction', async () => {
    let expectedChallenge: string | null = null
    let restoreFetch = mockFetch(async (input, init) => {
      let url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url

      if (url === 'https://oauth2.googleapis.com/token') {
        let body = new URLSearchParams(String(init?.body ?? ''))
        let codeVerifier = body.get('code_verifier')

        assert.equal(body.get('code'), 'good-code')
        assert.equal(body.get('grant_type'), 'authorization_code')
        assert.equal(body.get('client_id'), 'google-client-id')
        assert.equal(body.get('client_secret'), 'google-client-secret')
        assert.equal(body.get('redirect_uri'), 'https://app.example.com/auth/google/callback')
        assert.ok(typeof codeVerifier === 'string' && codeVerifier.length > 0)
        assert.equal(await createCodeChallenge(codeVerifier), expectedChallenge)

        return Response.json({
          access_token: 'access-token',
          token_type: 'Bearer',
          scope: 'openid email profile',
        })
      }

      if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return Response.json({ sub: 'u1', email: 'mj@example.com', name: 'Michael Jackson' })
      }

      throw new Error(`Unexpected fetch: ${url}`)
    })

    try {
      let provider = createGoogleProvider()
      let router = createSessionRouter()

      router.get('/login/google', (context) =>
        startExternalAuth(provider, context, {
          returnTo: context.url.searchParams.get('returnTo'),
        }),
      )
      router.get('/auth/google/callback', async (context) =>
        Response.json(await finishExternalAuth(provider, context)),
      )
      router.get('/inspect', ({ get }) => Response.json(get(Session).get('__auth') ?? null))

      let loginResponse = await router.fetch(
        'https://app.example.com/login/google?returnTo=/dashboard',
      )
      let loginLocation = new URL(loginResponse.headers.get('Location')!)
      let state = loginLocation.searchParams.get('state')
      expectedChallenge = loginLocation.searchParams.get('code_challenge')
      let callbackResponse = await router.fetch(
        createRequest(
          `https://app.example.com/auth/google/callback?code=good-code&state=${state}`,
          loginResponse,
        ),
      )
      let inspectResponse = await router.fetch(
        createRequest('https://app.example.com/inspect', callbackResponse),
      )

      assert.deepEqual(await callbackResponse.json(), {
        result: {
          provider: 'google',
          account: { provider: 'google', providerAccountId: 'u1' },
          profile: { sub: 'u1', email: 'mj@example.com', name: 'Michael Jackson' },
          tokens: {
            accessToken: 'access-token',
            tokenType: 'Bearer',
            scope: ['openid', 'email', 'profile'],
          },
        },
        returnTo: '/dashboard',
      })
      assert.equal(await inspectResponse.json(), null)
    } finally {
      restoreFetch()
    }
  })

  it('rethrows callback errors and clears the transaction', async () => {
    let { callbackResponse, remainingTransaction } = await runGoogleCallback(
      (state) =>
        `https://app.example.com/auth/google/callback?error=access_denied&error_description=Nope&state=${state}`,
    )

    assert.equal(callbackResponse.status, 400)
    assert.deepEqual(await callbackResponse.json(), { error: 'Nope' })
    assert.equal(remainingTransaction, null)
  })

  it('rejects missing or invalid OAuth state or code and clears the transaction', async () => {
    let invalidState = await runGoogleCallback(
      () => 'https://app.example.com/auth/google/callback?code=good-code&state=wrong',
    )
    assert.equal(invalidState.callbackResponse.status, 400)
    assert.deepEqual(await invalidState.callbackResponse.json(), { error: 'Invalid OAuth state.' })
    assert.equal(invalidState.remainingTransaction, null)

    let sameLengthInvalidState = await runGoogleCallback((state) => {
      let wrongState = `${state.slice(0, -1)}${state.endsWith('a') ? 'b' : 'a'}`
      return `https://app.example.com/auth/google/callback?code=good-code&state=${wrongState}`
    })
    assert.equal(sameLengthInvalidState.callbackResponse.status, 400)
    assert.deepEqual(await sameLengthInvalidState.callbackResponse.json(), {
      error: 'Invalid OAuth state.',
    })
    assert.equal(sameLengthInvalidState.remainingTransaction, null)

    let missingState = await runGoogleCallback(
      () => 'https://app.example.com/auth/google/callback?code=good-code',
    )
    assert.equal(missingState.callbackResponse.status, 400)
    assert.deepEqual(await missingState.callbackResponse.json(), {
      error: 'Missing "state" in OAuth callback request.',
    })
    assert.equal(missingState.remainingTransaction, null)

    let missingCode = await runGoogleCallback(
      (state) => `https://app.example.com/auth/google/callback?state=${state}`,
    )
    assert.equal(missingCode.callbackResponse.status, 400)
    assert.deepEqual(await missingCode.callbackResponse.json(), {
      error: 'Missing authorization code in OAuth callback request.',
    })
    assert.equal(missingCode.remainingTransaction, null)
  })

  it('rejects callbacks when the stored transaction is missing state and clears it', async () => {
    let provider = createGoogleProvider()
    let router = createSessionRouter()

    router.get('/seed', ({ get }) => {
      get(Session).set('__auth', { provider: 'google', codeVerifier: 'test-verifier' })
      return new Response('ok')
    })
    router.get('/auth/google/callback', async (context) => {
      try {
        return Response.json(await finishExternalAuth(provider, context))
      } catch (error) {
        return Response.json(
          { error: error instanceof Error ? error.message : 'unknown' },
          { status: 400 },
        )
      }
    })
    router.get('/inspect', ({ get }) => Response.json(get(Session).get('__auth') ?? null))

    let seedResponse = await router.fetch('https://app.example.com/seed')
    let callbackResponse = await router.fetch(
      createRequest(
        'https://app.example.com/auth/google/callback?code=good-code&state=some-state',
        seedResponse,
      ),
    )
    let inspectResponse = await router.fetch(
      createRequest('https://app.example.com/inspect', callbackResponse),
    )

    assert.equal(callbackResponse.status, 400)
    assert.deepEqual(await callbackResponse.json(), { error: 'Invalid OAuth state.' })
    assert.equal(await inspectResponse.json(), null)
  })

  it('rejects callbacks when the stored transaction is missing or belongs to another provider', async () => {
    let google = createGoogleProvider()
    let github = createGitHubAuthProvider({
      clientId: 'github-client-id',
      clientSecret: 'github-client-secret',
      redirectUri: 'https://app.example.com/auth/github/callback',
    })
    let router = createSessionRouter()

    router.get('/login/google', (context) => startExternalAuth(google, context))
    router.get('/auth/github/callback', async (context) => {
      try {
        return Response.json(await finishExternalAuth(github, context))
      } catch (error) {
        return Response.json(
          { error: error instanceof Error ? error.message : 'unknown' },
          { status: 400 },
        )
      }
    })
    router.get('/inspect', ({ get }) => Response.json(get(Session).get('__auth') ?? null))

    let noTxResponse = await router.fetch(
      'https://app.example.com/auth/github/callback?code=good-code&state=some-state',
    )
    assert.equal(noTxResponse.status, 400)
    assert.deepEqual(await noTxResponse.json(), {
      error: 'Missing OAuth transaction for "github".',
    })

    let loginResponse = await router.fetch('https://app.example.com/login/google')
    let state = new URL(loginResponse.headers.get('Location')!).searchParams.get('state')
    let mismatchResponse = await router.fetch(
      createRequest(
        `https://app.example.com/auth/github/callback?code=good-code&state=${state}`,
        loginResponse,
      ),
    )
    let inspectResponse = await router.fetch(
      createRequest('https://app.example.com/inspect', mismatchResponse),
    )

    assert.equal(mismatchResponse.status, 400)
    assert.deepEqual(await mismatchResponse.json(), {
      error: 'Missing OAuth transaction for "github".',
    })
    assert.equal(await inspectResponse.json(), null)
  })

  it('stores, reads, and clears transactions under a custom transactionKey', async () => {
    let provider = createOAuthProvider('custom', {
      createAuthorizationURL(transaction) {
        let url = new URL('https://custom.example/authorize')
        url.searchParams.set('state', transaction.state)
        return url
      },
      async handleCallback() {
        return {
          provider: 'custom',
          account: { provider: 'custom', providerAccountId: 'u1' },
          profile: { id: 'u1' },
          tokens: { accessToken: 'tok' },
        }
      },
    })
    let router = createSessionRouter()

    router.get('/login', (context) =>
      startExternalAuth(provider, context, {
        transactionKey: '__custom_tx',
        returnTo: '/billing',
      }),
    )
    router.get('/callback', async (context) =>
      Response.json(await finishExternalAuth(provider, context, { transactionKey: '__custom_tx' })),
    )
    router.get('/inspect', ({ get }) => {
      let session = get(Session)
      return Response.json({
        defaultKey: session.get('__auth') ?? null,
        customKey: session.get('__custom_tx') ?? null,
      })
    })

    let loginResponse = await router.fetch('https://app.example.com/login')
    let beforeCallback = await (
      await router.fetch(createRequest('https://app.example.com/inspect', loginResponse))
    ).json()
    assert.equal(beforeCallback.defaultKey, null)
    assert.equal(beforeCallback.customKey.provider, 'custom')

    let state = new URL(loginResponse.headers.get('Location')!).searchParams.get('state')
    let callbackResponse = await router.fetch(
      createRequest(`https://app.example.com/callback?state=${state}`, loginResponse),
    )
    let afterCallback = await (
      await router.fetch(createRequest('https://app.example.com/inspect', callbackResponse))
    ).json()

    assert.equal(callbackResponse.status, 200)
    assert.equal((await callbackResponse.json()).returnTo, '/billing')
    assert.equal(afterCallback.customKey, null)
  })

  it('rejects HTTP 200 OAuth error payloads and token responses omitting access_token', async () => {
    let restoreErrorFetch = mockFetch(async () =>
      Response.json({
        error: 'bad_verification_code',
        error_description: 'The code passed is incorrect or expired.',
      }),
    )
    try {
      let { callbackResponse, remainingTransaction } = await runGoogleCallback(
        (state) => `https://app.example.com/auth/google/callback?code=bad-code&state=${state}`,
      )
      assert.equal(callbackResponse.status, 400)
      assert.deepEqual(await callbackResponse.json(), {
        error: 'The code passed is incorrect or expired.',
      })
      assert.equal(remainingTransaction, null)
    } finally {
      restoreErrorFetch()
    }

    let restoreMissingTokenFetch = mockFetch(async () => Response.json({ token_type: 'Bearer' }))
    try {
      let { callbackResponse, remainingTransaction } = await runGoogleCallback(
        (state) => `https://app.example.com/auth/google/callback?code=good-code&state=${state}`,
      )
      assert.equal(callbackResponse.status, 400)
      assert.deepEqual(await callbackResponse.json(), {
        error: 'OAuth token response did not include an access token.',
      })
      assert.equal(remainingTransaction, null)
    } finally {
      restoreMissingTokenFetch()
    }
  })
})

function createGoogleProvider() {
  return createGoogleAuthProvider({
    clientId: 'google-client-id',
    clientSecret: 'google-client-secret',
    redirectUri: 'https://app.example.com/auth/google/callback',
  })
}

function createSessionRouter() {
  return createRouter({
    middleware: [
      sessionMiddleware(
        createCookie('__session', { secrets: ['secret1'] }),
        createMemorySessionStorage(),
      ),
    ],
  })
}

async function runGoogleCallback(buildCallbackUrl: (state: string) => string) {
  let provider = createGoogleProvider()
  let router = createSessionRouter()

  router.get('/login/google', (context) => startExternalAuth(provider, context))
  router.get('/auth/google/callback', async (context) => {
    try {
      return Response.json(await finishExternalAuth(provider, context))
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : 'unknown' },
        { status: 400 },
      )
    }
  })
  router.get('/inspect', ({ get }) => Response.json(get(Session).get('__auth') ?? null))

  let loginResponse = await router.fetch('https://app.example.com/login/google')
  let state = new URL(loginResponse.headers.get('Location')!).searchParams.get('state')!
  let callbackResponse = await router.fetch(createRequest(buildCallbackUrl(state), loginResponse))
  let inspectResponse = await router.fetch(
    createRequest('https://app.example.com/inspect', callbackResponse),
  )

  return {
    callbackResponse,
    remainingTransaction: await inspectResponse.json(),
  }
}
