import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie } from '@remix-run/cookie'
import { createRouter } from '@remix-run/fetch-router'
import { formData } from '@remix-run/form-data-middleware'
import { methodOverride } from '@remix-run/method-override-middleware'
import { createCookieSessionStorage } from '@remix-run/session/cookie-storage'
import { session } from '@remix-run/session-middleware'

import { csrf, getCsrfToken, type CsrfFailureReason, type CsrfOptions } from './csrf.ts'

function createRequest(
  fromResponse?: Response,
  init?: RequestInit,
  url = 'https://remix.run/',
): Request {
  let headers = new Headers(init?.headers)

  if (fromResponse) {
    let cookies = fromResponse.headers
      .getSetCookie()
      .map((setCookieValue) => setCookieValue.split(';', 1)[0])
      .join('; ')

    if (cookies !== '') {
      headers.set('Cookie', cookies)
    }
  }

  return new Request(url, {
    ...init,
    headers,
  })
}

function createCsrfRouter(
  options?: CsrfOptions,
  { parseFormData = false, overrideMethod = false } = {},
) {
  let cookie = createCookie('__session', { secrets: ['secret1'] })
  let storage = createCookieSessionStorage()
  let postCalled = false

  let router = createRouter({
    middleware: [
      session(cookie, storage),
      ...(parseFormData ? [formData()] : []),
      ...(overrideMethod ? [methodOverride()] : []),
      csrf(options),
    ],
  })

  router.get('/', (context) => new Response(getCsrfToken(context, options?.tokenKey)))
  router.head('/', () => new Response(null))
  router.options('/', () => new Response(null))
  router.post('/', () => {
    postCalled = true
    return new Response('ok')
  })

  return {
    router,
    wasPostCalled: () => postCalled,
  }
}

