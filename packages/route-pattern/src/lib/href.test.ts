import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import dedent from 'dedent'

import { CreateHrefError, createHref } from './href.ts'
import { joinPatterns } from './join.ts'
import { createMatcher } from './match.ts'
import { RoutePattern } from './route-pattern.ts'

describe('createHref', () => {
  function hrefError(type: CreateHrefError['details']['type']) {
    return (error: unknown) => error instanceof CreateHrefError && error.details.type === type
  }

  describe('protocol', () => {
    it('defaults omitted protocol (://) to https', () => {
      assert.equal(createHref('://example.com/path'), 'https://example.com/path')
    })

    it('defaults http(s) to https', () => {
      assert.equal(createHref('http(s)://example.com/path'), 'https://example.com/path')
    })

    it('supports explicit http', () => {
      assert.equal(createHref('http://example.com/path'), 'http://example.com/path')
    })

    it('supports explicit https', () => {
      assert.equal(createHref('https://example.com/path'), 'https://example.com/path')
    })
  })

  describe('hostname', () => {
    describe('when origin is present', () => {
      it('throws when protocol specified', () => {
        let pattern = 'https://*/path' as const
        // @ts-expect-error - missing hostname
        assert.throws(() => createHref(pattern), hrefError('missing-hostname'))
      })

      it('throws when protocol with named wildcard missing param', () => {
        let pattern = 'http://*host/path' as const
        // @ts-expect-error - missing required param
        assert.throws(() => createHref(pattern), hrefError('missing-params'))
      })
    })

    it('supports static hostname', () => {
      let pattern = '://example.com/path' as const
      assert.equal(createHref(pattern), 'https://example.com/path')
      assert.equal(createHref(pattern, {}), 'https://example.com/path')
      assert.equal(createHref(pattern, null), 'https://example.com/path')
      assert.equal(createHref(pattern, undefined), 'https://example.com/path')
    })

    describe('with dynamic segment', () => {
      it('works when provided', () => {
        assert.equal(
          createHref('://:host.com/path', { host: 'example' }),
          'https://example.com/path',
        )
      })

      it('throws when missing', () => {
        let pattern = '://:host/path' as const
        // @ts-expect-error - missing required param
        assert.throws(() => createHref(pattern), hrefError('missing-params'))
      })
    })

    it('supports multiple dynamic segments', () => {
      assert.equal(
        createHref('://:subdomain.:domain.com/path', { subdomain: 'api', domain: 'example' }),
        'https://api.example.com/path',
      )
    })

    it('supports named wildcard', () => {
      assert.equal(
        createHref('://*env.example.com/path', { env: 'staging' }),
        'https://staging.example.com/path',
      )
    })

    it('throws for nameless wildcard', () => {
      let pattern = '://*.example.com/path' as const
      // @ts-expect-error - nameless wildcard
      assert.throws(() => createHref(pattern), hrefError('nameless-wildcard'))
    })

    it('includes optional with static content', () => {
      assert.equal(createHref('://(www.)example.com/path'), 'https://www.example.com/path')
    })

    it('rejects structural URL chars and `.` in hostname variables', () => {
      assert.throws(
        () => createHref('://:tenant.example.com/path', { tenant: 'acme.dev' }),
        hrefError('invalid-hostname-variable'),
      )
      assert.throws(
        () => createHref('://:tenant.example.com/path', { tenant: 'acme:staging' }),
        hrefError('invalid-hostname-variable'),
      )
    })

    it('allows `.` but rejects structural URL chars in hostname wildcards', () => {
      assert.equal(
        createHref('://*tenant.example.com/path', { tenant: 'preview.acme' }),
        'https://preview.acme.example.com/path',
      )
      assert.throws(
        () => createHref('://*tenant.example.com/path', { tenant: 'preview:acme' }),
        hrefError('invalid-hostname-wildcard'),
      )
    })

    it('rejects backslashes in hostname variables', () => {
      assert.throws(
        () => createHref('://:tenant.example.com/path', { tenant: 'preview\\' }),
        new CreateHrefError({
          type: 'invalid-hostname-variable',
          value: 'preview\\',
          char: '\\',
        }),
      )
    })

    it('rejects backslashes in hostname wildcards', () => {
      assert.throws(
        () => createHref('://*tenant.example.com/path', { tenant: 'preview.test\\' }),
        new CreateHrefError({
          type: 'invalid-hostname-wildcard',
          value: 'preview.test\\',
          char: '\\',
        }),
      )
    })

    it('preserves host labels in generated URLs', () => {
      let variableURL = new URL(createHref('://:tenant.example.com/path', { tenant: 'café' }))
      let wildcardURL = new URL(
        createHref('://*tenant.example.com/path', { tenant: 'preview.café' }),
      )

      assert.equal(variableURL.hostname, 'xn--caf-dma.example.com')
      assert.equal(wildcardURL.hostname, 'preview.xn--caf-dma.example.com')
      assert.equal(variableURL.pathname, '/path')
      assert.equal(wildcardURL.pathname, '/path')
    })
  })

  describe('port', () => {
    it('supports static port', () => {
      assert.equal(createHref('://example.com:8080/path'), 'https://example.com:8080/path')
    })

    it('works with hostname params', () => {
      assert.equal(
        createHref('://:host:8080/path', { host: 'localhost' }),
        'https://localhost:8080/path',
      )
    })
  })

  describe('pathname', () => {
    it('supports static pathname', () => {
      let pattern = '/posts' as const
      assert.equal(createHref(pattern), '/posts')
      assert.equal(createHref(pattern, {}), '/posts')
      assert.equal(createHref(pattern, null), '/posts')
      assert.equal(createHref(pattern, undefined), '/posts')
    })

    it('normalizes static pathname without leading slash', () => {
      assert.equal(createHref('posts'), '/posts')
    })

    describe('with dynamic segment', () => {
      it('works when provided', () => {
        assert.equal(createHref('/posts/:id', { id: '123' }), '/posts/123')
      })

      it('works with number params', () => {
        assert.equal(createHref('/posts/:id', { id: 123 }), '/posts/123')
      })

      it('throws when provided an empty string', () => {
        assert.throws(
          () => createHref('/posts/:id', { id: '' }),
          hrefError('invalid-pathname-variable'),
        )
      })

      it('rejects standalone dot segments', () => {
        let pattern = RoutePattern.parse('/posts/:id')
        assert.throws(() => createHref(pattern, { id: '.' }), {
          details: { type: 'invalid-pathname-variable', pattern, paramName: 'id', value: '.' },
        })
        assert.throws(
          () => createHref(pattern, { id: '..' }),
          hrefError('invalid-pathname-variable'),
        )
      })

      it('checks the complete segment when a pathname variable has a literal suffix', () => {
        assert.throws(
          () => createHref('/posts/:id.', { id: '.' }),
          hrefError('invalid-pathname-variable'),
        )
        assert.equal(createHref('/posts/:id.json', { id: '..' }), '/posts/%2E%2E.json')
      })

      it('rejects dot segments assembled from literal text and a variable', () => {
        let pattern = RoutePattern.parse('/posts/%2:id')
        assert.throws(() => createHref(pattern, { id: 'e' }), {
          details: { type: 'invalid-pathname-variable', pattern, paramName: 'id', value: 'e' },
        })
      })

      it('accounts for whitespace removed by the URL parser', () => {
        assert.throws(
          () => createHref('/posts/\t:id', { id: '.' }),
          hrefError('invalid-pathname-variable'),
        )
        assert.throws(
          () => createHref('/posts/:id. ', { id: '.' }),
          hrefError('invalid-pathname-variable'),
        )
        assert.equal(createHref('/posts/:id. ?page', { id: '.' }), '/posts/%2E. ?page=')
      })

      it('ignores extra params', () => {
        assert.equal(createHref('/posts/:id', { id: '123', page: '2', sort: 'desc' }), '/posts/123')
      })

      it('throws when missing', () => {
        let pattern = '/posts/:id' as const
        // @ts-expect-error - missing required param
        assert.throws(() => createHref(pattern), hrefError('missing-params'))
      })

      it('throws when params is null (required params)', () => {
        let pattern = '/posts/:id' as const
        // @ts-expect-error - null not allowed when required params
        assert.throws(() => createHref(pattern, null), hrefError('missing-params'))
      })

      it('throws when params is undefined (required params)', () => {
        let pattern = '/posts/:id' as const
        // @ts-expect-error - undefined not allowed when required params
        assert.throws(() => createHref(pattern, undefined), hrefError('missing-params'))
      })
    })

    it('supports multiple dynamic segments', () => {
      assert.equal(
        createHref('/users/:userId/posts/:postId', { userId: '42', postId: '123' }),
        '/users/42/posts/123',
      )
    })

    it('supports named wildcard', () => {
      assert.equal(createHref('/files/*path', { path: 'docs/readme.md' }), '/files/docs/readme.md')
      assert.equal(
        createHref('images/*path.png', { path: 'images/hero' }),
        '/images/images/hero.png',
      )
    })

    it('supports wildcard with number param', () => {
      assert.equal(createHref('/files/*path', { path: 123 }), '/files/123')
    })

    it('supports wildcard with empty string param', () => {
      assert.equal(createHref('/files/*path', { path: '' }), '/files/')
    })

    it('normalizes a leading wildcard slash on the current origin', () => {
      let pattern = '/*path' as const
      let href = createHref(pattern, { path: '/files/readme.md' })
      let url = new URL(href, 'https://example.com/current/page')

      assert.equal(url.origin, 'https://example.com')
      assert.equal(url.pathname, '/files/readme.md')
      assert.equal(href, '/files/readme.md')
      assert.deepEqual(createMatcher(pattern).match(url)?.params, { path: 'files/readme.md' })
    })

    it('normalizes repeated leading wildcard slashes on the current origin', () => {
      let pattern = '/*path' as const
      let href = createHref(pattern, { path: '//files/readme.md' })
      let url = new URL(href, 'https://example.com/current/page')

      assert.equal(url.origin, 'https://example.com')
      assert.equal(url.pathname, '/files/readme.md')
      assert.equal(href, '/files/readme.md')
      assert.deepEqual(createMatcher(pattern).match(url)?.params, { path: 'files/readme.md' })
    })

    it('preserves internal wildcard slashes when normalizing the pathname', () => {
      assert.equal(
        createHref('/files/*path', { path: '/docs//readme.md/' }),
        '/files//docs//readme.md/',
      )
      assert.equal(
        createHref('https://example.com/*path', { path: '//docs//readme.md/' }),
        'https://example.com/docs//readme.md/',
      )
    })

    it('normalizes slash-only wildcard paths to the root pathname', () => {
      assert.equal(createHref('/*path', { path: '///' }), '/')
      assert.equal(createHref('https://example.com/*path', { path: '///' }), 'https://example.com/')
    })

    it('rejects parent segments in pathname wildcards', () => {
      assert.throws(() => createHref('/files/*path', { path: '../../admin' }), {
        details: { type: 'invalid-pathname-wildcard', value: '../../admin', segment: '..' },
      })
      assert.throws(() => createHref('/files/*path', { path: 'docs/../readme.md' }), {
        details: { type: 'invalid-pathname-wildcard', value: 'docs/../readme.md', segment: '..' },
      })
      assert.throws(() => createHref('/files/*path', { path: 'docs/..' }), {
        details: { type: 'invalid-pathname-wildcard', value: 'docs/..', segment: '..' },
      })
    })

    it('rejects current-directory segments in pathname wildcards', () => {
      assert.throws(() => createHref('/files/*path', { path: '.' }), {
        details: { type: 'invalid-pathname-wildcard', value: '.', segment: '.' },
      })
      assert.throws(() => createHref('/files/*path', { path: 'docs/./readme.md' }), {
        details: { type: 'invalid-pathname-wildcard', value: 'docs/./readme.md', segment: '.' },
      })
    })

    it('rejects dot segments in optional wildcards and relative hrefs', () => {
      assert.throws(() => createHref('/files(/*path)', { path: '../readme.md' }), {
        details: { type: 'invalid-pathname-wildcard', value: '../readme.md', segment: '..' },
      })
      assert.throws(
        () =>
          createHref(
            '/files/*path',
            { path: '../readme.md' },
            {
              baseURL: 'https://example.com/files/current',
            },
          ),
        { details: { type: 'invalid-pathname-wildcard', value: '../readme.md', segment: '..' } },
      )
    })

    it('round trips dotted filenames and encoded text in pathname wildcards', () => {
      let pattern = '/files/*path' as const
      let path = '.hidden/.../readme..md/%2e%2e/%2F/\\draft\n'
      let href = createHref(pattern, { path })
      let url = new URL(href, 'https://example.com/current')

      assert.equal(href, '/files/.hidden/.../readme..md/%252e%252e/%252F/%5Cdraft%0A')
      assert.equal(url.pathname, href)
      assert.deepEqual(createMatcher(pattern).match(url)?.params, { path })
    })

    it('throws for unnamed wildcard', () => {
      let pattern = '/files/*' as const
      // @ts-expect-error - nameless wildcard
      assert.throws(() => createHref(pattern), hrefError('nameless-wildcard'))
    })

    it('supports repeated params', () => {
      assert.equal(
        createHref('/:lang/users/:userId/:lang/posts/:postId', {
          lang: 'en',
          userId: '42',
          postId: '123',
        }),
        '/en/users/42/en/posts/123',
      )
    })

    it('encodes dots in variables so they remain capture data', () => {
      assert.equal(createHref('/users/:id', { id: 'a.b' }), '/users/a%2Eb')
    })

    it('uses one value for every repeated capture name', () => {
      assert.equal(createHref('/:id/:id', { id: 'same' }), '/same/same')
    })

    it('encodes structural URL chars including `/` for variables', () => {
      assert.equal(
        createHref('/posts/:slug', { slug: 'hello/world?draft=true#preview' }),
        '/posts/hello%2Fworld%3Fdraft%3Dtrue%23preview',
      )
    })

    it('encodes wildcard segments with encodeURIComponent semantics', () => {
      assert.equal(
        createHref('/files/*path', { path: 'docs/@remix-run/ui?raw#v1' }),
        '/files/docs/%40remix-run/ui%3Fraw%23v1',
      )
    })

    it('encodes pathname params with encodeURIComponent semantics', () => {
      assert.equal(createHref('/posts/:slug', { slug: 'hello world' }), '/posts/hello%20world')
      assert.equal(
        createHref('/files/*path', { path: 'docs/hello world' }),
        '/files/docs/hello%20world',
      )
    })
  })

  describe('pattern with optionals', () => {
    it('validates dot segments only in optional groups that are included', () => {
      let pattern = 'https://example.com/posts(/:id/:view)'
      let options = { baseURL: 'https://example.com/' }
      assert.equal(createHref(pattern, { id: '..' }, options), 'posts')
      assert.throws(
        () => createHref(pattern, { id: '..', view: 'preview' }, options),
        hrefError('invalid-pathname-variable'),
      )
    })

    it('discards variable positions from omitted optional groups', () => {
      assert.equal(createHref('/posts(/:id/:view)/..', { id: '..' }), '/posts/..')

      let pattern = RoutePattern.parse('/posts(/:id/:view)/:slug')
      assert.throws(() => createHref(pattern, { id: '..', slug: '.' }), {
        details: {
          type: 'invalid-pathname-variable',
          pattern,
          paramName: 'slug',
          value: '.',
        },
      })
    })

    it('includes optional with static content', () => {
      assert.equal(createHref('/posts(/edit)'), '/posts/edit')
      assert.equal(createHref('products(.md)'), '/products.md')
    })

    it('includes optional with variable when provided', () => {
      assert.equal(createHref('/posts(/:id)', { id: '123' }), '/posts/123')
    })

    it('omits optional with variable when omitted', () => {
      let pattern = '/posts(/:id)' as const
      assert.equal(createHref(pattern), '/posts')
      assert.equal(createHref(pattern, {}), '/posts')
      assert.equal(createHref(pattern, null), '/posts')
      assert.equal(createHref(pattern, undefined), '/posts')
      assert.equal(createHref(pattern, { id: null }), '/posts')
    })

    it('omits optional joins without creating double slashes', () => {
      let pattern = joinPatterns('a/(:id)', 'c')

      assert.equal(createHref(pattern), '/a/c')
      assert.equal(createHref(pattern, { id: 'b' }), '/a/b/c')
    })

    it('throws for empty optional variable when provided', () => {
      assert.throws(
        () => createHref('/posts(/:id)', { id: '' }),
        hrefError('invalid-pathname-variable'),
      )
    })

    it('includes optional with wildcard when provided', () => {
      assert.equal(
        createHref('/files(/*path)', { path: 'docs/readme.md' }),
        '/files/docs/readme.md',
      )
    })

    it('omits optional with wildcard when omitted', () => {
      let pattern = '/files(/*path)' as const
      assert.equal(createHref(pattern), '/files')
      assert.equal(createHref(pattern, {}), '/files')
      assert.equal(createHref(pattern, null), '/files')
      assert.equal(createHref(pattern, undefined), '/files')
      assert.equal(createHref(pattern, { path: null }), '/files')
    })

    it('omits optional with nameless wildcard', () => {
      let pattern = '/files(/*)' as const
      assert.equal(createHref(pattern), '/files')
      assert.equal(createHref(pattern, {}), '/files')
      assert.equal(createHref(pattern, null), '/files')
      assert.equal(createHref(pattern, undefined), '/files')
    })

    describe('with nested optionals', () => {
      it('includes all when all provided', () => {
        assert.equal(
          createHref('/blog/:year(/:month(/:day))', {
            year: '2024',
            month: '01',
            day: '15',
          }),
          '/blog/2024/01/15',
        )
      })

      it('includes only outer when inner omitted', () => {
        assert.equal(
          createHref('/blog/:year(/:month(/:day))', { year: '2024', month: '01' }),
          '/blog/2024/01',
        )
      })

      it('omits both when only inner provided', () => {
        assert.equal(
          createHref('/blog/:year(/:month(/:day))', { year: '2024', day: '15' }),
          '/blog/2024',
        )
      })

      it('omits nested optionals when outer variable is null', () => {
        assert.equal(
          createHref('/blog/:year(/:month(/:day))', {
            year: '2024',
            month: null,
            day: '15',
          }),
          '/blog/2024',
        )
      })

      it('omits both when neither provided', () => {
        assert.equal(createHref('/blog/:year(/:month(/:day))', { year: '2024' }), '/blog/2024')
      })
    })

    describe('with multiple optionals', () => {
      it('includes both when both provided', () => {
        assert.equal(
          createHref('/posts(/id/:id)(/action/:action)', { id: '123', action: 'edit' }),
          '/posts/id/123/action/edit',
        )
      })

      it('includes only first when second omitted', () => {
        assert.equal(createHref('/posts(/id/:id)(/action/:action)', { id: '123' }), '/posts/id/123')
      })

      it('includes only second when first omitted', () => {
        assert.equal(
          createHref('/posts(/id/:id)(/action/:action)', { action: 'edit' }),
          '/posts/action/edit',
        )
      })

      it('omits both when neither provided', () => {
        assert.equal(createHref('/posts(/id/:id)(/action/:action)'), '/posts')
      })
    })

    it('normalizes to slash when entire pattern is omitted optional', () => {
      assert.equal(createHref('(/locale/:locale)(/page/:page)'), '/')
    })
  })

  describe('search params', () => {
    it('works with no constraints', () => {
      assert.equal(
        createHref('/posts', undefined, {
          searchParams: { category: ['books', 'electronics'], page: 2, empty: null },
        }),
        '/posts?category=books&category=electronics&page=2',
      )
    })

    it('accepts URLSearchParams without losing duplicate order or mutating it', () => {
      let searchParams = new URLSearchParams([
        ['tag', 'featured'],
        ['tag', 'popular'],
      ])

      assert.equal(
        createHref('/posts?sort=recent', undefined, { searchParams }),
        '/posts?tag=featured&tag=popular&sort=recent',
      )
      assert.equal(searchParams.toString(), 'tag=featured&tag=popular')
    })

    describe('with key-only constraint (?q)', () => {
      it('includes empty value without user param', () => {
        assert.equal(createHref('/posts?filter'), '/posts?filter=')
      })

      it('uses user param value', () => {
        assert.equal(
          createHref('/posts?filter', undefined, { searchParams: { filter: 'active' } }),
          '/posts?filter=active',
        )
      })

      it('keeps the key when user params are nullish or empty', () => {
        assert.equal(
          createHref('/posts?filter', undefined, { searchParams: { filter: undefined } }),
          '/posts?filter=',
        )
        assert.equal(
          createHref('/posts?filter', undefined, { searchParams: { filter: null } }),
          '/posts?filter=',
        )
        assert.equal(
          createHref('/posts?filter', undefined, { searchParams: { filter: [] } }),
          '/posts?filter=',
        )
        assert.equal(
          createHref('/posts?filter', undefined, {
            searchParams: { filter: [null, undefined] },
          }),
          '/posts?filter=',
        )
      })
    })

    describe('with specific-value constraint (?q=foo)', () => {
      it('uses pattern value only', () => {
        assert.equal(createHref('/posts?sort=asc'), '/posts?sort=asc')
      })

      it('preserves pattern search when only path params passed', () => {
        assert.equal(createHref('products?sort=asc&limit'), '/products?sort=asc&limit=')
        assert.equal(
          createHref('products/:id?sort=asc&limit', { id: '1' }),
          '/products/1?sort=asc&limit=',
        )
      })

      it('prepends user params', () => {
        assert.equal(
          createHref('/posts?sort=asc', undefined, { searchParams: { sort: 'desc' } }),
          '/posts?sort=desc&sort=asc',
        )
      })

      it('deduplicates when user matches pattern', () => {
        assert.equal(
          createHref('/posts?tag=featured', undefined, {
            searchParams: { tag: 'featured' },
          }),
          '/posts?tag=featured',
        )
      })

      it('deduplicates when user matches one of multiple pattern values', () => {
        assert.equal(
          createHref('/posts?tag=featured&tag=popular', undefined, {
            searchParams: { tag: 'featured' },
          }),
          '/posts?tag=featured&tag=popular',
        )
      })

      it('handles array values', () => {
        assert.equal(
          createHref('/posts?tag=featured&tag=popular', undefined, {
            searchParams: { tag: ['tutorial', 'beginner'] },
          }),
          '/posts?tag=tutorial&tag=beginner&tag=featured&tag=popular',
        )
      })
    })

    it('supports additional user params', () => {
      assert.equal(
        createHref('/posts?sort=asc', undefined, { searchParams: { page: '2' } }),
        '/posts?page=2&sort=asc',
      )
    })
  })

  describe('base URL', () => {
    it('requires a base URL that can resolve same-origin targets', () => {
      assert.throws(
        () => createHref('/users', undefined, { baseURL: '/admin/settings' }),
        TypeError,
      )
      assert.throws(
        () => createHref('/users', undefined, { baseURL: 'mailto:user@example.com' }),
        TypeError,
      )
      assert.equal(
        createHref('https://example.com/users', undefined, {
          baseURL: 'mailto:user@example.com',
        }),
        'https://example.com/users',
      )
    })

    it('returns path-relative hrefs for same-origin targets', () => {
      assert.equal(
        createHref(
          '/users/:id',
          { id: '123' },
          {
            baseURL: 'https://example.com/admin/settings',
          },
        ),
        '../users/123',
      )
      assert.equal(
        createHref(
          '/admin/users/:id',
          { id: '123' },
          {
            baseURL: new URL('https://example.com/admin/settings'),
          },
        ),
        'users/123',
      )
      assert.equal(
        createHref('/admin/', undefined, { baseURL: 'https://example.com/admin/settings' }),
        './',
      )
      assert.equal(
        createHref('/', undefined, { baseURL: 'https://example.com/admin/settings' }),
        '../',
      )
    })

    it('keeps the current-directory reference for a variable route', () => {
      assert.equal(
        createHref('/users/:id/', { id: '2' }, { baseURL: 'https://example.com/users/2/edit' }),
        './',
      )
    })

    it('relativizes explicit same-origin patterns and keeps cross-origin targets absolute', () => {
      assert.equal(
        createHref(
          'https://example.com/users/:id',
          { id: '123' },
          {
            baseURL: 'https://example.com/admin/settings',
          },
        ),
        '../users/123',
      )
      assert.equal(
        createHref(
          'https://cdn.example.com/users/:id',
          { id: '123' },
          {
            baseURL: 'https://example.com/admin/settings',
          },
        ),
        'https://cdn.example.com/users/123',
      )
    })

    it('uses ./ when the first relative path segment could be parsed as a scheme', () => {
      assert.equal(
        createHref('/docs\\:latest', undefined, {
          baseURL: 'https://example.com/current',
        }),
        './docs:latest',
      )
    })

    it('checks whitespace at the start of a relative reference', () => {
      let baseURL = 'https://example.com/posts/index'
      assert.throws(
        () => createHref('/posts/ :id', { id: '.' }, { baseURL }),
        hrefError('invalid-pathname-variable'),
      )
      assert.equal(createHref('/posts/ :id', { id: '.' }), '/posts/ %2E')
    })

    it('uses the base protocol to determine pathname separators', () => {
      let pattern = String.raw`/posts/name\\:id`
      assert.throws(
        () => createHref(pattern, { id: '.' }, { baseURL: 'https://example.com/' }),
        hrefError('invalid-pathname-variable'),
      )
      assert.equal(
        createHref(pattern, { id: '.' }, { baseURL: 'custom://example.com/' }),
        String.raw`posts/name\%2E`,
      )
    })

    it('normalizes leading wildcard slashes before generating relative hrefs', () => {
      let baseURL = 'https://example.com/current'
      let slashHref = createHref('/*path', { path: '//files' }, { baseURL })

      assert.equal(slashHref, 'files')
      assert.equal(new URL(slashHref, baseURL).href, 'https://example.com/files')
      assert.equal(createHref('/*path', { path: '///' }, { baseURL }), './')
      assert.equal(
        createHref(
          'https://example.com/*path',
          { path: '//files' },
          {
            baseURL: 'https://example.com/admin/current',
          },
        ),
        '../files',
      )
      assert.equal(
        createHref('https://cdn.example.com/*path', { path: '//files' }, { baseURL }),
        'https://cdn.example.com/files',
      )
    })

    it('uses ./ when leading backslashes could be parsed as an authority', () => {
      let baseURL = 'https://example.com/current'
      let backslashHref = createHref('/\\\\\\\\host/path', undefined, { baseURL })

      assert.equal(backslashHref, './\\\\host/path')
      assert.equal(new URL(backslashHref, baseURL).href, 'https://example.com///host/path')
    })

    it('round trips params, search constraints, encoded delimiters, and trailing slashes', () => {
      let baseURL = 'https://example.com/admin/settings'
      let pattern = '/files/:name.:ext/?view=full' as const
      let href = createHref(pattern, { name: 'read/me.v1', ext: 'txt' }, { baseURL })

      assert.equal(href, '../files/read%2Fme%2Ev1.txt/?view=full')
      assert.deepEqual(createMatcher(pattern).match(href, { baseURL })?.params, {
        name: 'read/me.v1',
        ext: 'txt',
      })
    })
  })
})

