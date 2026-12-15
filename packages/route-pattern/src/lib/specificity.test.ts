import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createMultiMatcher } from './match.ts'
import type { Match } from './match/types.ts'
import * as Specificity from './specificity.ts'

describe('specificity', () => {
  describe('compare', () => {
    function matchPattern(pattern: string, url: URL): Match | null {
      let matcher = createMultiMatcher()
      matcher.add(pattern, null)
      return matcher.match(url)
    }

    function assertCompare(patterns: [string, string], url: URL | string, expected: -1 | 0 | 1) {
      let parsed = typeof url === 'string' ? new URL(url) : url
      let matchA = matchPattern(patterns[0], parsed)
      let matchB = matchPattern(patterns[1], parsed)

      assert.notEqual(matchA, null, `Pattern A "${patterns[0]}" should match URL "${parsed}"`)
      assert.notEqual(matchB, null, `Pattern B "${patterns[1]}" should match URL "${parsed}"`)

      assert.equal(Specificity.compare(matchA!, matchB!), expected)
      assert.equal(Specificity.compare(matchB!, matchA!), expected === 0 ? 0 : -expected)
    }

    describe('protocol and port', () => {
      it('ranks explicit protocol higher than http(s) and omitted protocol', () => {
        assertCompare(['https://example.com', 'http(s)://example.com'], 'https://example.com', 1)
        assertCompare(['https://example.com', '://example.com'], 'https://example.com', 1)
        assertCompare(['http(s)://example.com', '://example.com'], 'https://example.com', 0)
      })

      it('ranks explicit port higher than omitted port', () => {
        assertCompare(['http://example.com:80', 'http://example.com'], 'http://example.com', 1)
      })

      it('ranks protocol over port and port over hostname', () => {
        assertCompare(
          ['http://:sub.example.com', '://api.example.com:80'],
          'http://api.example.com',
          1,
        )
        assertCompare(
          ['http://:sub.example.com:80', 'http://api.example.com'],
          'http://api.example.com',
          1,
        )
      })
    })

    describe('hostname', () => {
      it('ranks static higher than variable', () => {
        assertCompare(['https://example.com', 'https://:subdomain.com'], 'https://example.com', 1)
      })

      it('ranks variable higher than wildcard', () => {
        assertCompare(['https://:subdomain.com', 'https://*.com'], 'https://example.com', 1)
      })

      it('ties when variables have same range', () => {
        assertCompare(['https://:subdomain.com', 'https://:other.com'], 'https://example.com', 0)
      })

      it('ties when wildcards have same range', () => {
        assertCompare(['https://*.com', 'https://*.com'], 'https://example.com', 0)
      })

      it('ranks variable with prefix/suffix higher than bare variable', () => {
        assertCompare(['https://e:sub.com', 'https://:subdomain.com'], 'https://example.com', 1)
      })

      it('ranks wildcard with prefix/suffix higher than bare wildcard', () => {
        assertCompare(['https://e*.com', 'https://*.com'], 'https://example.com', 1)
      })

      it('breaks tie on variables and wildcards by subsequent characters', () => {
        assertCompare(
          ['https://a*.cd.:ef.*.com', 'https://*.cd.:ef.*.com'],
          'https://ab.cd.ef.gh.com',
          1,
        )
      })

      it('ranks segments right-to-left but chars within segments left-to-right', () => {
        assertCompare(['https://a.*b-c.d', 'https://a.b-*c.d'], 'https://a.b-xxx.yyy-c.d', 1)
      })

      it('ranks back-to-back wildcards with static content higher', () => {
        assertCompare(['https://*-*.com', 'https://*.com'], 'https://ab-cd.com', 1)
      })

      it('ignores zero-length wildcard captures following another capture in the same label', () => {
        assertCompare(['https://:sub*tail.com', 'https://:sub.com'], 'https://api.com', 0)
      })
    })

    describe('pathname', () => {
      it('ranks static higher than variable', () => {
        assertCompare(
          ['https://example.com/posts/123', 'https://example.com/posts/:id'],
          'https://example.com/posts/123',
          1,
        )
      })

      it('ranks variable higher than wildcard', () => {
        assertCompare(
          ['https://example.com/posts/:id', 'https://example.com/posts/*'],
          'https://example.com/posts/123',
          1,
        )
      })

      it('ties when variables have same range', () => {
        assertCompare(
          ['https://example.com/posts/:id', 'https://example.com/posts/:other'],
          'https://example.com/posts/123',
          0,
        )
      })

      it('ties when wildcards have same range', () => {
        assertCompare(
          ['https://example.com/posts/*', 'https://example.com/posts/*'],
          'https://example.com/posts/123',
          0,
        )
      })

      it('ranks variable with prefix/suffix higher than bare variable', () => {
        assertCompare(
          ['https://example.com/posts-:id', 'https://example.com/:segment'],
          'https://example.com/posts-123',
          1,
        )
      })

      it('ranks wildcard with prefix/suffix higher than bare wildcard', () => {
        assertCompare(
          ['https://example.com/p*', 'https://example.com/*/:id'],
          'https://example.com/posts/123',
          1,
        )
      })

      it('breaks tie on variables and wildcards by subsequent characters', () => {
        assertCompare(
          ['https://example.com/*/123/:id/7*', 'https://example.com/*/123/:id/*'],
          'https://example.com/posts/123/456/789',
          1,
        )
      })

      it('ranks back-to-back variables with static content higher', () => {
        assertCompare(
          ['https://example.com/:a/:b', 'https://example.com/*'],
          'https://example.com/posts/123',
          1,
        )
      })

      it('ranks back-to-back wildcards with static content higher', () => {
        assertCompare(
          ['https://example.com/*/*', 'https://example.com/*'],
          'https://example.com/posts/123',
          1,
        )
      })
    })

    describe('search', () => {
      it('ranks exact value higher than any value', () => {
        assertCompare(
          ['https://example.com/posts?q=hello', 'https://example.com/posts?q'],
          'https://example.com/posts?q=hello',
          1,
        )
      })

      it('ranks ?q and ?q= equally', () => {
        assertCompare(
          ['https://example.com/posts?q=', 'https://example.com/posts?q'],
          'https://example.com/posts?q=hello',
          0,
        )
      })

      it('ranks more constraints higher', () => {
        assertCompare(
          ['https://example.com/posts?q=&a=', 'https://example.com/posts?q='],
          'https://example.com/posts?q=hello&a=1',
          1,
        )
      })

      it('ties on different keys with same count', () => {
        assertCompare(
          ['https://example.com/posts?q=', 'https://example.com/posts?a='],
          'https://example.com/posts?q=hello&a=1',
          0,
        )
      })

      it('ranks multiple exact values higher than single any value', () => {
        assertCompare(
          ['https://example.com/posts?q=hello&q=world', 'https://example.com/posts?q'],
          'https://example.com/posts?q=hello&q=world',
          1,
        )
      })

      it('ranks exact values higher than any values', () => {
        assertCompare(
          ['https://example.com/posts?q=hello&a=1', 'https://example.com/posts?q&a'],
          'https://example.com/posts?q=hello&a=1&b=2',
          1,
        )
      })
    })

    it('throws when comparing matches for different URLs', () => {
      let match1 = matchPattern('https://example.com/:path', new URL('https://example.com/foo'))
      let match2 = matchPattern('https://example.com/:path', new URL('https://example.com/bar'))

      assert.notEqual(match1, null)
      assert.notEqual(match2, null)

      assert.throws(
        () => Specificity.compare(match1!, match2!),
        /Cannot compare matches for different URLs/,
      )
    })
  })

  describe('predicates and sort comparators', () => {
    function matchPattern(pattern: string, url: URL): Match {
      let matcher = createMultiMatcher()
      matcher.add(pattern, null)
      let match = matcher.match(url)
      assert.notEqual(match, null)
      return match!
    }

    it('supports lessThan, greaterThan, and equal', () => {
      let url = new URL('https://example.com/posts/123')
      let staticMatch = matchPattern('https://example.com/posts/123', url)
      let varMatch = matchPattern('https://example.com/posts/:id', url)
      let otherVarMatch = matchPattern('https://example.com/posts/:slug', url)

      assert.equal(Specificity.greaterThan(staticMatch, varMatch), true)
      assert.equal(Specificity.greaterThan(varMatch, staticMatch), false)
      assert.equal(Specificity.lessThan(varMatch, staticMatch), true)
      assert.equal(Specificity.lessThan(staticMatch, varMatch), false)
      assert.equal(Specificity.equal(varMatch, otherVarMatch), true)
      assert.equal(Specificity.equal(staticMatch, varMatch), false)
    })

    it('sorts matches with ascending and descending comparators', () => {
      let url = new URL('https://example.com/posts/123')
      let wildcardMatch = matchPattern('https://example.com/posts/*', url)
      let varMatch = matchPattern('https://example.com/posts/:id', url)
      let staticMatch = matchPattern('https://example.com/posts/123', url)

      let asc = [staticMatch, wildcardMatch, varMatch].sort(Specificity.ascending)
      assert.deepEqual(
        asc.map((m) => m.pattern.source),
        [
          'https://example.com/posts/*',
          'https://example.com/posts/:id',
          'https://example.com/posts/123',
        ],
      )

      let desc = [wildcardMatch, varMatch, staticMatch].sort(Specificity.descending)
      assert.deepEqual(
        desc.map((m) => m.pattern.source),
        [
          'https://example.com/posts/123',
          'https://example.com/posts/:id',
          'https://example.com/posts/*',
        ],
      )
    })
  })
})
