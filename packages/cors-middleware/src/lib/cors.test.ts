import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createRouter } from '@remix-run/fetch-router'

import { cors, type CorsOptions } from './cors.ts'

function createCorsRouter(
  options?: CorsOptions,
  handler: () => Response = () => new Response('ok'),
) {
  let router = createRouter({
    middleware: [cors(options)],
  })

  router.get('/', handler)

  return router
}

describe('cors middleware', () => {
  it('adds wildcard CORS headers by default and skips requests without Origin', async () => {
    let router = createCorsRouter()
    router.options('/', () => new Response('options-ok'))

    let withOrigin = await router.fetch('https://remix.run/', {
      headers: { Origin: 'https://example.com' },
    })
    assert.equal(withOrigin.status, 200)
    assert.equal(await withOrigin.text(), 'ok')
    assert.equal(withOrigin.headers.get('Access-Control-Allow-Origin'), '*')
    assert.equal(withOrigin.headers.get('Access-Control-Allow-Credentials'), null)
    assert.equal(withOrigin.headers.get('Vary'), null)

    let withoutOrigin = await router.fetch('https://remix.run/')
    assert.equal(withoutOrigin.status, 200)
    assert.equal(withoutOrigin.headers.get('Access-Control-Allow-Origin'), null)
    assert.equal(withoutOrigin.headers.get('Vary'), null)

    // Plain OPTIONS without Access-Control-Request-Method is not a preflight request.
    let plainOptions = await router.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: { Origin: 'https://example.com' },
    })
    assert.equal(plainOptions.status, 200)
    assert.equal(await plainOptions.text(), 'options-ok')
    assert.equal(plainOptions.headers.get('Access-Control-Allow-Origin'), '*')
    assert.equal(plainOptions.headers.get('Access-Control-Allow-Methods'), null)
    assert.equal(plainOptions.headers.get('Vary'), null)
  })

  it('keeps the implicit wildcard default when credentials are enabled', async () => {
    let router = createCorsRouter({ credentials: true })

    let actual = await router.fetch('https://remix.run/', {
      headers: { Origin: 'https://example.com' },
    })
    assert.equal(actual.headers.get('Access-Control-Allow-Origin'), '*')
    assert.equal(actual.headers.get('Access-Control-Allow-Credentials'), 'true')
    assert.equal(actual.headers.get('Vary'), null)

    let preflight = await router.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'PATCH',
      },
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*')
    assert.equal(preflight.headers.get('Access-Control-Allow-Credentials'), 'true')
    assert.equal(preflight.headers.get('Vary'), 'Access-Control-Request-Method')
  })

  it('reflects an explicit wildcard origin when credentials are enabled', async () => {
    let router = createCorsRouter({ origin: '*', credentials: true })

    let actual = await router.fetch('https://remix.run/', {
      headers: { Origin: 'https://example.com' },
    })
    assert.equal(actual.headers.get('Access-Control-Allow-Origin'), 'https://example.com')
    assert.equal(actual.headers.get('Access-Control-Allow-Credentials'), 'true')
    assert.equal(actual.headers.get('Vary'), 'Origin')

    let preflight = await router.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'PATCH',
      },
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://example.com')
    assert.equal(preflight.headers.get('Access-Control-Allow-Credentials'), 'true')
    assert.equal(preflight.headers.get('Vary'), 'Origin, Access-Control-Request-Method')
  })

  it('short-circuits preflight requests without invoking downstream handlers', async () => {
    let handlerCalled = false
    let router = createCorsRouter({ preflightStatusCode: 200 })
    router.options('/', () => {
      handlerCalled = true
      return new Response('should-not-run')
    })

    let response = await router.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'PATCH',
        'Access-Control-Request-Headers': 'x-api-key,content-type',
      },
    })

    assert.equal(handlerCalled, false)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), '')
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*')
    assert.equal(
      response.headers.get('Access-Control-Allow-Methods'),
      'GET, HEAD, PUT, PATCH, POST, DELETE',
    )
    assert.equal(response.headers.get('Access-Control-Allow-Headers'), 'x-api-key,content-type')
    assert.equal(
      response.headers.get('Vary'),
      'Access-Control-Request-Method, Access-Control-Request-Headers',
    )

    let withoutOrigin = await router.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: { 'Access-Control-Request-Method': 'PATCH' },
    })
    assert.equal(handlerCalled, false)
    assert.equal(withoutOrigin.status, 200)
    assert.equal(withoutOrigin.headers.get('Access-Control-Allow-Origin'), null)
    assert.equal(withoutOrigin.headers.get('Vary'), null)
  })

  it('continues preflight requests when preflightContinue is true', async () => {
    let router = createCorsRouter({ preflightContinue: true })
    router.options('/', () => new Response('continued', { headers: { Vary: 'Accept-Encoding' } }))

    let response = await router.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'POST',
      },
    })

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'continued')
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*')
    assert.equal(
      response.headers.get('Access-Control-Allow-Methods'),
      'GET, HEAD, PUT, PATCH, POST, DELETE',
    )
    assert.equal(response.headers.get('Vary'), 'Accept-Encoding, Access-Control-Request-Method')
  })

  it('blocks disallowed origins on preflight and omits CORS headers on actual requests', async () => {
    let optionsCalled = false
    let router = createCorsRouter({ origin: 'https://allowed.example' })
    router.options('/', () => {
      optionsCalled = true
      return new Response('should-not-run')
    })

    let preflight = await router.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://blocked.example',
        'Access-Control-Request-Method': 'POST',
      },
    })
    assert.equal(optionsCalled, false)
    assert.equal(preflight.status, 403)
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), null)
    assert.equal(preflight.headers.get('Vary'), null)

    let actual = await router.fetch('https://remix.run/', {
      headers: { Origin: 'https://blocked.example' },
    })
    assert.equal(actual.status, 200)
    assert.equal(await actual.text(), 'ok')
    assert.equal(actual.headers.get('Access-Control-Allow-Origin'), null)
    assert.equal(actual.headers.get('Vary'), null)
  })

  it('supports boolean, array, and dynamic origin policies', async () => {
    let disabled = createCorsRouter({ origin: false })
    let disabledActual = await disabled.fetch('https://remix.run/', {
      headers: { Origin: 'https://example.com' },
    })
    let disabledPreflight = await disabled.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'POST',
      },
    })
    assert.equal(disabledActual.headers.get('Access-Control-Allow-Origin'), null)
    assert.equal(disabledPreflight.status, 403)

    let reflected = createCorsRouter({ origin: true })
    let reflectedActual = await reflected.fetch('https://remix.run/', {
      headers: { Origin: 'https://any.example' },
    })
    assert.equal(reflectedActual.headers.get('Access-Control-Allow-Origin'), 'https://any.example')
    assert.equal(reflectedActual.headers.get('Vary'), 'Origin')

    let listRouter = createCorsRouter({
      origin: ['https://exact.example', /\.sub\.example$/],
    })
    let exactMatch = await listRouter.fetch('https://remix.run/', {
      headers: { Origin: 'https://exact.example' },
    })
    let regexMatch = await listRouter.fetch('https://remix.run/', {
      headers: { Origin: 'https://app.sub.example' },
    })
    let listBlocked = await listRouter.fetch('https://remix.run/', {
      headers: { Origin: 'https://evil.example' },
    })
    assert.equal(exactMatch.headers.get('Access-Control-Allow-Origin'), 'https://exact.example')
    assert.equal(exactMatch.headers.get('Vary'), 'Origin')
    assert.equal(regexMatch.headers.get('Access-Control-Allow-Origin'), 'https://app.sub.example')
    assert.equal(listBlocked.headers.get('Access-Control-Allow-Origin'), null)

    let dynamicRouter = createCorsRouter({
      origin: async (origin) => origin.endsWith('.trusted.example'),
    })
    let allowed = await dynamicRouter.fetch('https://remix.run/', {
      headers: { Origin: 'https://api.trusted.example' },
    })
    let blocked = await dynamicRouter.fetch('https://remix.run/', {
      headers: { Origin: 'https://evil.example' },
    })
    assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), 'https://api.trusted.example')
    assert.equal(allowed.headers.get('Vary'), 'Origin')
    assert.equal(blocked.status, 200)
    assert.equal(blocked.headers.get('Access-Control-Allow-Origin'), null)
    assert.equal(blocked.headers.get('Vary'), null)
  })

  it('matches stateful regex origins consistently across repeated requests', async () => {
    let router = createCorsRouter({ origin: /\.trusted\.example$/g })

    let first = await router.fetch('https://remix.run/', {
      headers: { Origin: 'https://api.trusted.example' },
    })
    let second = await router.fetch('https://remix.run/', {
      headers: { Origin: 'https://api.trusted.example' },
    })

    assert.equal(first.headers.get('Access-Control-Allow-Origin'), 'https://api.trusted.example')
    assert.equal(first.headers.get('Vary'), 'Origin')
    assert.equal(second.headers.get('Access-Control-Allow-Origin'), 'https://api.trusted.example')
    assert.equal(second.headers.get('Vary'), 'Origin')
  })

  it('normalizes explicit methods, allowed headers, and max-age for preflight requests', async () => {
    let router = createCorsRouter({
      methods: [' get ', 'post', 'GET', ''],
      allowedHeaders: ['Authorization', 'content-type', 'Content-Type', ' '],
      maxAge: 600.9,
    })

    let response = await router.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'x-custom-header',
      },
    })

    assert.equal(response.status, 204)
    assert.equal(response.headers.get('Access-Control-Allow-Methods'), 'GET, POST')
    assert.equal(
      response.headers.get('Access-Control-Allow-Headers'),
      'Authorization, content-type',
    )
    assert.equal(response.headers.get('Access-Control-Max-Age'), '600')
    assert.equal(response.headers.get('Vary'), 'Access-Control-Request-Method')

    let clampedRouter = createCorsRouter({ maxAge: -10 })
    let clamped = await clampedRouter.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'POST',
      },
    })
    assert.equal(clamped.headers.get('Access-Control-Max-Age'), '0')
  })

  it('resolves dynamic allowed headers and varies on Access-Control-Request-Headers', async () => {
    let explicitRouter = createCorsRouter({
      allowedHeaders: () => ['Authorization'],
    })
    let explicit = await explicitRouter.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'x-api-key',
      },
    })
    assert.equal(explicit.status, 204)
    assert.equal(explicit.headers.get('Access-Control-Allow-Headers'), 'Authorization')
    assert.equal(
      explicit.headers.get('Vary'),
      'Access-Control-Request-Method, Access-Control-Request-Headers',
    )

    let fallbackRouter = createCorsRouter({
      allowedHeaders: () => undefined,
    })
    let fallback = await fallbackRouter.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'x-api-key,content-type',
      },
    })
    assert.equal(fallback.status, 204)
    assert.equal(fallback.headers.get('Access-Control-Allow-Headers'), 'x-api-key,content-type')
    assert.equal(
      fallback.headers.get('Vary'),
      'Access-Control-Request-Method, Access-Control-Request-Headers',
    )
  })

  it('handles private network preflight requests, Vary headers, and origin gating', async () => {
    let defaultRouter = createCorsRouter()
    let defaultResponse = await defaultRouter.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Private-Network': 'true',
      },
    })
    assert.equal(defaultResponse.status, 204)
    assert.equal(defaultResponse.headers.get('Access-Control-Allow-Private-Network'), null)
    assert.equal(defaultResponse.headers.get('Vary'), 'Access-Control-Request-Method')

    let pnaRouter = createCorsRouter({
      origin: 'https://allowed.example',
      allowPrivateNetwork: true,
    })

    let allowed = await pnaRouter.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://allowed.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Private-Network': 'TRUE',
      },
    })
    assert.equal(allowed.status, 204)
    assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), 'https://allowed.example')
    assert.equal(allowed.headers.get('Access-Control-Allow-Private-Network'), 'true')
    assert.equal(
      allowed.headers.get('Vary'),
      'Origin, Access-Control-Request-Method, Access-Control-Request-Private-Network',
    )

    let absent = await pnaRouter.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://allowed.example',
        'Access-Control-Request-Method': 'POST',
      },
    })
    assert.equal(absent.headers.get('Access-Control-Allow-Private-Network'), null)
    assert.equal(
      absent.headers.get('Vary'),
      'Origin, Access-Control-Request-Method, Access-Control-Request-Private-Network',
    )

    let falseHeader = await pnaRouter.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://allowed.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Private-Network': 'false',
      },
    })
    assert.equal(falseHeader.headers.get('Access-Control-Allow-Private-Network'), null)
    assert.equal(
      falseHeader.headers.get('Vary'),
      'Origin, Access-Control-Request-Method, Access-Control-Request-Private-Network',
    )

    let blocked = await pnaRouter.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://blocked.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Private-Network': 'true',
      },
    })
    assert.equal(blocked.status, 403)
    assert.equal(blocked.headers.get('Access-Control-Allow-Origin'), null)
    assert.equal(blocked.headers.get('Access-Control-Allow-Private-Network'), null)
  })

  it('sets Access-Control-Expose-Headers only on non-preflight requests', async () => {
    let router = createCorsRouter({
      exposedHeaders: ['X-Request-Id', 'x-request-id', 'X-Trace-Id'],
    })

    let actual = await router.fetch('https://remix.run/', {
      headers: { Origin: 'https://example.com' },
    })
    assert.equal(actual.status, 200)
    assert.equal(actual.headers.get('Access-Control-Expose-Headers'), 'X-Request-Id, X-Trace-Id')

    let preflight = await router.fetch('https://remix.run/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'GET',
      },
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('Access-Control-Expose-Headers'), null)
  })

  it('merges CORS Vary values with an existing response Vary header preserving spelling', async () => {
    let router = createCorsRouter(
      { origin: '*', credentials: true },
      () => new Response('ok', { headers: { Vary: 'Cookie' } }),
    )

    let response = await router.fetch('https://remix.run/', {
      headers: { Origin: 'https://example.com' },
    })

    assert.equal(response.headers.get('Vary'), 'Cookie, Origin')
  })
})
