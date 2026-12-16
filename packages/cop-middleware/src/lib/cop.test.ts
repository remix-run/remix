import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createRouter } from '@remix-run/fetch-router'
import { formData } from '@remix-run/form-data-middleware'
import { methodOverride } from '@remix-run/method-override-middleware'

import { cop } from './cop.ts'
import type { CopFailureReason, CopOptions } from './cop.ts'

const SEC_FETCH_ERROR = 'Forbidden: cross-origin request detected from Sec-Fetch-Site header'
const OLD_BROWSER_ERROR =
  'Forbidden: cross-origin request detected, and/or browser is out of date: Sec-Fetch-Site is missing, and Origin does not match Host'

function createRequest(pathname: string, init?: RequestInit): Request {
  return new Request(`https://example.com${pathname}`, init)
}

function createTestRouter(options?: CopOptions): ReturnType<typeof createRouter> {
  let router = createRouter({ middleware: [cop(options)] })

  router.get('/', () => new Response('ok'))
  router.head('/', () => new Response(null, { status: 200 }))
  router.options('/', () => new Response('ok'))
  router.post('/', () => new Response('ok'))
  router.put('/put-only/', () => new Response('ok'))
  router.post('/put-only/', () => new Response('ok'))
  router.post('/post-only/', () => new Response('ok'))
  router.post('/bypass/', () => new Response('ok'))
  router.post('/bypass/*path', () => new Response('ok'))
  router.post('/only/:foo', () => new Response('ok'))
  router.post('/only/:foo/:bar', () => new Response('ok'))
  router.post('/files', () => new Response('ok'))
  router.post('/files/*path', () => new Response('ok'))
  router.post('/no-trailing', () => new Response('ok'))
  router.post('/no-trailing/', () => new Response('ok'))
  router.post('/yes-trailing', () => new Response('ok'))
  router.post('/yes-trailing/', () => new Response('ok'))
  router.post('/anything', () => new Response('ok'))

  return router
}

