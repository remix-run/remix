import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie } from '@remix-run/cookie'
import { createRouter } from '@remix-run/fetch-router'
import { createMemorySessionStorage } from '@remix-run/session/memory-storage'
import { session as sessionMiddleware } from '@remix-run/session-middleware'

import { startExternalAuth } from '../start-external-auth.ts'
import { mockFetch } from '../test-utils.ts'
import { createMicrosoftAuthProvider } from './microsoft.ts'

describe('microsoft provider', () => {
  it('uses the configured Microsoft tenant and defaults to common', async () => {
    let orgProvider = createMicrosoftAuthProvider({
      tenant: 'organizations',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      redirectUri: 'https://app.example.com/auth/microsoft/callback',
    })
    let defaultProvider = createMicrosoftAuthProvider({
      clientId: 'client-id',
      clientSecret: 'client-secret',
      redirectUri: 'https://app.example.com/auth/microsoft/callback',
    })
    let requestedUrls: string[] = []
    let restoreFetch = mockFetch(async (input) => {
      let url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requestedUrls.push(url)

      let tenant = url.includes('/organizations/') ? 'organizations' : 'common'
      return Response.json({
        issuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
        authorization_endpoint: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
        token_endpoint: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
        userinfo_endpoint: 'https://graph.microsoft.com/oidc/userinfo',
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
      router.get('/login/org', (context) => startExternalAuth(orgProvider, context))
      router.get('/login/default', (context) => startExternalAuth(defaultProvider, context))

      let orgResponse = await router.fetch('https://app.example.com/login/org')
      let defaultResponse = await router.fetch('https://app.example.com/login/default')
      let orgLocation = new URL(orgResponse.headers.get('Location')!)
      let defaultLocation = new URL(defaultResponse.headers.get('Location')!)

      assert.equal(orgProvider.name, 'microsoft')
      assert.equal(orgResponse.status, 302)
      assert.equal(orgLocation.origin, 'https://login.microsoftonline.com')
      assert.equal(orgLocation.pathname, '/organizations/oauth2/v2.0/authorize')
      assert.equal(defaultResponse.status, 302)
      assert.equal(defaultLocation.pathname, '/common/oauth2/v2.0/authorize')
      assert.deepEqual(requestedUrls, [
        'https://login.microsoftonline.com/organizations/v2.0/.well-known/openid-configuration',
        'https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration',
      ])
    } finally {
      restoreFetch()
    }
  })
})
