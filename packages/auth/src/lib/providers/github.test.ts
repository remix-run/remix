import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie } from '@remix-run/cookie'
import { createRouter } from '@remix-run/fetch-router'
import { createMemorySessionStorage } from '@remix-run/session/memory-storage'
import { session as sessionMiddleware } from '@remix-run/session-middleware'

import { finishExternalAuth } from '../finish-external-auth.ts'
import { startExternalAuth } from '../start-external-auth.ts'
import { createRequest, mockFetch } from '../test-utils.ts'
import type { GitHubAuthProviderEmail } from './github.ts'
import { createGitHubAuthProvider } from './github.ts'

describe('github provider', () => {
  it('redirects to the GitHub authorization endpoint with configured scopes', async () => {
    let provider = createGitHubAuthProvider({
      clientId: 'github-client-id',
      clientSecret: 'github-client-secret',
      redirectUri: 'https://app.example.com/auth/github/callback',
      scopes: ['read:user', 'repo'],
    })
    let router = createRouter({
      middleware: [
        sessionMiddleware(
          createCookie('__session', { secrets: ['secret1'] }),
          createMemorySessionStorage(),
        ),
      ],
    })
    router.get('/login/github', (context) => startExternalAuth(provider, context))

    let response = await router.fetch('https://app.example.com/login/github')
    let location = new URL(response.headers.get('Location')!)

    assert.equal(response.status, 302)
    assert.equal(location.origin, 'https://github.com')
    assert.equal(location.pathname, '/login/oauth/authorize')
    assert.equal(location.searchParams.get('client_id'), 'github-client-id')
    assert.equal(
      location.searchParams.get('redirect_uri'),
      'https://app.example.com/auth/github/callback',
    )
    assert.equal(location.searchParams.get('scope'), 'read:user repo')
    assert.ok((location.searchParams.get('state') ?? '').length > 0)
    assert.ok((location.searchParams.get('code_challenge') ?? '').length > 0)
    assert.equal(location.searchParams.get('code_challenge_method'), 'S256')
  })

  it('hydrates missing email addresses from the GitHub email API', async () => {
    let { response } = await finishGitHubLogin(
      { id: 123, login: 'mjackson', email: null, name: 'Michael Jackson' },
      [
        { email: 'unverified@example.com', primary: false, verified: false },
        { email: 'secondary@example.com', primary: false, verified: true },
        { email: 'mj@example.com', primary: true, verified: true },
      ],
    )

    assert.deepEqual(await response.json(), {
      provider: 'github',
      account: { provider: 'github', providerAccountId: '123' },
      profile: { id: 123, login: 'mjackson', email: 'mj@example.com', name: 'Michael Jackson' },
      tokens: {
        accessToken: 'github-token',
        tokenType: 'bearer',
        scope: ['read:user', 'user:email'],
      },
    })
  })

  it('uses a verified secondary email when the primary email is unverified', async () => {
    let { response } = await finishGitHubLogin({ id: 123, login: 'mjackson', email: null }, [
      { email: 'primary@example.com', primary: true, verified: false },
      { email: 'secondary@example.com', primary: false, verified: true },
      { email: 'another@example.com', primary: false, verified: true },
    ])
    let body = await response.json()

    assert.equal(response.status, 200)
    assert.equal(body.profile.email, 'secondary@example.com')
    assert.deepEqual(body.account, { provider: 'github', providerAccountId: '123' })
  })

  it('keeps the profile email unchanged when no verified GitHub emails are returned', async () => {
    let nullEmail = { id: 123, login: 'mjackson', email: null }
    let unverifiedRes = await finishGitHubLogin(nullEmail, [
      { email: 'primary@example.com', primary: true, verified: false },
      { email: 'secondary@example.com', primary: false, verified: false },
    ])
    assert.deepEqual((await unverifiedRes.response.json()).profile, nullEmail)

    let omittedEmail = { id: 123, login: 'mjackson' }
    let omittedRes = await finishGitHubLogin(omittedEmail, [
      { email: 'secondary@example.com', primary: false, verified: false },
    ])
    assert.deepEqual((await omittedRes.response.json()).profile, omittedEmail)

    let emptyRes = await finishGitHubLogin(nullEmail, [])
    let emptyBody = await emptyRes.response.json()
    assert.equal(emptyBody.profile.email, null)
    assert.equal(emptyBody.account.providerAccountId, '123')
  })

  it('uses the primary profile email without calling the GitHub email API', async () => {
    let { response, emailRequests } = await finishGitHubLogin(
      { id: 123, login: 'mjackson', email: 'mj@example.com', name: 'Michael Jackson' },
      [],
    )

    assert.equal((await response.json()).profile.email, 'mj@example.com')
    assert.equal(emailRequests, 0)
  })

  it('fails when the GitHub profile does not include a valid id', async () => {
    let { response } = await finishGitHubLogin(
      { login: 'mjackson', email: 'mj@example.com', name: 'Michael Jackson' },
      [],
    )

    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), {
      error: 'GitHub profile did not include a valid id.',
    })
  })
})

async function finishGitHubLogin(
  profile: Record<string, unknown>,
  emails: GitHubAuthProviderEmail[],
): Promise<{ response: Response; emailRequests: number }> {
  let emailRequests = 0
  let restoreFetch = mockFetch(async (input) => {
    let url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url

    if (url === 'https://github.com/login/oauth/access_token') {
      return Response.json({
        access_token: 'github-token',
        token_type: 'bearer',
        scope: 'read:user,user:email',
      })
    }

    if (url === 'https://api.github.com/user') {
      return Response.json(profile)
    }

    if (url === 'https://api.github.com/user/emails') {
      emailRequests += 1
      return Response.json(emails)
    }

    throw new Error(`Unexpected fetch: ${url}`)
  })

  try {
    let provider = createGitHubAuthProvider({
      clientId: 'github-client-id',
      clientSecret: 'github-client-secret',
      redirectUri: 'https://app.example.com/auth/github/callback',
    })
    let router = createRouter({
      middleware: [
        sessionMiddleware(
          createCookie('__session', { secrets: ['secret1'] }),
          createMemorySessionStorage(),
        ),
      ],
    })

    router.get('/login/github', (context) => startExternalAuth(provider, context))
    router.get('/auth/github/callback', async (context) => {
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

    let loginResponse = await router.fetch('https://app.example.com/login/github')
    let location = loginResponse.headers.get('Location')
    assert.ok(location)
    let state = new URL(location).searchParams.get('state')

    let response = await router.fetch(
      createRequest(
        `https://app.example.com/auth/github/callback?code=github-code&state=${state}`,
        loginResponse,
      ),
    )

    return { response, emailRequests }
  } finally {
    restoreFetch()
  }
}
