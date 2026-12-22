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
import type { OIDCAuthProfile, OIDCAuthProviderOptions } from './oidc.ts'
import { createOIDCAuthProvider } from './oidc.ts'

const DEFAULT_METADATA = {
  issuer: 'https://issuer.example.com',
  authorization_endpoint: 'https://issuer.example.com/oauth2/v1/authorize',
  token_endpoint: 'https://issuer.example.com/oauth2/v1/token',
  userinfo_endpoint: 'https://issuer.example.com/oauth2/v1/userinfo',
}

describe('oidc provider', () => {
  it('discovers metadata, normalizes trailing issuer slashes, and caches across requests', async () => {
    let discoveryRequests = 0
    let provider = createProvider({ issuer: 'https://issuer.example.com/' })
    let restoreFetch = mockFetch(async (input) => {
      let url = toUrlString(input)

      if (url === 'https://issuer.example.com/.well-known/openid-configuration') {
        discoveryRequests += 1
        return Response.json(DEFAULT_METADATA)
      }

      throw new Error(`Unexpected fetch: ${url}`)
    })

    try {
      let router = createSessionRouter()
      router.get('/login/oidc', (context) => startExternalAuth(provider, context))

      let response1 = await router.fetch('https://app.example.com/login/oidc')
      let response2 = await router.fetch('https://app.example.com/login/oidc')
      let location1 = new URL(response1.headers.get('Location')!)
      let location2 = new URL(response2.headers.get('Location')!)

      assert.equal(discoveryRequests, 1)
      assert.equal(location1.origin, 'https://issuer.example.com')
      assert.equal(location1.pathname, '/oauth2/v1/authorize')
      assert.equal(location1.origin, location2.origin)
      assert.equal(location1.pathname, location2.pathname)
      assert.equal(location1.searchParams.get('scope'), 'openid profile email')
      assert.equal(location2.searchParams.get('scope'), 'openid profile email')
    } finally {
      restoreFetch()
    }
  })

  it('retries discovery after a failed metadata request', async () => {
    let discoveryRequests = 0
    let provider = createProvider()
    let restoreFetch = mockFetch(async (input) => {
      let url = toUrlString(input)

      if (url === 'https://issuer.example.com/.well-known/openid-configuration') {
        discoveryRequests += 1
        return discoveryRequests === 1
          ? Response.json({}, { status: 500 })
          : Response.json(DEFAULT_METADATA)
      }

      throw new Error(`Unexpected fetch: ${url}`)
    })

    try {
      let router = createSessionRouter()
      router.get('/login/oidc', (context) => startExternalAuth(provider, context))

      await assert.rejects(
        () => router.fetch('https://app.example.com/login/oidc'),
        /Failed to load OIDC metadata for "oidc"./,
      )

      let response = await router.fetch('https://app.example.com/login/oidc')
      let location = new URL(response.headers.get('Location')!)

      assert.equal(response.status, 302)
      assert.equal(discoveryRequests, 2)
      assert.equal(location.origin, 'https://issuer.example.com')
      assert.equal(location.pathname, '/oauth2/v1/authorize')
    } finally {
      restoreFetch()
    }
  })

  it('uses a custom discoveryUrl and rejects metadata missing required endpoints', async () => {
    let requestedUrls: string[] = []
    let restoreFetch = mockFetch(async (input) => {
      let url = toUrlString(input)
      requestedUrls.push(url)

      if (url === 'https://config.example.com/openid-config.json') {
        return Response.json(DEFAULT_METADATA)
      }

      return Response.json({
        issuer: 'https://issuer.example.com',
        authorization_endpoint: 'https://issuer.example.com/oauth2/v1/authorize',
      })
    })

    try {
      let customProvider = createProvider({
        discoveryUrl: 'https://config.example.com/openid-config.json',
      })
      let brokenProvider = createProvider()
      let router = createSessionRouter()
      router.get('/login/custom', (context) => startExternalAuth(customProvider, context))
      router.get('/login/broken', (context) => startExternalAuth(brokenProvider, context))

      let customResponse = await router.fetch('https://app.example.com/login/custom')
      assert.equal(customResponse.status, 302)

      await assert.rejects(
        () => router.fetch('https://app.example.com/login/broken'),
        new Error('OIDC metadata for "oidc" did not include a token_endpoint.'),
      )
      assert.deepEqual(requestedUrls, [
        'https://config.example.com/openid-config.json',
        'https://issuer.example.com/.well-known/openid-configuration',
      ])
    } finally {
      restoreFetch()
    }
  })

  it('includes authorizationParams without allowing overrides of core OAuth parameters', async () => {
    let provider = createProvider({
      metadata: DEFAULT_METADATA,
      authorizationParams: {
        prompt: 'login',
        audience: 'https://api.example.com',
        client_id: 'attacker-client',
        response_type: 'token',
        state: 'fixed-state',
        code_challenge_method: 'plain',
      },
    })
    let router = createSessionRouter()
    router.get('/login/oidc', (context) => startExternalAuth(provider, context))

    let response = await router.fetch('https://app.example.com/login/oidc')
    let location = new URL(response.headers.get('Location')!)

    assert.equal(location.searchParams.get('prompt'), 'login')
    assert.equal(location.searchParams.get('audience'), 'https://api.example.com')
    assert.equal(location.searchParams.get('client_id'), 'client-id')
    assert.equal(location.searchParams.get('response_type'), 'code')
    assert.notEqual(location.searchParams.get('state'), 'fixed-state')
    assert.equal(location.searchParams.get('code_challenge_method'), 'S256')
  })

  it('uses metadata override without discovery', async () => {
    let fetchCalls = 0
    let provider = createProvider({ metadata: DEFAULT_METADATA })
    let restoreFetch = mockFetch(async (input) => {
      fetchCalls += 1
      throw new Error(`Unexpected fetch: ${toUrlString(input)}`)
    })

    try {
      let router = createSessionRouter()
      router.get('/login/oidc', (context) => startExternalAuth(provider, context))

      let response = await router.fetch('https://app.example.com/login/oidc')

      assert.equal(response.status, 302)
      assert.equal(fetchCalls, 0)
      assert.equal(new URL(response.headers.get('Location')!).origin, 'https://issuer.example.com')
    } finally {
      restoreFetch()
    }
  })

  it('completes callback, verifies PKCE, normalizes claims, and applies mapProfile', async () => {
    let expectedChallenge: string | null = null
    let provider = createProvider({
      name: 'company-sso',
      mapProfile({ claims }) {
        return {
          sub: claims.sub,
          email: claims.email,
          handle: claims.preferred_username,
        }
      },
    })
    let restoreFetch = mockFetch(async (input, init) => {
      let url = toUrlString(input)

      if (url === 'https://issuer.example.com/.well-known/openid-configuration') {
        return Response.json(DEFAULT_METADATA)
      }

      if (url === 'https://issuer.example.com/oauth2/v1/token') {
        let body = new URLSearchParams(String(init?.body ?? ''))
        let verifier = body.get('code_verifier')
        assert.equal(body.get('code'), 'good-code')
        assert.ok(typeof verifier === 'string' && verifier.length > 0)
        assert.equal(await createCodeChallenge(verifier), expectedChallenge)
        return Response.json({
          access_token: 'oidc-access-token',
          token_type: 'Bearer',
          scope: 'openid profile email',
        })
      }

      if (url === 'https://issuer.example.com/oauth2/v1/userinfo') {
        return Response.json({
          sub: 'user-1',
          email: 'user@example.com',
          preferred_username: 'user.one',
        })
      }

      throw new Error(`Unexpected fetch: ${url}`)
    })

    try {
      let router = createSessionRouter()
      router.get('/login/oidc', (context) => startExternalAuth(provider, context))
      router.get('/auth/oidc/callback', async (context) => {
        let { result } = await finishExternalAuth(provider, context)
        return Response.json(result)
      })

      let loginResponse = await router.fetch('https://app.example.com/login/oidc')
      let loginLocation = new URL(loginResponse.headers.get('Location')!)
      let state = loginLocation.searchParams.get('state')
      expectedChallenge = loginLocation.searchParams.get('code_challenge')

      let response = await router.fetch(
        createRequest(
          `https://app.example.com/auth/oidc/callback?code=good-code&state=${state}`,
          loginResponse,
        ),
      )

      assert.deepEqual(await response.json(), {
        provider: 'company-sso',
        account: { provider: 'company-sso', providerAccountId: 'user-1' },
        profile: { sub: 'user-1', email: 'user@example.com', handle: 'user.one' },
        tokens: {
          accessToken: 'oidc-access-token',
          tokenType: 'Bearer',
          scope: ['openid', 'profile', 'email'],
        },
      })
    } finally {
      restoreFetch()
    }
  })

  it('fails when metadata omits userinfo_endpoint or userinfo omits a valid sub claim', async () => {
    let noUserinfoProvider = createProvider({
      metadata: {
        issuer: DEFAULT_METADATA.issuer,
        authorization_endpoint: DEFAULT_METADATA.authorization_endpoint,
        token_endpoint: DEFAULT_METADATA.token_endpoint,
      },
    })
    let missingSubProvider = createProvider({ metadata: DEFAULT_METADATA })
    let restoreFetch = mockFetch(async (input) => {
      let url = toUrlString(input)

      if (url === 'https://issuer.example.com/oauth2/v1/token') {
        return Response.json({ access_token: 'oidc-access-token', token_type: 'Bearer' })
      }

      if (url === 'https://issuer.example.com/oauth2/v1/userinfo') {
        return Response.json({ email: 'user@example.com' })
      }

      throw new Error(`Unexpected fetch: ${url}`)
    })

    try {
      let router = createSessionRouter()
      router.get('/login/no-ui', (context) => startExternalAuth(noUserinfoProvider, context))
      router.get('/cb/no-ui', async (context) =>
        Response.json(await finishExternalAuth(noUserinfoProvider, context)),
      )
      router.get('/login/no-sub', (context) => startExternalAuth(missingSubProvider, context))
      router.get('/cb/no-sub', async (context) =>
        Response.json(await finishExternalAuth(missingSubProvider, context)),
      )

      let login1 = await router.fetch('https://app.example.com/login/no-ui')
      let state1 = new URL(login1.headers.get('Location')!).searchParams.get('state')
      await assert.rejects(
        () =>
          router.fetch(
            createRequest(
              `https://app.example.com/cb/no-ui?code=good-code&state=${state1}`,
              login1,
            ),
          ),
        new Error('OIDC provider "oidc" did not publish a userinfo_endpoint.'),
      )

      let login2 = await router.fetch('https://app.example.com/login/no-sub')
      let state2 = new URL(login2.headers.get('Location')!).searchParams.get('state')
      await assert.rejects(
        () =>
          router.fetch(
            createRequest(
              `https://app.example.com/cb/no-sub?code=good-code&state=${state2}`,
              login2,
            ),
          ),
        new Error('OIDC provider "oidc" did not return a valid "sub" claim.'),
      )
    } finally {
      restoreFetch()
    }
  })
})

function createProvider<
  profile extends OIDCAuthProfile = OIDCAuthProfile,
  name extends string = 'oidc',
>(overrides: Partial<OIDCAuthProviderOptions<profile, name>> = {}) {
  return createOIDCAuthProvider<profile, name>({
    issuer: 'https://issuer.example.com',
    clientId: 'client-id',
    clientSecret: 'client-secret',
    redirectUri: 'https://app.example.com/auth/oidc/callback',
    ...overrides,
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

function toUrlString(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
}
