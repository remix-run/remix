import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { RoutePattern } from '../route-pattern.ts'
import { createHref } from '../href.ts'
import { createMatcher, createMultiMatcher } from '../match.ts'
import { MatcherResourceError } from './limits.ts'
import { createPathnameMatcher, createPathnameMultiMatcher } from './pathname.ts'

describe('pathname matcher', () => {
  describe('createPathnameMatcher', () => {
    it('matches a single pattern with string or URL input and respects options', () => {
      let matcher = createPathnameMatcher('/Posts/:id', { ignoreCase: true })

      let match = matcher.match(new URL('https://example.com/posts/123'))
      assert.deepEqual(match?.params, { id: '123' })
      assert.equal(match?.data, undefined)
      assert.equal(matcher.match('https://example.com/users/123'), null)
    })

    it('matches createMatcher output exactly on supported patterns', () => {
      let patterns = [
        '/',
        '/users',
        '/users/:id',
        '/files/:name.:ext',
        '/api(/v:version)/users(/:id)',
        '/blog/:slug(.html)',
        '/files/*path',
        '/files/*',
      ] as const

      let urls = [
        'https://example.com/',
        'https://example.com/users',
        'https://example.com/users/42',
        'https://example.com/files/readme.md',
        'https://example.com/files/a%2Eb.txt',
        'https://example.com/api/users',
        'https://example.com/api/v2/users/99',
        'https://example.com/blog/hello',
        'https://example.com/blog/hello.html',
        'https://example.com/files/docs/a/b.png',
        'https://example.com/files/',
      ]

      for (let pattern of patterns) {
        let full = createMatcher(pattern)
        let fast = createPathnameMatcher(pattern)
        for (let url of urls) {
          assert.deepEqual(fast.match(url), full.match(url), `mismatch for ${pattern} on ${url}`)
        }
      }
    })

    it('resolves relative URL references with baseURL', () => {
      let matcher = createPathnameMatcher('/users/:id')

      assert.throws(() => matcher.match('/users/123'))
      assert.throws(() => matcher.match('/users/123', { baseURL: '/admin' }))

      let match = matcher.match('../users/123', {
        baseURL: new URL('https://example.com/admin/settings'),
      })
      assert.deepEqual(match?.params, { id: '123' })
      assert.equal(match?.url.href, 'https://example.com/users/123')
    })

    it('accepts pre-parsed RoutePattern instances', () => {
      let pattern = RoutePattern.parse('/posts/:slug')
      let matcher = createPathnameMatcher(pattern)

      let match = matcher.match('https://example.com/posts/hello-world')
      assert.equal(match?.pattern, pattern)
      assert.deepEqual(match?.params, { slug: 'hello-world' })
    })
  })

  describe('createPathnameMultiMatcher', () => {
    it('matches static, variable, structured, optional, and trailing wildcard routes identically to createMultiMatcher', () => {
      let routes: Array<[string, string]> = [
        ['/', 'root'],
        ['/users', 'users-static'],
        ['/users/new', 'users-new'],
        ['/users/:id', 'users-param'],
        ['/users/:userId/posts/:postId', 'user-post'],
        ['/files/:name.:ext', 'file-ext'],
        ['/files/report-:format.pdf', 'report-pdf'],
        ['/files/*path', 'files-wildcard'],
        ['/files/*', 'files-unnamed'],
        ['/api(/v:version)/users(/:id)', 'api-users'],
        ['/docs(/:version(/:page))', 'docs'],
        ['/blog/:slug(.html)', 'blog-html'],
        ['/files/v*path', 'files-prefixed-wildcard'],
        ['/files/:name*rest', 'files-param-wildcard'],
        ['/*path', 'catch-all'],
      ]

      let full = createMultiMatcher<string>()
      let fast = createPathnameMultiMatcher<string>()
      for (let [pattern, data] of routes) {
        full.add(pattern, data)
        fast.add(pattern, data)
      }

      let urls = [
        'https://example.com/',
        'http://localhost:3000/users',
        'https://example.com/users/',
        'https://example.com/users/new',
        'https://example.com/users/42',
        'https://example.com/users/550e8400-e29b-41d4-a716-446655440000',
        'https://example.com/users/42/posts/99',
        'https://example.com/files',
        'https://example.com/files/',
        'https://example.com/files/readme.md',
        'https://example.com/files/a.b.c',
        'https://example.com/files/a%2Eb.txt',
        'https://example.com/files/report-json.pdf',
        'https://example.com/files/report-json.pdf.backup',
        'https://example.com/files/docs/readme.md',
        'https://example.com/files/v1/logo.png',
        'https://example.com/files/v',
        'https://example.com/api/users',
        'https://example.com/api/v2/users',
        'https://example.com/api/v2/users/123',
        'https://example.com/docs',
        'https://example.com/docs/v1',
        'https://example.com/docs/v1/intro',
        'https://example.com/blog/hello',
        'https://example.com/blog/hello.html',
        'https://example.com/unmatched/deep/path',
      ]

      for (let url of urls) {
        assert.deepEqual(fast.match(url), full.match(url), `match() mismatch on ${url}`)
        assert.deepEqual(fast.matchAll(url), full.matchAll(url), `matchAll() mismatch on ${url}`)
      }
    })

    it('handles percent-encoding, escaped characters, and canonical paramsMeta offsets', () => {
      let full = createMultiMatcher<string>()
      let fast = createPathnameMultiMatcher<string>()

      let routes: Array<[string, string]> = [
        ['/caf%C3%A9/%61', 'encoded-static'],
        ['/files/a%2Eb', 'encoded-dot'],
        ['/files/a\\/b', 'escaped-slash'],
        ['/files/:name', 'file-param'],
        ['/files/:dir/:name', 'dir-file'],
        ['/packages/@scope+name/:pkg', 'special-ascii'],
        ['/posts/:slug', 'post'],
        ['/assets/*path', 'assets'],
      ]

      for (let [pattern, data] of routes) {
        full.add(pattern, data)
        fast.add(pattern, data)
      }

      let slugHref = createHref('/posts/:slug', { slug: 'hello/world?draft=true#preview' })
      let urls = [
        'https://example.com/caf%C3%A9/a',
        'https://example.com/café/%61',
        'https://example.com/files/a%2Eb',
        'https://example.com/files/a.b',
        'https://example.com/files/a%2Fb',
        'https://example.com/files/docs%2Freadme%2Emd',
        'https://example.com/files/%E0%A4%A',
        'https://example.com/packages/@scope+name/@remix',
        `https://example.com${slugHref}`,
        'https://example.com/assets/docs%2Freadme%2Emd/v1',
      ]

      for (let url of urls) {
        assert.deepEqual(fast.match(url), full.match(url), `match() mismatch on ${url}`)
        assert.deepEqual(fast.matchAll(url), full.matchAll(url), `matchAll() mismatch on ${url}`)
      }
    })

    it('handles repeated captures and omitted optional captures identically to createMultiMatcher', () => {
      let full = createMultiMatcher<string>()
      let fast = createPathnameMultiMatcher<string>()

      full.add('/:id(/:id)', 'repeat')
      fast.add('/:id(/:id)', 'repeat')

      for (let url of ['https://example.com/first', 'https://example.com/first/second']) {
        assert.deepEqual(fast.match(url), full.match(url))
        assert.deepEqual(fast.matchAll(url), full.matchAll(url))
      }
    })

    it('respects ignoreCase for static, structured, and dynamic routes', () => {
      let full = createMultiMatcher<string>({ ignoreCase: true })
      let fast = createPathnameMultiMatcher<string>({ ignoreCase: true })

      assert.equal(fast.ignoreCase, true)

      let routes: Array<[string, string]> = [
        ['/About', 'about'],
        ['/Files/:Name.MD', 'file-md'],
        ['/API(/V:version)/Users', 'api-users'],
        ['/Assets/V*path', 'assets'],
      ]

      for (let [pattern, data] of routes) {
        full.add(pattern, data)
        fast.add(pattern, data)
      }

      let urls = [
        'https://example.com/about',
        'https://example.com/ABOUT',
        'https://example.com/files/Readme.md',
        'https://example.com/api/v2/USERS',
        'https://example.com/assets/v1/Logo.SVG',
      ]

      for (let url of urls) {
        assert.deepEqual(fast.match(url), full.match(url), `ignoreCase match mismatch on ${url}`)
        assert.deepEqual(
          fast.matchAll(url),
          full.matchAll(url),
          `ignoreCase matchAll mismatch on ${url}`,
        )
      }
    })

    it('preserves registration order on equal specificity ties', () => {
      let matcher = createPathnameMultiMatcher<string>()
      matcher.add('/users/:first', 'first')
      matcher.add('/users/:second', 'second')
      matcher.add('/static', 'static-1')
      matcher.add('/static', 'static-2')

      assert.equal(matcher.match('https://example.com/users/1')?.data, 'first')
      assert.deepEqual(
        matcher.matchAll('https://example.com/users/1').map((m) => m.data),
        ['first', 'second'],
      )
      assert.equal(matcher.match('https://example.com/static')?.data, 'static-1')
      assert.deepEqual(
        matcher.matchAll('https://example.com/static').map((m) => m.data),
        ['static-1', 'static-2'],
      )
    })

    it('returns null and empty arrays for non-http(s) URLs or empty matchers', () => {
      let empty = createPathnameMultiMatcher<string>()
      assert.equal(empty.match('https://example.com/'), null)
      assert.deepEqual(empty.matchAll('https://example.com/'), [])

      let matcher = createPathnameMultiMatcher<string>()
      matcher.add('/users', 'users')
      assert.equal(matcher.match('ftp://example.com/users'), null)
      assert.deepEqual(matcher.matchAll('ftp://example.com/users'), [])
    })

    it('enforces maxPatternSize and maxMatcherSize limits', () => {
      let matcher = createPathnameMultiMatcher<null>({
        limits: { maxPatternSize: 10, maxMatcherSize: 15 },
      })

      matcher.add('/users', null)

      assert.throws(() => matcher.add('/very-long-pattern', null), MatcherResourceError)
      assert.throws(() => matcher.add('/012345678', null), MatcherResourceError)
    })

    it('rejects unsupported origin, search, non-trailing wildcard, and high-optional patterns', () => {
      let matcher = createPathnameMultiMatcher<null>()

      assert.throws(() => matcher.add('https://example.com/users', null), TypeError)
      assert.throws(() => matcher.add('://example.com/users', null), TypeError)
      assert.throws(() => matcher.add(RoutePattern.parse('://example.com/users'), null), TypeError)
      assert.throws(() => matcher.add('/users?tab=1', null), TypeError)
      assert.throws(() => matcher.add(RoutePattern.parse('/users?tab=1'), null), TypeError)
      assert.throws(() => matcher.add('/files/*path/status', null), TypeError)
      assert.throws(() => matcher.add('/files/*path.:ext', null), TypeError)
      assert.throws(() => matcher.add('/(a)(/b)(/c)(/d)(/e)', null), TypeError)
    })
  })
})
