import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie } from '@remix-run/cookie'
import { createRouter } from '@remix-run/fetch-router'
import { createMemorySessionStorage } from '@remix-run/session/memory-storage'
import { session as sessionMiddleware } from '@remix-run/session-middleware'

import { startExternalAuth } from '../start-external-auth.ts'
import { mockFetch } from '../test-utils.ts'
import { createAuth0AuthProvider } from './auth0.ts'

describe('auth0 provider', () => {
  it('derives and normalizes the issuer from the Auth0 domain', async () => {
    let bareProvider = createAuth0AuthProvider({
      domain: 'tenant.us.auth0.com',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      redirectUri: 'https://app.example.com/auth/auth0/callback',
    })
    let fullUrlProvider = createAuth0AuthProvider({
      domain: 'https://tenant.us.auth0.com/some/path?foo=bar#frag',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      redirectUri: 'https://app.example.com/auth/auth0/callback',
    })
    let restoreFetch = mockFetch(async (input) => {
      let url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url

      assert.equal(url, 'https://tenant.us.auth0.com/.well-known/openid-configuration')

      return Response.json({
        issuer: 'https://tenant.us.auth0.com/',
        authorization_endpoint: 'https://tenant.us.auth0.com/authorize',
        token_endpoint: 'https://tenant.us.auth0.com/oauth/token',
        userinfo_endpoint: 'https://tenant.us.auth0.com/userinfo',
      })
    })

    try {
      let router = createRouter({
        middleware: [
          sessionMiddleware(
            createCookie('__session', { secrets: ['secret1'] }),
            createMemorySessionStorage(),
          ),
        ],
      })
      router.get('/login/bare', (context) => startExternalAuth(bareProvider, context))
      router.get('/login/full', (context) => startExternalAuth(fullUrlProvider, context))

      let bareResponse = await router.fetch('https://app.example.com/login/bare')
      let fullResponse = await router.fetch('https://app.example.com/login/full')

      assert.equal(bareProvider.name, 'auth0')
      assert.equal(bareResponse.status, 302)
      assert.equal(
        new URL(bareResponse.headers.get('Location')!).origin,
        'https://tenant.us.auth0.com',
      )
      assert.equal(fullResponse.status, 302)
      assert.equal(
        new URL(fullResponse.headers.get('Location')!).origin,
        'https://tenant.us.auth0.com',
      )
    } finally {
      restoreFetch()
    }
  })
})
