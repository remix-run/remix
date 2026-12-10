import * as assert from '@remix-run/assert'
import DefaultHeaders, {
  Accept,
  AcceptEncoding,
  AcceptLanguage,
  CacheControl,
  ContentDisposition,
  ContentRange,
  ContentType,
  Cookie,
  IfMatch,
  IfNoneMatch,
  IfRange,
  Range,
  SetCookie,
  stringify,
  SuperHeaders,
  type SuperHeadersInit,
  Vary,
} from '../index.ts'
import { describe, it } from '@remix-run/test'

function getResponseHeaders(headers: Headers): Headers {
  return new Response('', { headers }).headers
}

describe('SuperHeaders', () => {
  it('is an instance of Headers and the default export', () => {
    let headers = new SuperHeaders()

    assert.ok(headers instanceof SuperHeaders)
    assert.ok(headers instanceof Headers)
    assert.equal(DefaultHeaders, SuperHeaders)
  })

  it('initializes with no arguments', () => {
    let headers = new SuperHeaders()

    assert.equal(headers.get('Content-Type'), null)
  })

  it('initializes from header name/value pairs', () => {
    let headers = new SuperHeaders([
      ['Content-Type', 'text/plain'],
      ['X-Test', 'yes'],
    ])

    assert.equal(headers.get('Content-Type'), 'text/plain')
    assert.equal(headers.get('X-Test'), 'yes')
  })

  it('initializes from a Headers instance', () => {
    let original = new Headers({ 'Content-Type': 'text/plain' })
    let headers = new SuperHeaders(original)

    assert.equal(headers.get('Content-Type'), 'text/plain')
  })

  it('initializes from a plain header object', () => {
    let headers = new SuperHeaders({
      'Content-Type': 'text/plain',
      'X-Test': 'yes',
    })

    assert.equal(headers.get('Content-Type'), 'text/plain')
    assert.equal(headers.get('X-Test'), 'yes')
  })

  it('initializes from typed property values', () => {
    let headers = new SuperHeaders({
      allow: ['GET', 'POST'],
      cacheControl: { public: true, maxAge: 3600 },
      contentType: { mediaType: 'text/html', charset: 'utf-8' },
      setCookie: [
        { name: 'session', value: 'abc', path: '/' },
        { name: 'theme', value: 'dark' },
      ],
    })

    assert.equal(headers.get('Allow'), 'GET, POST')
    assert.equal(headers.get('Cache-Control'), 'public, max-age=3600')
    assert.equal(headers.get('Content-Type'), 'text/html; charset=utf-8')
    assert.deepEqual(headers.getSetCookie(), ['session=abc; Path=/', 'theme=dark'])
  })

  it('applies typed property values to existing headers', () => {
    let headers = new SuperHeaders({
      allow: 'GET',
      contentType: 'text/html',
      cookie: 'session=abc',
      setCookie: { name: 'session', value: 'abc' },
      vary: 'Accept-Encoding',
    })

    let result = headers.apply({
      allow: ['POST'],
      contentType: { mediaType: 'application/json', charset: 'utf-8' },
      cookie: { theme: 'dark' },
      setCookie: { name: 'theme', value: 'dark' },
      vary: ['Accept-Encoding', 'Accept-Language'],
    })

    assert.equal(result, headers)
    assert.equal(headers.get('Allow'), 'GET, POST')
    assert.equal(headers.get('Content-Type'), 'application/json; charset=utf-8')
    assert.equal(headers.get('Cookie'), 'session=abc; theme=dark')
    assert.deepEqual(headers.getSetCookie(), ['session=abc', 'theme=dark'])
    assert.equal(headers.get('Vary'), 'Accept-Encoding, Accept-Language')
  })

  it('applies raw header values with header-specific semantics', () => {
    let headers = new SuperHeaders({
      'Content-Type': 'text/html',
      Link: '</style.css>; rel=preload',
      'Set-Cookie': 'session=abc',
      Vary: 'Accept-Encoding',
      'X-Test': 'old',
    })

    headers.apply(
      new Headers([
        ['Content-Type', 'application/json'],
        ['Link', '</script.js>; rel=preload'],
        ['Set-Cookie', 'theme=dark'],
        ['Vary', 'Accept-Language'],
        ['X-Test', 'new'],
      ]),
    )

    headers.apply({
      Link: '</image.png>; rel=preload',
      'Set-Cookie': 'locale=en',
      Vary: 'User-Agent',
    })

    assert.equal(headers.get('Content-Type'), 'application/json')
    assert.equal(
      headers.get('Link'),
      '</style.css>; rel=preload, </script.js>; rel=preload, </image.png>; rel=preload',
    )
    assert.deepEqual(headers.getSetCookie(), ['session=abc', 'theme=dark', 'locale=en'])
    assert.equal(headers.get('Vary'), 'Accept-Encoding, Accept-Language, User-Agent')
    assert.equal(headers.get('X-Test'), 'new')
  })

  it('deletes headers from nullish applied values', () => {
    let headers = new SuperHeaders({
      contentType: 'text/html',
      setCookie: { name: 'session', value: 'abc' },
      'X-Test': 'yes',
    })

    headers.apply({
      contentType: null,
      setCookie: null,
      'X-Test': null,
    })

    assert.equal(headers.has('Content-Type'), false)
    assert.deepEqual(headers.getSetCookie(), [])
    assert.equal(headers.has('X-Test'), false)
  })

  it('does not parse raw header strings', () => {
    assert.throws(() => Reflect.construct(SuperHeaders, ['Content-Type: text/html']), TypeError)
  })

  it('keeps native Headers storage visible to Response', () => {
    let headers = new SuperHeaders({ 'X-Test': 'yes' })

    assert.equal(getResponseHeaders(headers).get('X-Test'), 'yes')
  })

  it('parses typed headers lazily', () => {
    let original = ContentType.from
    let calls = 0

    ContentType.from = function from(value) {
      calls++
      return original(value)
    }

    try {
      let headers = new SuperHeaders({ 'Content-Type': 'text/html' })

      assert.equal(headers.has('Content-Type'), true)
      assert.equal(headers.get('Content-Type'), 'text/html')
      assert.deepEqual(Array.from(headers), [['content-type', 'text/html']])
      assert.equal(calls, 0)

      assert.equal(headers.contentType.mediaType, 'text/html')
      assert.equal(calls, 1)

      assert.equal(headers.contentType.mediaType, 'text/html')
      assert.equal(calls, 1)
    } finally {
      ContentType.from = original
    }
  })

  it('does not parse typed string initializer properties before access', () => {
    let original = ContentType.from
    let calls = 0

    ContentType.from = function from(value) {
      calls++
      return original(value)
    }

    try {
      let headers = new SuperHeaders({ contentType: 'text/html; charset=utf-8' })

      assert.equal(headers.get('Content-Type'), 'text/html; charset=utf-8')
      assert.equal(calls, 0)

      assert.equal(headers.contentType.charset, 'utf-8')
      assert.equal(calls, 1)
      assert.equal(headers.contentType.mediaType, 'text/html')
      assert.equal(calls, 1)
    } finally {
      ContentType.from = original
    }
  })

  it('does not cache failed typed parses', () => {
    let original = ContentType.from
    let calls = 0

    ContentType.from = function from(value) {
      calls++
      if (calls === 1) {
        throw new Error('parse failed')
      }
      return original(value)
    }

    try {
      let headers = new SuperHeaders({ 'Content-Type': 'text/html' })

      assert.throws(() => headers.contentType, /parse failed/)
      assert.equal(calls, 1)
      assert.equal(headers.contentType.mediaType, 'text/html')
      assert.equal(calls, 2)
    } finally {
      ContentType.from = original
    }
  })

  it('sets string property values without parsing', () => {
    let original = ContentType.from
    let calls = 0

    ContentType.from = function from(value) {
      calls++
      return original(value)
    }

    try {
      let headers = new SuperHeaders()

      headers.contentType = 'text/html'
      assert.equal(headers.get('Content-Type'), 'text/html')
      assert.equal(calls, 0)

      assert.equal(headers.contentType.mediaType, 'text/html')
      assert.equal(calls, 1)
    } finally {
      ContentType.from = original
    }
  })

  it('does not create headers when accessing absent typed values', () => {
    let headers = new SuperHeaders()
    let contentType = headers.contentType

    assert.equal(headers.has('Content-Type'), false)
    assert.equal(headers.get('Content-Type'), null)
    assert.deepEqual(Array.from(headers), [])
    assert.equal(contentType.toString(), '')
  })

  it('creates headers when absent typed values become serializable', () => {
    let headers = new SuperHeaders()

    headers.contentType.charset = 'utf-8'
    assert.equal(headers.has('Content-Type'), false)

    headers.contentType.mediaType = 'text/html'
    assert.equal(headers.has('Content-Type'), true)
    assert.equal(headers.get('Content-Type'), 'text/html; charset=utf-8')
  })

  it('deletes headers from nullish property values', () => {
    let headers = new SuperHeaders({ contentType: 'text/html' })

    headers.contentType = null
    assert.equal(headers.has('Content-Type'), false)
  })

  it('syncs typed property mutations to native storage', () => {
    let headers = new SuperHeaders()

    headers.contentType = 'text/html'
    headers.contentType.charset = 'utf-8'

    assert.equal(headers.get('Content-Type'), 'text/html; charset=utf-8')
    assert.equal(getResponseHeaders(headers).get('Content-Type'), 'text/html; charset=utf-8')
  })

  it('syncs If-Range value mutations to native storage', () => {
    let headers = new SuperHeaders()
    headers.ifRange.value = '"abc"'

    assert.equal(headers.get('If-Range'), '"abc"')
    assert.ok(headers.ifRange.matches({ etag: '"abc"' }))

    let ifRange = headers.ifRange
    ifRange.value = ''

    assert.equal(headers.get('If-Range'), null)
    assert.ok(ifRange.matches({}))
    assert.ok(headers.ifRange.matches({}))
  })

  it('matches an explicitly empty If-Range header unconditionally', () => {
    let headers = new SuperHeaders({ 'If-Range': '' })

    assert.equal(headers.get('If-Range'), '')
    assert.ok(headers.ifRange.matches({}))
  })

  it('syncs typed mutator methods to native storage', () => {
    let headers = new SuperHeaders()

    headers.accept.set('text/html')
    headers.accept.set('application/json', 0.8)
    headers.cookie.set('theme', 'dark')
    headers.cookie.append('theme', 'light')
    headers.vary.add('Accept-Encoding')

    assert.equal(headers.get('Accept'), 'text/html,application/json;q=0.8')
    assert.equal(headers.get('Cookie'), 'theme=dark; theme=light')
    assert.deepEqual(headers.cookie.getAll('theme'), ['dark', 'light'])
    assert.equal(headers.get('Vary'), 'Accept-Encoding')
    assert.equal(getResponseHeaders(headers).get('Accept'), 'text/html,application/json;q=0.8')

    headers.accept.delete('text/html')
    assert.equal(headers.get('Accept'), 'application/json;q=0.8')

    headers.accept.clear()
    assert.equal(headers.has('Accept'), false)

    headers.acceptEncoding.set('gzip')
    assert.equal(headers.get('Accept-Encoding'), 'gzip')

    headers.acceptEncoding.delete('gzip')
    assert.equal(headers.has('Accept-Encoding'), false)

    headers.acceptLanguage.set('en-US')
    assert.equal(headers.get('Accept-Language'), 'en-us')

    headers.acceptLanguage.clear()
    assert.equal(headers.has('Accept-Language'), false)

    headers.cookie.delete('theme')
    assert.equal(headers.has('Cookie'), false)

    headers.vary.clear()
    assert.equal(headers.has('Vary'), false)
  })

  it('syncs nested array and object mutations to native storage', () => {
    let headers = new SuperHeaders()

    headers.ifMatch.tags.push('"abc"')
    assert.equal(headers.get('If-Match'), '"abc"')

    headers.ifNoneMatch.tags.push('"def"')
    assert.equal(headers.get('If-None-Match'), '"def"')

    headers.range.unit = 'bytes'
    headers.range.ranges.push({ start: 0, end: 99 })
    assert.equal(headers.get('Range'), 'bytes=0-99')

    headers.range.ranges[0].end = 199
    assert.equal(headers.get('Range'), 'bytes=0-199')
  })

  it('invalidates typed caches when standard methods mutate headers', () => {
    let headers = new SuperHeaders({ accept: 'text/html' })

    assert.equal(headers.accept.has('text/html'), true)

    headers.append('Accept', 'application/json')
    assert.equal(headers.accept.has('application/json'), true)

    headers.set('Accept', 'text/plain')
    assert.equal(headers.accept.has('text/html'), false)
    assert.equal(headers.accept.has('text/plain'), true)

    headers.delete('Accept')
    assert.equal(headers.accept.size, 0)
  })

  it('does not let stale typed values overwrite newer native values', () => {
    let headers = new SuperHeaders({ contentType: 'text/html' })
    let staleContentType = headers.contentType

    headers.set('Content-Type', 'application/json')
    staleContentType.charset = 'utf-8'

    assert.equal(headers.get('Content-Type'), 'application/json')
    assert.equal(headers.contentType.mediaType, 'application/json')
  })

  it('keeps cached typed values stable until native storage changes', () => {
    let headers = new SuperHeaders({ contentType: 'text/html' })
    let contentType = headers.contentType

    assert.equal(headers.contentType, contentType)

    contentType.charset = 'utf-8'
    assert.equal(headers.get('Content-Type'), 'text/html; charset=utf-8')
    assert.equal(headers.contentType, contentType)

    headers.set('Content-Type', 'application/json')
    let updatedContentType = headers.contentType

    assert.notEqual(updatedContentType, contentType)
    assert.equal(updatedContentType.mediaType, 'application/json')

    contentType.boundary = 'stale'
    assert.equal(headers.get('Content-Type'), 'application/json')
  })

  it('supports scalar header accessors', () => {
    let headers = new SuperHeaders()
    let date = new Date('2021-01-01T00:00:00Z')

    headers.allow = ['GET', 'POST']
    headers.age = 42
    headers.crossOriginEmbedderPolicyReportOnly = 'require-corp'
    headers.crossOriginOpenerPolicyReportOnly = 'same-origin'
    headers.etag = 'abc123'
    headers.idempotencyKey = 'abc'
    headers.lastModified = date
    headers.permissionsPolicy = ['geolocation=()', 'camera=()']
    headers.prefer = ['respond-async', 'return=minimal']
    headers.preferenceApplied = 'return=minimal'
    headers.secFetchDest = 'document'
    headers.secFetchMode = 'navigate'
    headers.secFetchSite = 'same-origin'
    headers.secFetchUser = '?1'
    headers.traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00'
    headers.tracestate = ['rojo=00f067aa0ba902b7', 'congo=t61rcWkgMzE']
    headers.userAgent = 'Remix'
    headers.xForwardedFor = ['203.0.113.7', '70.41.3.18']
    headers.xForwardedHost = 'example.com'
    headers.xForwardedProto = 'https'

    assert.equal(headers.get('Allow'), 'GET, POST')
    assert.equal(headers.age, 42)
    assert.equal(headers.get('Cross-Origin-Embedder-Policy-Report-Only'), 'require-corp')
    assert.equal(headers.get('Cross-Origin-Opener-Policy-Report-Only'), 'same-origin')
    assert.equal(headers.get('ETag'), '"abc123"')
    assert.equal(headers.get('Idempotency-Key'), 'abc')
    assert.equal(headers.lastModified?.toUTCString(), 'Fri, 01 Jan 2021 00:00:00 GMT')
    assert.equal(headers.get('Permissions-Policy'), 'geolocation=(), camera=()')
    assert.equal(headers.get('Prefer'), 'respond-async, return=minimal')
    assert.equal(headers.get('Preference-Applied'), 'return=minimal')
    assert.equal(headers.secFetchDest, 'document')
    assert.equal(headers.get('Sec-Fetch-Dest'), 'document')
    assert.equal(headers.secFetchMode, 'navigate')
    assert.equal(headers.get('Sec-Fetch-Mode'), 'navigate')
    assert.equal(headers.secFetchSite, 'same-origin')
    assert.equal(headers.get('Sec-Fetch-Site'), 'same-origin')
    assert.equal(headers.secFetchUser, '?1')
    assert.equal(headers.get('Sec-Fetch-User'), '?1')
    assert.equal(headers.traceparent, '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00')
    assert.equal(headers.get('Tracestate'), 'rojo=00f067aa0ba902b7, congo=t61rcWkgMzE')
    assert.equal(headers.userAgent, 'Remix')
    assert.equal(headers.get('X-Forwarded-For'), '203.0.113.7, 70.41.3.18')
    assert.equal(headers.get('X-Forwarded-Host'), 'example.com')
    assert.equal(headers.get('X-Forwarded-Proto'), 'https')
  })

  it('returns null for numeric header values with no integer prefix', () => {
    let headers = new SuperHeaders({
      'Access-Control-Max-Age': 'invalid',
      Age: 'invalid',
      'Content-Length': 'invalid',
      'Max-Forwards': 'invalid',
      'Upgrade-Insecure-Requests': 'invalid',
    })

    assert.equal(headers.accessControlMaxAge, null)
    assert.equal(headers.age, null)
    assert.equal(headers.contentLength, null)
    assert.equal(headers.maxForwards, null)
    assert.equal(headers.upgradeInsecureRequests, null)

    headers.set('Content-Length', '12bytes')
    assert.equal(headers.contentLength, 12)
  })

  it('preserves native iteration and raw stringification utilities', () => {
    let headers = new SuperHeaders({ contentType: 'text/html' })

    assert.deepEqual(Array.from(headers), [['content-type', 'text/html']])
    assert.equal(stringify(headers), 'Content-Type: text/html')
  })

  it('preserves duplicate Cookie values', () => {
    let headers = new SuperHeaders({
      Cookie: 'session=child; session=parent; theme=dark',
    })

    assert.equal(headers.cookie.get('session'), 'child')
    assert.deepEqual(headers.cookie.getAll('session'), ['child', 'parent'])
    assert.deepEqual(Array.from(headers.cookie), [
      ['session', 'child'],
      ['session', 'parent'],
      ['theme', 'dark'],
    ])
    assert.equal(headers.get('Cookie'), 'session=child; session=parent; theme=dark')
  })

  it('preserves and syncs multiple Set-Cookie values', () => {
    let headers = new SuperHeaders()

    headers.setCookie = 'session=abc'
    assert.deepEqual(headers.getSetCookie(), ['session=abc'])

    headers.setCookie.push({ name: 'theme', value: 'dark' })
    assert.deepEqual(headers.getSetCookie(), ['session=abc', 'theme=dark'])

    headers.setCookie[0].secure = true
    assert.deepEqual(headers.getSetCookie(), ['session=abc; Secure', 'theme=dark'])

    headers.setCookie.splice(1, 1, { name: 'lang', value: 'en' })
    assert.deepEqual(headers.getSetCookie(), ['session=abc; Secure', 'lang=en'])

    headers.append('Set-Cookie', 'extra=1')
    assert.deepEqual(headers.getSetCookie(), ['session=abc; Secure', 'lang=en', 'extra=1'])

    headers.delete('Set-Cookie')
    assert.deepEqual(headers.getSetCookie(), [])
  })

  it('keeps Set-Cookie cache identity stable across observed mutations', () => {
    let headers = new SuperHeaders({
      setCookie: [{ name: 'session', value: 'abc' }],
    })
    let cookies = headers.setCookie

    cookies.push({ name: 'theme', value: 'dark' })

    assert.equal(headers.setCookie, cookies)
    assert.deepEqual(headers.getSetCookie(), ['session=abc', 'theme=dark'])

    headers.append('Set-Cookie', 'locale=en')

    assert.notEqual(headers.setCookie, cookies)
    assert.deepEqual(headers.getSetCookie(), ['session=abc', 'theme=dark', 'locale=en'])
  })

  it('syncs Set-Cookie element mutations reached through array helpers', () => {
    let headers = new SuperHeaders({
      setCookie: [{ name: 'session', value: 'abc' }],
    })
    let cookies = headers.setCookie

    for (let cookie of cookies) {
      cookie.secure = true
    }
    assert.deepEqual(headers.getSetCookie(), ['session=abc; Secure'])

    let cookie = cookies.at(0)
    assert.ok(cookie)
    cookie.httpOnly = true
    assert.deepEqual(headers.getSetCookie(), ['session=abc; HttpOnly; Secure'])

    cookies.forEach((cookie) => {
      cookie.path = '/'
    })
    assert.deepEqual(headers.getSetCookie(), ['session=abc; HttpOnly; Path=/; Secure'])
  })

  it('does not let stale nested or Set-Cookie values overwrite newer native values', () => {
    let headers = new SuperHeaders({
      range: { unit: 'bytes', ranges: [{ start: 0, end: 99 }] },
      setCookie: [{ name: 'session', value: 'abc' }],
    })
    let staleRange = headers.range.ranges[0]
    let staleCookies = headers.setCookie

    assert.ok(staleRange)

    headers.set('Range', 'bytes=200-299')
    headers.set('Set-Cookie', 'fresh=1')

    staleRange.end = 199
    staleCookies.push({ name: 'theme', value: 'dark' })

    assert.equal(headers.get('Range'), 'bytes=200-299')
    assert.deepEqual(headers.getSetCookie(), ['fresh=1'])
  })

  it('syncs clearing typed properties via undefined', () => {
    let headers = new SuperHeaders({
      cacheControl: { public: true, maxAge: 60 },
      contentType: { mediaType: 'text/html', charset: 'utf-8' },
    })

    headers.contentType.charset = undefined
    assert.equal(headers.get('Content-Type'), 'text/html')

    headers.contentType.mediaType = undefined
    assert.equal(headers.has('Content-Type'), false)

    headers.cacheControl.maxAge = undefined
    assert.equal(headers.get('Cache-Control'), 'public')

    headers.cacheControl.public = undefined
    assert.equal(headers.has('Cache-Control'), false)
  })

  it('preserves instanceof and collection object identity without Proxy', () => {
    let headers = new SuperHeaders({
      accept: 'text/html',
      acceptEncoding: 'gzip',
      acceptLanguage: 'en-US',
      cacheControl: 'public, max-age=60',
      contentDisposition: 'attachment; filename="report.pdf"',
      contentRange: 'bytes 0-99/200',
      contentType: 'text/html; charset=utf-8',
      cookie: 'session=abc',
      ifMatch: '"abc"',
      ifNoneMatch: '"def"',
      ifRange: '"abc"',
      range: 'bytes=0-99',
      setCookie: 'session=abc',
      vary: 'Accept-Encoding',
    })

    assert.ok(headers.accept instanceof Accept)
    assert.equal(headers.accept.constructor, Accept)
    assert.ok(headers.acceptEncoding instanceof AcceptEncoding)
    assert.equal(headers.acceptEncoding.constructor, AcceptEncoding)
    assert.ok(headers.acceptLanguage instanceof AcceptLanguage)
    assert.equal(headers.acceptLanguage.constructor, AcceptLanguage)
    assert.ok(headers.cacheControl instanceof CacheControl)
    assert.equal(headers.cacheControl.constructor, CacheControl)
    assert.ok(headers.contentDisposition instanceof ContentDisposition)
    assert.equal(headers.contentDisposition.constructor, ContentDisposition)
    assert.ok(headers.contentRange instanceof ContentRange)
    assert.equal(headers.contentRange.constructor, ContentRange)
    assert.ok(headers.contentType instanceof ContentType)
    assert.equal(headers.contentType.constructor, ContentType)
    assert.ok(headers.cookie instanceof Cookie)
    assert.equal(headers.cookie.constructor, Cookie)
    assert.ok(headers.ifMatch instanceof IfMatch)
    assert.equal(headers.ifMatch.constructor, IfMatch)
    assert.ok(headers.ifNoneMatch instanceof IfNoneMatch)
    assert.equal(headers.ifNoneMatch.constructor, IfNoneMatch)
    assert.ok(headers.ifRange instanceof IfRange)
    assert.equal(headers.ifRange.constructor, IfRange)
    assert.ok(headers.range instanceof Range)
    assert.equal(headers.range.constructor, Range)
    assert.ok(Array.isArray(headers.setCookie))
    assert.ok(headers.setCookie[0] instanceof SetCookie)
    assert.equal(headers.setCookie[0].constructor, SetCookie)
    assert.ok(headers.vary instanceof Vary)
    assert.equal(headers.vary.constructor, Vary)

    let seenAccept: Accept | undefined
    headers.accept.forEach((_type, _weight, header) => {
      seenAccept = header
    })
    assert.equal(seenAccept, headers.accept)

    let seenEncoding: AcceptEncoding | undefined
    headers.acceptEncoding.forEach((_encoding, _weight, header) => {
      seenEncoding = header
    })
    assert.equal(seenEncoding, headers.acceptEncoding)

    let seenLanguage: AcceptLanguage | undefined
    headers.acceptLanguage.forEach((_language, _weight, header) => {
      seenLanguage = header
    })
    assert.equal(seenLanguage, headers.acceptLanguage)

    let seenCookie: Cookie | undefined
    headers.cookie.forEach((_name, _value, header) => {
      seenCookie = header
    })
    assert.equal(seenCookie, headers.cookie)

    let seenVary: Vary | undefined
    headers.vary.forEach((_name, header) => {
      seenVary = header
    })
    assert.equal(seenVary, headers.vary)
  })

  it('syncs Content-Disposition and Content-Range property mutations', () => {
    let headers = new SuperHeaders()

    headers.contentDisposition.type = 'attachment'
    headers.contentDisposition.filename = 'report.pdf'
    assert.equal(headers.get('Content-Disposition'), 'attachment; filename=report.pdf')
    assert.equal(headers.contentDisposition.preferredFilename, 'report.pdf')

    headers.contentDisposition.filenameSplat = "UTF-8''%E4%BE%8B%E5%AD%90.pdf"
    assert.equal(headers.contentDisposition.preferredFilename, '例子.pdf')

    headers.contentRange.unit = 'bytes'
    headers.contentRange.start = 0
    headers.contentRange.end = 99
    headers.contentRange.size = 200
    assert.equal(headers.get('Content-Range'), 'bytes 0-99/200')
  })

  it('syncs replaced nested arrays and detaches previous references', () => {
    let headers = new SuperHeaders({
      ifMatch: '"a"',
      ifNoneMatch: '"b"',
      range: 'bytes=0-99',
    })

    let oldMatchTags = headers.ifMatch.tags
    headers.ifMatch.tags = ['"c"']
    assert.equal(headers.get('If-Match'), '"c"')

    oldMatchTags.push('"stale"')
    assert.equal(headers.get('If-Match'), '"c"')

    headers.ifMatch.tags.push('"d"')
    assert.equal(headers.get('If-Match'), '"c", "d"')

    let oldNoneMatchTags = headers.ifNoneMatch.tags
    headers.ifNoneMatch.tags = ['"e"']
    assert.equal(headers.get('If-None-Match'), '"e"')

    oldNoneMatchTags.push('"stale"')
    assert.equal(headers.get('If-None-Match'), '"e"')

    let oldRangeItem = headers.range.ranges[0]
    let oldRanges = headers.range.ranges
    headers.range.ranges = [{ start: 10, end: 20 }]
    assert.equal(headers.get('Range'), 'bytes=10-20')
    assert.equal(headers.range.canSatisfy(100), true)
    assert.deepEqual(headers.range.normalize(100), [{ start: 10, end: 20 }])

    oldRangeItem.end = 999
    oldRanges.push({ start: 50, end: 60 })
    let newlyPushedOnStale = oldRanges.at(-1)
    assert.ok(newlyPushedOnStale)
    newlyPushedOnStale.start = 75
    assert.equal(headers.get('Range'), 'bytes=10-20')

    headers.range.ranges[0].start = 5
    assert.equal(headers.get('Range'), 'bytes=5-20')

    let [splicedRange] = headers.range.ranges.splice(
      0,
      1,
      { start: 1, end: 2 },
      { start: 3, end: 4 },
    )
    assert.ok(splicedRange)
    assert.equal(headers.get('Range'), 'bytes=1-2,3-4')
    splicedRange.end = 999
    assert.equal(headers.get('Range'), 'bytes=1-2,3-4')

    let poppedRange = headers.range.ranges.pop()
    assert.ok(poppedRange)
    assert.equal(headers.get('Range'), 'bytes=1-2')
    poppedRange.end = 30
    assert.equal(headers.get('Range'), 'bytes=1-2')

    headers.range.ranges.pop()
    assert.equal(headers.has('Range'), false)
  })

  it('detaches stale observed values after external Headers.prototype mutations', () => {
    let headers = new SuperHeaders({
      contentType: 'text/html',
      setCookie: 'session=abc',
    })
    let staleContentType = headers.contentType
    let staleCookies = headers.setCookie
    let staleCookie = staleCookies[0]

    Headers.prototype.set.call(headers, 'content-type', 'application/json')
    Headers.prototype.set.call(headers, 'set-cookie', 'fresh=1')

    assert.equal(headers.contentType.mediaType, 'application/json')
    assert.equal(headers.setCookie[0].name, 'fresh')

    staleContentType.charset = 'utf-8'
    staleCookie.secure = true
    staleCookies.push({ name: 'stale', value: '2' })

    assert.equal(headers.get('Content-Type'), 'application/json')
    assert.deepEqual(headers.getSetCookie(), ['fresh=1'])
  })

  it('supports mutating array methods, edge cases, and species derivation on Set-Cookie', () => {
    let headers = new SuperHeaders({
      setCookie: [
        { name: 'a', value: '1' },
        { name: 'b', value: '2' },
      ],
    })

    headers.setCookie.unshift('first=0')
    assert.deepEqual(headers.getSetCookie(), ['first=0', 'a=1', 'b=2'])

    headers.setCookie.reverse()
    assert.deepEqual(headers.getSetCookie(), ['b=2', 'a=1', 'first=0'])

    headers.setCookie.sort((left, right) => (left.name ?? '').localeCompare(right.name ?? ''))
    assert.deepEqual(headers.getSetCookie(), ['a=1', 'b=2', 'first=0'])

    let popped = headers.setCookie.pop()
    assert.ok(popped)
    assert.deepEqual(headers.getSetCookie(), ['a=1', 'b=2'])

    popped.secure = true
    assert.deepEqual(headers.getSetCookie(), ['a=1', 'b=2'])

    let shifted = headers.setCookie.shift()
    assert.ok(shifted)
    assert.deepEqual(headers.getSetCookie(), ['b=2'])

    shifted.httpOnly = true
    assert.deepEqual(headers.getSetCookie(), ['b=2'])

    // copyWithin detaches overwritten items and clones copied items without aliasing
    headers.setCookie.push(new SetCookie('c=3'))
    let overwritten = headers.setCookie[1]
    headers.setCookie.copyWithin(1, 0, 1)
    assert.deepEqual(headers.getSetCookie(), ['b=2', 'b=2'])

    overwritten.secure = true
    assert.deepEqual(headers.getSetCookie(), ['b=2', 'b=2'])

    headers.setCookie.pop()
    headers.setCookie[0].secure = true
    assert.deepEqual(headers.getSetCookie(), ['b=2; Secure'])

    // fill handles NaN and negative indices and detaches replaced items
    let replaced = headers.setCookie[0]
    headers.setCookie.push('d=4')
    headers.setCookie.fill({ name: 'filled', value: '9' }, Number.NaN, -1)
    assert.deepEqual(headers.getSetCookie(), ['filled=9', 'd=4'])

    replaced.httpOnly = true
    assert.deepEqual(headers.getSetCookie(), ['filled=9', 'd=4'])

    // splice detaches removed items and handles sparse holes safely
    let [spliced] = headers.setCookie.splice(0, 1, 'spliced=1')
    assert.ok(spliced)
    spliced.path = '/stale'
    assert.deepEqual(headers.getSetCookie(), ['spliced=1', 'd=4'])

    delete headers.setCookie[0]
    headers.setCookie.splice(0, 1)
    assert.deepEqual(headers.getSetCookie(), ['d=4'])

    let mapped = headers.setCookie.map((cookie) => cookie.name)
    assert.equal(Object.getPrototypeOf(mapped), Array.prototype)
    assert.deepEqual(mapped, ['d'])
  })

  it('ignores no-op mutations on collection headers', () => {
    let headers = new SuperHeaders({
      accept: 'text/html',
      cookie: 'session=abc',
      vary: 'Accept-Encoding',
    })

    headers.accept.delete('application/json')
    headers.cookie.delete('missing')
    headers.vary.delete('Origin')
    headers.vary.add('accept-encoding')

    assert.equal(headers.get('Accept'), 'text/html')
    assert.equal(headers.get('Cookie'), 'session=abc')
    assert.equal(headers.get('Vary'), 'Accept-Encoding')

    headers.accept.clear()
    headers.accept.clear()
    headers.cookie.clear()
    headers.cookie.clear()
    headers.vary.clear()
    headers.vary.clear()

    assert.equal(headers.has('Accept'), false)
    assert.equal(headers.has('Cookie'), false)
    assert.equal(headers.has('Vary'), false)
  })

  it('rejects invalid date property values without clearing existing headers', () => {
    let lastModified = new Date('2021-01-01T00:00:00Z')
    let headers = new SuperHeaders({ lastModified })

    assert.throws(() => Reflect.set(headers, 'lastModified', {}), TypeError)
    assert.equal(headers.get('Last-Modified'), 'Fri, 01 Jan 2021 00:00:00 GMT')
  })

  it('does not let initializer fields shadow native Headers methods', () => {
    let headers = new SuperHeaders({
      append: 'shadow append',
      get: 'shadow get',
    })

    assert.equal(typeof headers.append, 'function')
    assert.equal(typeof headers.get, 'function')
    assert.equal(headers.get('Append'), 'shadow append')
    assert.equal(headers.get('Get'), 'shadow get')

    headers.append('Append', 'again')
    assert.equal(headers.get('Append'), 'shadow append, again')
  })

  it('keeps Set-Cookie mutations visible to Response', () => {
    let headers = new SuperHeaders({
      setCookie: [{ name: 'session', value: 'abc' }],
    })

    headers.setCookie[0].httpOnly = true
    headers.setCookie.push({ name: 'theme', value: 'dark' })

    assert.deepEqual(getResponseHeaders(headers).getSetCookie(), [
      'session=abc; HttpOnly',
      'theme=dark',
    ])
  })

  it('provides type-safe property setters', () => {
    let init: SuperHeadersInit = {
      cacheControl: { public: true },
      contentType: { mediaType: 'text/html' },
      idempotencyKey: 'abc',
      permissionsPolicy: ['fullscreen=*', 'geolocation=()'],
      setCookie: { name: 'session', value: 'abc' },
      xForwardedFor: ['203.0.113.7'],
    }
    let headers = new SuperHeaders(init)

    headers.contentType = 'application/json'
    headers.cacheControl = { private: true, maxAge: 60 }
    headers.setCookie.push({ name: 'theme', value: 'dark' })

    let contentType: ContentType = headers.contentType

    assert.equal(contentType.mediaType, 'application/json')
  })
})