describe('csrf middleware', () => {
  it('creates a 64-char hex token on safe requests and persists it in the session', async () => {
    let { router } = createCsrfRouter()

    let firstResponse = await router.fetch('https://remix.run/')
    let firstToken = await firstResponse.text()

    assert.equal(firstResponse.status, 200)
    assert.match(firstToken, /^[0-9a-f]{64}$/)

    let secondResponse = await router.fetch(createRequest(firstResponse))
    assert.equal(secondResponse.status, 200)
    assert.equal(await secondResponse.text(), firstToken)

    let headResponse = await router.fetch('https://remix.run/', { method: 'HEAD' })
    let optionsResponse = await router.fetch('https://remix.run/', { method: 'OPTIONS' })
    assert.equal(headResponse.status, 200)
    assert.equal(optionsResponse.status, 200)
  })

  it('accepts valid tokens from default headers and parsed form fields', async () => {
    let { router } = createCsrfRouter(undefined, { parseFormData: true })

    let tokenResponse = await router.fetch('https://remix.run/')
    let token = await tokenResponse.text()

    let primaryHeader = await router.fetch(
      createRequest(tokenResponse, {
        method: 'POST',
        headers: { 'X-Csrf-Token': token },
      }),
    )
    assert.equal(primaryHeader.status, 200)
    assert.equal(await primaryHeader.text(), 'ok')

    let fallbackHeader = await router.fetch(
      createRequest(tokenResponse, {
        method: 'POST',
        headers: { 'X-Csrf-Token': '   ', 'X-Xsrf-Token': token },
      }),
    )
    assert.equal(fallbackHeader.status, 200)
    assert.equal(await fallbackHeader.text(), 'ok')

    let formField = await router.fetch(
      createRequest(tokenResponse, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `_csrf=${encodeURIComponent(token)}`,
      }),
    )
    assert.equal(formField.status, 200)
    assert.equal(await formField.text(), 'ok')
  })

  it('rejects missing, blank, invalid, cross-session, and query-string-only tokens', async () => {
    let { router, wasPostCalled } = createCsrfRouter(
      { fieldName: 'token', headerNames: ['X-Custom-Csrf'] },
      { parseFormData: true },
    )

    let sessionA = await router.fetch('https://remix.run/')
    let tokenA = await sessionA.text()
    let sessionB = await router.fetch('https://remix.run/')
    let tokenB = await sessionB.text()
    assert.notEqual(tokenA, tokenB)

    let missing = await router.fetch(createRequest(sessionA, { method: 'POST' }))
    assert.equal(missing.status, 403)
    assert.equal(await missing.text(), 'Forbidden: missing CSRF token')

    let queryOnly = await router.fetch(
      createRequest(sessionA, { method: 'POST' }, `https://remix.run/?token=${tokenA}`),
    )
    assert.equal(queryOnly.status, 403)
    assert.equal(await queryOnly.text(), 'Forbidden: missing CSRF token')

    let blankHeaderAndForm = await router.fetch(
      createRequest(
        sessionA,
        {
          method: 'POST',
          headers: {
            Origin: 'https://remix.run',
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-Custom-Csrf': ' ',
          },
          body: 'token=+',
        },
        `https://remix.run/?token=${encodeURIComponent(tokenA)}`,
      ),
    )
    assert.equal(blankHeaderAndForm.status, 403)
    assert.equal(await blankHeaderAndForm.text(), 'Forbidden: missing CSRF token')

    let invalid = await router.fetch(
      createRequest(sessionA, {
        method: 'POST',
        headers: { 'X-Custom-Csrf': 'invalid-token' },
      }),
    )
    assert.equal(invalid.status, 403)
    assert.equal(await invalid.text(), 'Forbidden: invalid CSRF token')

    let wrongSession = await router.fetch(
      createRequest(sessionA, {
        method: 'POST',
        headers: { 'X-Custom-Csrf': tokenB },
      }),
    )
    assert.equal(wrongSession.status, 403)
    assert.equal(await wrongSession.text(), 'Forbidden: invalid CSRF token')
    assert.equal(wasPostCalled(), false)
  })

  it('checks the original request method when methodOverride is used', async () => {
    let { router } = createCsrfRouter(undefined, { parseFormData: true, overrideMethod: true })
    router.delete('/', () => new Response('Deleted'))

    let overriddenToSafe = await router.fetch('https://remix.run/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '_method=GET',
    })
    assert.equal(overriddenToSafe.status, 403)
    assert.equal(await overriddenToSafe.text(), 'Forbidden: missing CSRF token')

    let tokenResponse = await router.fetch('https://remix.run/')
    let token = await tokenResponse.text()
    let overriddenToDelete = await router.fetch(
      createRequest(tokenResponse, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `_method=DELETE&_csrf=${encodeURIComponent(token)}`,
      }),
    )
    assert.equal(overriddenToDelete.status, 200)
    assert.equal(await overriddenToDelete.text(), 'Deleted')
  })

  it('validates Origin and Referer headers by default and respects allowMissingOrigin', async () => {
    let { router, wasPostCalled } = createCsrfRouter()
    let tokenResponse = await router.fetch('https://remix.run/')
    let token = await tokenResponse.text()

    let badOrigin = await router.fetch(
      createRequest(tokenResponse, {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'X-Csrf-Token': token },
      }),
    )
    assert.equal(badOrigin.status, 403)
    assert.equal(await badOrigin.text(), 'Forbidden: invalid CSRF origin')

    let nullOrigin = await router.fetch(
      createRequest(tokenResponse, {
        method: 'POST',
        headers: { Origin: 'null', 'X-Csrf-Token': token },
      }),
    )
    assert.equal(nullOrigin.status, 403)
    assert.equal(await nullOrigin.text(), 'Forbidden: invalid CSRF origin')

    let badReferer = await router.fetch(
      createRequest(tokenResponse, {
        method: 'POST',
        headers: { Referer: 'https://evil.example/form', 'X-Csrf-Token': token },
      }),
    )
    assert.equal(badReferer.status, 403)
    assert.equal(await badReferer.text(), 'Forbidden: invalid CSRF origin')
    assert.equal(wasPostCalled(), false)

    let sameOriginReferer = await router.fetch(
      createRequest(tokenResponse, {
        method: 'POST',
        headers: { Referer: 'https://remix.run/settings', 'X-Csrf-Token': token },
      }),
    )
    assert.equal(sameOriginReferer.status, 200)
    assert.equal(await sameOriginReferer.text(), 'ok')

    let strict = createCsrfRouter({ allowMissingOrigin: false })
    let strictTokenResponse = await strict.router.fetch('https://remix.run/')
    let strictToken = await strictTokenResponse.text()
    let missingOrigin = await strict.router.fetch(
      createRequest(strictTokenResponse, {
        method: 'POST',
        headers: { 'X-Csrf-Token': strictToken },
      }),
    )
    assert.equal(missingOrigin.status, 403)
    assert.equal(await missingOrigin.text(), 'Forbidden: invalid CSRF origin')
  })

  it('supports custom origin matchers and rejects non-matching origins', async () => {
    let arrayApp = createCsrfRouter({
      origin: ['https://admin.example.com', /\.trusted\.example$/],
    })
    let tokenRes = await arrayApp.router.fetch('https://remix.run/')
    let token = await tokenRes.text()

    let exactAllowed = await arrayApp.router.fetch(
      createRequest(tokenRes, {
        method: 'POST',
        headers: { Origin: 'https://admin.example.com', 'X-Csrf-Token': token },
      }),
    )
    assert.equal(exactAllowed.status, 200)

    let regexAllowed = await arrayApp.router.fetch(
      createRequest(tokenRes, {
        method: 'POST',
        headers: { Origin: 'https://app.trusted.example', 'X-Csrf-Token': token },
      }),
    )
    assert.equal(regexAllowed.status, 200)

    let arrayRejected = await arrayApp.router.fetch(
      createRequest(tokenRes, {
        method: 'POST',
        headers: { Origin: 'https://other.example', 'X-Csrf-Token': token },
      }),
    )
    assert.equal(arrayRejected.status, 403)
    assert.equal(await arrayRejected.text(), 'Forbidden: invalid CSRF origin')

    let fnApp = createCsrfRouter({
      origin: async (origin) => origin === 'https://dynamic.example',
    })
    let fnTokenRes = await fnApp.router.fetch('https://remix.run/')
    let fnToken = await fnTokenRes.text()

    let fnAllowed = await fnApp.router.fetch(
      createRequest(fnTokenRes, {
        method: 'POST',
        headers: { Origin: 'https://dynamic.example', 'X-Csrf-Token': fnToken },
      }),
    )
    let fnRejected = await fnApp.router.fetch(
      createRequest(fnTokenRes, {
        method: 'POST',
        headers: { Origin: 'https://remix.run', 'X-Csrf-Token': fnToken },
      }),
    )
    assert.equal(fnAllowed.status, 200)
    assert.equal(fnRejected.status, 403)
  })

  it('supports custom token resolver, tokenKey, safeMethods, and onError', async () => {
    let reasons: CsrfFailureReason[] = []
    let { router } = createCsrfRouter({
      tokenKey: 'custom_csrf',
      safeMethods: ['GET'],
      async value(context) {
        return context.url.searchParams.get('_csrf')
      },
      onError(reason) {
        reasons.push(reason)
        return new Response(`custom:${reason}`, { status: 400 })
      },
    })

    let tokenResponse = await router.fetch('https://remix.run/')
    let token = await tokenResponse.text()

    // Default header is ignored when custom value resolver is set; whitespace is trimmed.
    let valid = await router.fetch(
      createRequest(
        tokenResponse,
        { method: 'POST', headers: { 'X-Csrf-Token': 'ignored-token' } },
        `https://remix.run/?_csrf=${encodeURIComponent(` ${token} `)}`,
      ),
    )
    assert.equal(valid.status, 200)
    assert.equal(await valid.text(), 'ok')

    // OPTIONS is no longer safe when safeMethods is ['GET'].
    let unsafeOptions = await router.fetch(createRequest(tokenResponse, { method: 'OPTIONS' }))
    assert.equal(unsafeOptions.status, 400)
    assert.equal(await unsafeOptions.text(), 'custom:missing-token')

    let invalidToken = await router.fetch(
      createRequest(tokenResponse, { method: 'POST' }, 'https://remix.run/?_csrf=wrong'),
    )
    assert.equal(invalidToken.status, 400)
    assert.equal(await invalidToken.text(), 'custom:invalid-token')

    let invalidOrigin = await router.fetch(
      createRequest(
        tokenResponse,
        { method: 'POST', headers: { Origin: 'https://evil.example' } },
        `https://remix.run/?_csrf=${encodeURIComponent(token)}`,
      ),
    )
    assert.equal(invalidOrigin.status, 400)
    assert.equal(await invalidOrigin.text(), 'custom:invalid-origin')
    assert.deepEqual(reasons, ['missing-token', 'invalid-token', 'invalid-origin'])
  })

  it('throws when session middleware is not registered', async () => {
    let middlewareRouter = createRouter({
      middleware: [csrf()],
    })
    middlewareRouter.post('/', () => new Response('ok'))

    await assert.rejects(
      () => middlewareRouter.fetch('https://remix.run/', { method: 'POST' }),
      new Error('csrf middleware requires session() middleware to run before it'),
    )

    let helperRouter = createRouter()
    helperRouter.get('/', (context) => new Response(getCsrfToken(context)))

    await assert.rejects(
      () => helperRouter.fetch('https://remix.run/'),
      new Error('Session is not started. Use session() middleware before csrf().'),
    )
  })

  it('matches stateful RegExp origin patterns consistently across repeated requests', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let globalPattern = /\.trusted\.example$/g
    let singlePatternRouter = createRouter({
      middleware: [session(cookie, storage), csrf({ origin: globalPattern })],
    })
    singlePatternRouter.get('/', (context) => new Response(getCsrfToken(context)))
    singlePatternRouter.post('/', () => new Response('ok'))

    let singleTokenResponse = await singlePatternRouter.fetch('https://remix.run/')
    let singleToken = await singleTokenResponse.text()

    for (let attempt = 0; attempt < 3; attempt++) {
      let postRequest = createRequest(singleTokenResponse, {
        method: 'POST',
        headers: {
          Origin: 'https://app.trusted.example',
          'X-Csrf-Token': singleToken,
        },
      })

      let response = await singlePatternRouter.fetch(postRequest)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'ok')
    }

    assert.equal(globalPattern.lastIndex, 0)

    let stickyPattern = /https:\/\/app\.trusted\.example/y
    let arrayPatternRouter = createRouter({
      middleware: [session(cookie, storage), csrf({ origin: [stickyPattern] })],
    })
    arrayPatternRouter.get('/', (context) => new Response(getCsrfToken(context)))
    arrayPatternRouter.post('/', () => new Response('ok'))

    let arrayTokenResponse = await arrayPatternRouter.fetch('https://remix.run/')
    let arrayToken = await arrayTokenResponse.text()

    for (let attempt = 0; attempt < 3; attempt++) {
      let postRequest = createRequest(arrayTokenResponse, {
        method: 'POST',
        headers: {
          Origin: 'https://app.trusted.example',
          'X-Csrf-Token': arrayToken,
        },
      })

      let response = await arrayPatternRouter.fetch(postRequest)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'ok')
    }

    assert.equal(stickyPattern.lastIndex, 0)
  })
})