describe('CreateHrefError', () => {
  describe('missing-hostname', () => {
    it('shows pattern', () => {
      let pattern = RoutePattern.parse('https://*:8080/api')
      let error = new CreateHrefError({ type: 'missing-hostname', pattern })
      assert.equal(
        error.toString(),
        dedent`
          CreateHrefError: pattern requires hostname

          Pattern: https://:8080/api
        `,
      )
    })
  })

  describe('missing-params', () => {
    it('shows missing param, pattern, and params', () => {
      let pattern = RoutePattern.parse('https://example.com/:collection/:id')
      let error = new CreateHrefError({
        type: 'missing-params',
        pattern,
        missingParams: ['collection', 'id'],
        params: {},
      })
      assert.equal(
        error.toString(),
        dedent`
          CreateHrefError: missing param(s): 'collection', 'id'

          Pattern: https://example.com/:collection/:id
          Params: {}
        `,
      )
    })

    it('reports all missing required params', () => {
      let pattern = String('/:a/:b')
      let params = {}
      assert.throws(
        () => createHref(pattern, params),
        (error: unknown) => {
          assert.ok(error instanceof CreateHrefError)
          assert.deepEqual(error.details, {
            type: 'missing-params',
            pattern: RoutePattern.parse('/:a/:b'),
            missingParams: ['a', 'b'],
            params,
          })
          return true
        },
      )
    })
  })

  describe('nameless-wildcard', () => {
    it('shows error message with pattern', () => {
      let pattern = RoutePattern.parse('https://example.com/api/*/users')
      let error = new CreateHrefError({ type: 'nameless-wildcard', pattern })
      assert.equal(
        error.toString(),
        dedent`
          CreateHrefError: pattern contains nameless wildcard

          Pattern: https://example.com/api/*/users
        `,
      )
    })
  })

  describe('invalid-pathname-variable', () => {
    it('shows param, pattern, and value for empty and dot-segment errors', () => {
      let pattern = RoutePattern.parse('/posts/:id')
      let emptyError = new CreateHrefError({
        type: 'invalid-pathname-variable',
        pattern,
        paramName: 'id',
        value: '',
      })
      assert.equal(
        emptyError.toString(),
        dedent`
          CreateHrefError: invalid pathname variable param: 'id' cannot be empty

          Pattern: /posts/:id
          Value: ""
        `,
      )

      let dotError = new CreateHrefError({
        type: 'invalid-pathname-variable',
        pattern,
        paramName: 'id',
        value: '..',
      })
      assert.equal(
        dotError.toString(),
        dedent`
          CreateHrefError: invalid pathname variable param: 'id' cannot produce a dot segment

          Pattern: /posts/:id
          Value: ".."
        `,
      )
    })
  })

  describe('invalid-pathname-wildcard', () => {
    it('shows value and dot segment', () => {
      let error = new CreateHrefError({
        type: 'invalid-pathname-wildcard',
        value: 'docs/../readme.md',
        segment: '..',
      })
      assert.equal(
        error.toString(),
        'CreateHrefError: invalid pathname wildcard param: "docs/../readme.md" contains dot segment ".."',
      )
    })
  })
})