describe('cop middleware', () => {
  it('allows safe methods even for cross-site requests', async () => {
    let router = createTestRouter()

    let getResponse = await router.fetch(
      createRequest('/', {
        method: 'GET',
        headers: { 'Sec-Fetch-Site': 'cross-site' },
      }),
    )
    let headResponse = await router.fetch(
      createRequest('/', {
        method: 'HEAD',
        headers: { 'Sec-Fetch-Site': 'cross-site' },
      }),
    )
    let optionsResponse = await router.fetch(
      createRequest('/', {
        method: 'OPTIONS',
        headers: { 'Sec-Fetch-Site': 'cross-site' },
      }),
    )

    assert.equal(getResponse.status, 200)
    assert.equal(headResponse.status, 200)
    assert.equal(optionsResponse.status, 200)
  })

  it('allows unsafe requests with same-origin, none, or no browser provenance headers', async () => {
    let router = createTestRouter()

    let sameOriginResponse = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': 'same-origin' },
      }),
    )
    let mixedCaseResponse = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': ' Same-Origin ' },
      }),
    )
    let noneResponse = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': 'none' },
      }),
    )
    let noHeadersResponse = await router.fetch(createRequest('/', { method: 'POST' }))

    assert.equal(sameOriginResponse.status, 200)
    assert.equal(mixedCaseResponse.status, 200)
    assert.equal(noneResponse.status, 200)
    assert.equal(noHeadersResponse.status, 200)
  })

  it('rejects unsafe requests with cross-site or same-site Sec-Fetch-Site', async () => {
    let router = createTestRouter()

    let crossSiteResponse = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': 'cross-site' },
      }),
    )
    let sameSiteResponse = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': 'same-site' },
      }),
    )

    assert.equal(crossSiteResponse.status, 403)
    assert.equal(await crossSiteResponse.text(), SEC_FETCH_ERROR)
    assert.equal(sameSiteResponse.status, 403)
    assert.equal(await sameSiteResponse.text(), SEC_FETCH_ERROR)
  })

  it('falls back to Origin when Sec-Fetch-Site is missing or blank', async () => {
    let router = createTestRouter()

    let sameHostResponse = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: { Origin: 'https://example.com' },
      }),
    )
    let blankSecFetchResponse = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': '   ', Origin: 'https://example.com' },
      }),
    )
    let differentHostResponse = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: { Origin: 'https://attacker.example' },
      }),
    )
    let differentPortResponse = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: { Origin: 'https://example.com:8443' },
      }),
    )
    let nullOriginResponse = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: { Origin: 'null' },
      }),
    )
    let credentialsOriginResponse = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: { Origin: 'https://user:pass@example.com' },
      }),
    )

    assert.equal(sameHostResponse.status, 200)
    assert.equal(blankSecFetchResponse.status, 200)
    assert.equal(differentHostResponse.status, 403)
    assert.equal(await differentHostResponse.text(), OLD_BROWSER_ERROR)
    assert.equal(differentPortResponse.status, 403)
    assert.equal(await differentPortResponse.text(), OLD_BROWSER_ERROR)
    assert.equal(nullOriginResponse.status, 403)
    assert.equal(await nullOriginResponse.text(), OLD_BROWSER_ERROR)
    assert.equal(credentialsOriginResponse.status, 403)
    assert.equal(await credentialsOriginResponse.text(), OLD_BROWSER_ERROR)
  })

  it('checks the original request method after method override', async () => {
    let safeOverrideRouter = createRouter({
      middleware: [formData(), methodOverride(), cop()],
    })
    safeOverrideRouter.get('/', () => new Response('ok'))

    let safeOverrideResponse = await safeOverrideRouter.fetch(
      createRequest('/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: '_method=GET',
      }),
    )

    assert.equal(safeOverrideResponse.status, 403)
    assert.equal(await safeOverrideResponse.text(), SEC_FETCH_ERROR)

    let overriddenBypassRouter = createRouter({
      middleware: [formData(), methodOverride(), cop({ insecureBypassPatterns: ['DELETE /'] })],
    })
    overriddenBypassRouter.delete('/', () => new Response('Deleted'))

    let overriddenBypassResponse = await overriddenBypassRouter.fetch(
      createRequest('/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: '_method=DELETE',
      }),
    )

    assert.equal(overriddenBypassResponse.status, 403)
    assert.equal(await overriddenBypassResponse.text(), SEC_FETCH_ERROR)

    let originalBypassRouter = createRouter({
      middleware: [formData(), methodOverride(), cop({ insecureBypassPatterns: ['POST /'] })],
    })
    originalBypassRouter.delete('/', () => new Response('Deleted'))

    let originalBypassResponse = await originalBypassRouter.fetch(
      createRequest('/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: '_method=DELETE',
      }),
    )

    assert.equal(originalBypassResponse.status, 200)
    assert.equal(await originalBypassResponse.text(), 'Deleted')
  })

  it('supports trusted origins', async () => {
    let router = createTestRouter({
      trustedOrigins: ['https://trusted.example'],
    })

    let crossSiteAllowed = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: {
          Origin: 'https://trusted.example',
          'Sec-Fetch-Site': 'cross-site',
        },
      }),
    )
    let oldBrowserNormalized = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: {
          Origin: 'HTTPS://TRUSTED.EXAMPLE',
        },
      }),
    )
    let wrongScheme = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: {
          Origin: 'http://trusted.example',
          'Sec-Fetch-Site': 'cross-site',
        },
      }),
    )
    let wrongPort = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: {
          Origin: 'https://trusted.example:8443',
          'Sec-Fetch-Site': 'cross-site',
        },
      }),
    )
    let missingOrigin = await router.fetch(
      createRequest('/', {
        method: 'POST',
        headers: {
          'Sec-Fetch-Site': 'cross-site',
        },
      }),
    )

    assert.equal(crossSiteAllowed.status, 200)
    assert.equal(oldBrowserNormalized.status, 200)
    assert.equal(wrongScheme.status, 403)
    assert.equal(wrongPort.status, 403)
    assert.equal(missingOrigin.status, 403)
  })

  it('supports insecure bypass patterns for subtrees, wildcards, tail wildcards, and methods', async () => {
    let router = createTestRouter({
      insecureBypassPatterns: ['/bypass/', '/only/{foo}', '/files/{path...}', 'POST /post-only/'],
    })
    let crossOriginHeaders = {
      Origin: 'https://attacker.example',
      'Sec-Fetch-Site': 'cross-site',
    }

    let subtreeExact = await router.fetch(
      createRequest('/bypass/', { method: 'POST', headers: crossOriginHeaders }),
    )
    let subtreeNested = await router.fetch(
      createRequest('/bypass/nested/path', { method: 'POST', headers: crossOriginHeaders }),
    )
    let wildcardMatch = await router.fetch(
      createRequest('/only/123', { method: 'POST', headers: crossOriginHeaders }),
    )
    let wildcardTooDeep = await router.fetch(
      createRequest('/only/123/456', { method: 'POST', headers: crossOriginHeaders }),
    )
    let tailEmpty = await router.fetch(
      createRequest('/files', { method: 'POST', headers: crossOriginHeaders }),
    )
    let tailNested = await router.fetch(
      createRequest('/files/a/b.txt', { method: 'POST', headers: crossOriginHeaders }),
    )
    let methodSpecific = await router.fetch(
      createRequest('/post-only/', { method: 'POST', headers: crossOriginHeaders }),
    )

    assert.equal(subtreeExact.status, 200)
    assert.equal(subtreeNested.status, 200)
    assert.equal(wildcardMatch.status, 200)
    assert.equal(wildcardTooDeep.status, 403)
    assert.equal(tailEmpty.status, 200)
    assert.equal(tailNested.status, 200)
    assert.equal(methodSpecific.status, 200)

    let rootBypassRouter = createTestRouter({ insecureBypassPatterns: ['/'] })
    let rootMatch = await rootBypassRouter.fetch(
      createRequest('/', { method: 'POST', headers: crossOriginHeaders }),
    )
    let rootSubtreeMatch = await rootBypassRouter.fetch(
      createRequest('/anything', { method: 'POST', headers: crossOriginHeaders }),
    )

    assert.equal(rootMatch.status, 200)
    assert.equal(rootSubtreeMatch.status, 200)
  })

  it('does not bypass paths that differ by trailing slash or method', async () => {
    let router = createTestRouter({
      insecureBypassPatterns: ['/no-trailing', '/yes-trailing/', 'PUT /put-only/'],
    })
    let crossOriginHeaders = { Origin: 'https://attacker.example' }

    let noTrailingMatch = await router.fetch(
      createRequest('/no-trailing', { method: 'POST', headers: crossOriginHeaders }),
    )
    let noTrailingMismatch = await router.fetch(
      createRequest('/no-trailing/', { method: 'POST', headers: crossOriginHeaders }),
    )
    let yesTrailingMatch = await router.fetch(
      createRequest('/yes-trailing/', { method: 'POST', headers: crossOriginHeaders }),
    )
    let yesTrailingMismatch = await router.fetch(
      createRequest('/yes-trailing', { method: 'POST', headers: crossOriginHeaders }),
    )
    let putOnlyMatch = await router.fetch(
      createRequest('/put-only/', { method: 'PUT', headers: crossOriginHeaders }),
    )
    let putOnlyMismatch = await router.fetch(
      createRequest('/put-only/', { method: 'POST', headers: crossOriginHeaders }),
    )

    assert.equal(noTrailingMatch.status, 200)
    assert.equal(noTrailingMismatch.status, 403)
    assert.equal(yesTrailingMatch.status, 200)
    assert.equal(yesTrailingMismatch.status, 403)
    assert.equal(putOnlyMatch.status, 200)
    assert.equal(putOnlyMismatch.status, 403)
  })

  it('passes failure reason and context to custom onDeny handlers', async () => {
    let calls: Array<{ reason: CopFailureReason; pathname: string }> = []
    let router = createRouter({
      middleware: [
        cop({
          async onDeny(reason, context) {
            calls.push({ reason, pathname: context.url.pathname })
            return new Response(`denied:${reason}`, { status: 418 })
          },
        }),
      ],
    })
    router.post('/sec-fetch', () => new Response('ok'))
    router.post('/old-browser', () => new Response('ok'))

    let secFetchResponse = await router.fetch(
      createRequest('/sec-fetch', {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': 'cross-site' },
      }),
    )
    let oldBrowserResponse = await router.fetch(
      createRequest('/old-browser', {
        method: 'POST',
        headers: { Origin: 'https://attacker.example' },
      }),
    )

    assert.equal(secFetchResponse.status, 418)
    assert.equal(await secFetchResponse.text(), 'denied:cross-origin-request')
    assert.equal(oldBrowserResponse.status, 418)
    assert.equal(await oldBrowserResponse.text(), 'denied:cross-origin-request-from-old-browser')
    assert.deepEqual(calls, [
      { reason: 'cross-origin-request', pathname: '/sec-fetch' },
      { reason: 'cross-origin-request-from-old-browser', pathname: '/old-browser' },
    ])
  })

  it('validates trusted origins and bypass patterns', () => {
    assert.throws(() => cop({ trustedOrigins: ['   '] }), /trusted origin must not be empty/)
    assert.throws(
      () => cop({ trustedOrigins: ['https://example.com/'] }),
      /trailing slash is not allowed/,
    )
    assert.throws(() => cop({ trustedOrigins: ['null'] }), /invalid origin/)
    assert.throws(
      () => cop({ trustedOrigins: ['https://user:pass@example.com'] }),
      /invalid origin/,
    )
    assert.throws(
      () => cop({ trustedOrigins: ['https://example.com/path'] }),
      /path, query, and fragment are not allowed/,
    )
    assert.throws(
      () => cop({ trustedOrigins: ['https://example.com?a=1'] }),
      /path, query, and fragment are not allowed/,
    )
    assert.throws(
      () => cop({ trustedOrigins: ['https://example.com#hash'] }),
      /path, query, and fragment are not allowed/,
    )

    assert.throws(
      () => cop({ insecureBypassPatterns: ['   '] }),
      /bypass pattern must not be empty/,
    )
    assert.throws(
      () => cop({ insecureBypassPatterns: ['FOO /bar'] }),
      /invalid request method in bypass pattern/,
    )
    assert.throws(() => cop({ insecureBypassPatterns: ['POST foo'] }), /path must start with "\/"/)
    assert.throws(
      () => cop({ insecureBypassPatterns: ['/foo?a=1'] }),
      /query strings and fragments are not supported/,
    )
    assert.throws(
      () => cop({ insecureBypassPatterns: ['/foo#bar'] }),
      /query strings and fragments are not supported/,
    )
    assert.throws(
      () => cop({ insecureBypassPatterns: ['/foo//bar'] }),
      /empty path segments are not allowed/,
    )
    assert.throws(
      () => cop({ insecureBypassPatterns: ['/foo/{}'] }),
      /empty wildcards are not allowed/,
    )
    assert.throws(
      () => cop({ insecureBypassPatterns: ['/foo/{$}'] }),
      /not supported in cop-middleware/,
    )
    assert.throws(
      () => cop({ insecureBypassPatterns: ['/foo/{rest...}/bar'] }),
      /tail wildcards must be last/,
    )
    assert.throws(
      () => cop({ insecureBypassPatterns: ['/foo/{...}'] }),
      /tail wildcards require a name/,
    )
  })
})
