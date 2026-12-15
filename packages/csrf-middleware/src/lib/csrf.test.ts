import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie } from '@remix-run/cookie'
import { createRouter } from '@remix-run/fetch-router'
import { formData } from '@remix-run/form-data-middleware'
import { methodOverride } from '@remix-run/method-override-middleware'
import { createCookieSessionStorage } from '@remix-run/session/cookie-storage'
import { session } from '@remix-run/session-middleware'

import { csrf, getCsrfToken } from './csrf.ts'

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

describe('csrf middleware', () => {
  it('creates and stores a token on safe requests', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [session(cookie, storage), csrf()],
    })

    router.get('/', (context) => {
      let token = getCsrfToken(context)
      return new Response(token)
    })

    let response = await router.fetch('https://remix.run/')
    let token = await response.text()

    assert.equal(response.status, 200)
    assert.equal(token.length, 64)
  })

  it('accepts a valid token from request headers', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [session(cookie, storage), csrf()],
    })

    router.get('/', (context) => new Response(getCsrfToken(context)))
    router.post('/', () => new Response('ok'))

    let tokenResponse = await router.fetch('https://remix.run/')
    let token = await tokenResponse.text()

    let postRequest = createRequest(tokenResponse, {
      method: 'POST',
      headers: {
        'X-Csrf-Token': token,
      },
    })

    let response = await router.fetch(postRequest)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'ok')
  })

  it('rejects unsafe requests with a missing token', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [session(cookie, storage), csrf()],
    })

    router.get('/', (context) => new Response(getCsrfToken(context)))
    router.post('/', () => new Response('ok'))

    let tokenResponse = await router.fetch('https://remix.run/')
    let postRequest = createRequest(tokenResponse, {
      method: 'POST',
    })

    let response = await router.fetch(postRequest)

    assert.equal(response.status, 403)
    assert.equal(await response.text(), 'Forbidden: missing CSRF token')
  })

  it('rejects tokens supplied only in the query string by default', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [session(cookie, storage), csrf()],
    })

    router.get('/', (context) => new Response(getCsrfToken(context)))
    router.post('/', () => new Response('ok'))

    let tokenResponse = await router.fetch('https://remix.run/')
    let token = await tokenResponse.text()
    let postRequest = createRequest(
      tokenResponse,
      { method: 'POST' },
      `https://remix.run/?_csrf=${encodeURIComponent(token)}`,
    )

    let response = await router.fetch(postRequest)

    assert.equal(response.status, 403)
    assert.equal(await response.text(), 'Forbidden: missing CSRF token')
  })

  it('does not fall back to the query string when configured headers and form fields are empty', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [
        session(cookie, storage),
        formData(),
        csrf({ fieldName: 'token', headerNames: ['X-Custom-Csrf'] }),
      ],
    })

    router.get('/', (context) => new Response(getCsrfToken(context)))
    router.post('/', () => new Response('ok'))

    let tokenResponse = await router.fetch('https://remix.run/')
    let token = await tokenResponse.text()
    let postRequest = createRequest(
      tokenResponse,
      {
        method: 'POST',
        headers: {
          Origin: 'https://remix.run',
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Custom-Csrf': ' ',
        },
        body: 'token=+',
      },
      `https://remix.run/?token=${encodeURIComponent(token)}`,
    )

    let response = await router.fetch(postRequest)

    assert.equal(response.status, 403)
    assert.equal(await response.text(), 'Forbidden: missing CSRF token')
  })

  it('checks the original request method after a safe method override', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [session(cookie, storage), formData(), methodOverride(), csrf()],
    })

    router.get('/', () => new Response('ok'))

    let response = await router.fetch('https://remix.run/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: '_method=GET',
    })

    assert.equal(response.status, 403)
    assert.equal(await response.text(), 'Forbidden: missing CSRF token')
  })

  it('supports unsafe method overrides with a valid token', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [session(cookie, storage), formData(), methodOverride(), csrf()],
    })

    router.get('/token', (context) => new Response(getCsrfToken(context)))
    router.delete('/', () => new Response('Deleted'))

    let tokenResponse = await router.fetch('https://remix.run/token')
    let token = await tokenResponse.text()

    let postRequest = createRequest(tokenResponse, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: `_method=DELETE&_csrf=${encodeURIComponent(token)}`,
    })

    let response = await router.fetch(postRequest)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Deleted')
  })

  it('rejects unsafe requests with an invalid token', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [session(cookie, storage), csrf()],
    })

    router.get('/', (context) => new Response(getCsrfToken(context)))
    router.post('/', () => new Response('ok'))

    let tokenResponse = await router.fetch('https://remix.run/')

    let postRequest = createRequest(tokenResponse, {
      method: 'POST',
      headers: {
        'X-Csrf-Token': 'invalid-token',
      },
    })

    let response = await router.fetch(postRequest)

    assert.equal(response.status, 403)
    assert.equal(await response.text(), 'Forbidden: invalid CSRF token')
  })

  it('validates form field tokens when formData middleware is enabled', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [session(cookie, storage), formData(), csrf()],
    })

    router.get('/', (context) => new Response(getCsrfToken(context)))
    router.post('/', () => new Response('ok'))

    let tokenResponse = await router.fetch('https://remix.run/')
    let token = await tokenResponse.text()

    let postRequest = createRequest(tokenResponse, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: `_csrf=${encodeURIComponent(token)}`,
    })

    let response = await router.fetch(postRequest)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'ok')
  })

  it('rejects unsafe requests with invalid origin by default', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [session(cookie, storage), csrf()],
    })

    router.get('/', (context) => new Response(getCsrfToken(context)))
    router.post('/', () => new Response('ok'))

    let tokenResponse = await router.fetch('https://remix.run/')
    let token = await tokenResponse.text()

    let postRequest = createRequest(tokenResponse, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        'X-Csrf-Token': token,
      },
    })

    let response = await router.fetch(postRequest)

    assert.equal(response.status, 403)
    assert.equal(await response.text(), 'Forbidden: invalid CSRF origin')
  })

  it('supports custom origin matching', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [session(cookie, storage), csrf({ origin: ['https://admin.example.com'] })],
    })

    router.get('/', (context) => new Response(getCsrfToken(context)))
    router.post('/', () => new Response('ok'))

    let tokenResponse = await router.fetch('https://remix.run/')
    let token = await tokenResponse.text()

    let postRequest = createRequest(tokenResponse, {
      method: 'POST',
      headers: {
        Origin: 'https://admin.example.com',
        'X-Csrf-Token': token,
      },
    })

    let response = await router.fetch(postRequest)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'ok')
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

  it('supports custom token value extractors', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [
        session(cookie, storage),
        csrf({
          value(context) {
            return context.headers.get('X-Custom-Csrf')
          },
        }),
      ],
    })

    router.get('/', (context) => new Response(getCsrfToken(context)))
    router.post('/', () => new Response('ok'))

    let tokenResponse = await router.fetch('https://remix.run/')
    let token = await tokenResponse.text()

    let postRequest = createRequest(tokenResponse, {
      method: 'POST',
      headers: {
        'X-Custom-Csrf': token,
      },
    })

    let response = await router.fetch(postRequest)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'ok')
  })

  it('supports query string tokens through a custom token resolver', async () => {
    let cookie = createCookie('__session', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [
        session(cookie, storage),
        csrf({
          async value(context) {
            return context.url.searchParams.get('_csrf')
          },
        }),
      ],
    })

    router.get('/', (context) => new Response(getCsrfToken(context)))
    router.post('/', () => new Response('ok'))

    let tokenResponse = await router.fetch('https://remix.run/')
    let token = await tokenResponse.text()
    let postRequest = createRequest(
      tokenResponse,
      {
        method: 'POST',
        headers: { 'X-Csrf-Token': 'ignored-token' },
      },
      `https://remix.run/?_csrf=${encodeURIComponent(` ${token} `)}`,
    )

    let response = await router.fetch(postRequest)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'ok')
  })

  it('throws when session middleware is not registered', async () => {
    let router = createRouter({
      middleware: [csrf()],
    })

    router.post('/', () => new Response('ok'))

    await assert.rejects(async () => {
      await router.fetch('https://remix.run/', {
        method: 'POST',
      })
    }, new Error('csrf middleware requires session() middleware to run before it'))
  })
})
