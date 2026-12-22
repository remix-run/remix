import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createHref, type CreateHrefErrorDetails } from '../href.ts'
import { joinPatterns } from '../join.ts'
import { createMatcher, type MatchParamMeta } from '../match.ts'
import {
  getRoutePatternCaptures,
  RoutePattern,
  type RoutePatternCapture,
  type RoutePatternJSON,
} from '../route-pattern.ts'

describe('RoutePattern', () => {
  it('exports public route pattern support types', () => {
    let pattern = RoutePattern.parse('https://example.com:8080/posts/:id?tab=comments')
    let captures: ReadonlyArray<RoutePatternCapture> = getRoutePatternCaptures(pattern)
    let json: RoutePatternJSON = pattern.toJSON()
    let match = createMatcher(pattern).match('https://example.com:8080/posts/123?tab=comments')
    let matchMeta: MatchParamMeta | undefined = match?.paramsMeta.pathname[0]
    let hrefError: CreateHrefErrorDetails = {
      type: 'missing-hostname',
      pattern: RoutePattern.parse('https://'),
    }

    assert.deepEqual(captures, [{ part: 'pathname', type: ':', name: 'id', optional: false }])
    assert.deepEqual(json, {
      protocol: 'https',
      hostname: 'example.com',
      port: '8080',
      pathname: 'posts/:id',
      search: 'tab=comments',
    })
    assert.equal(JSON.stringify(pattern), JSON.stringify(json))
    assert.deepEqual(matchMeta, { type: ':', name: 'id', value: '123', begin: 6, end: 9 })
    assert.equal(hrefError.type, 'missing-hostname')
  })

  it('normalizes source and toString', () => {
    let pattern = RoutePattern.parse('posts/:postId?filter')

    assert.equal(pattern.source, '/posts/:postId?filter=')
    assert.equal(pattern.toString(), '/posts/:postId?filter=')
  })

  it('creates patterns that are instances of RoutePattern', () => {
    let pattern = RoutePattern.parse('/posts/:postId')

    assert.ok(pattern instanceof RoutePattern)

    // @ts-expect-error - the constructor requires an internal parsed representation
    new RoutePattern({})
  })

  it('brands source generics nominally', () => {
    let posts = RoutePattern.parse('/posts/:postId')

    // @ts-expect-error - incompatible RoutePattern source
    let users: RoutePattern<'/users/:userId'> = posts

    assert.equal(users, posts)
  })

  it('exposes captures without exposing parsed tokens', () => {
    let pattern = RoutePattern.parse('https://:tenant.example.com/:collection(/*path)(.:ext)')

    assert.deepEqual(getRoutePatternCaptures(pattern), [
      { part: 'hostname', type: ':', name: 'tenant', optional: false },
      { part: 'pathname', type: ':', name: 'collection', optional: false },
      { part: 'pathname', type: '*', name: 'path', optional: true },
      { part: 'pathname', type: ':', name: 'ext', optional: true },
    ])
  })

  it('exposes unnamed wildcards in captures', () => {
    let pattern = RoutePattern.parse('/files/*')

    assert.deepEqual(getRoutePatternCaptures(pattern), [
      { part: 'pathname', type: '*', name: '*', optional: false },
    ])
  })

  it('infers createHref params from parsed patterns', () => {
    let pattern = RoutePattern.parse('/posts/:postId')

    assert.equal(createHref(pattern, { postId: '123' }), '/posts/123')

    // @ts-expect-error - params come from the parsed pattern source
    assert.throws(() => createHref(pattern, { userId: '123' }))
  })

  it('infers matcher params from parsed patterns', () => {
    let pattern = RoutePattern.parse('/posts/:postId')
    let matcher = createMatcher(pattern)
    let match = matcher.match('https://remix.run/posts/123')

    if (!match) throw new Error('Expected match')
    assert.equal(match.params.postId, '123')
  })

  it('infers joined params from parsed patterns', () => {
    let base = RoutePattern.parse('/orgs/:orgId')
    let next = RoutePattern.parse('/repos/:repoId')
    let joined = joinPatterns(base, next)

    assert.equal(joined.source, '/orgs/:orgId/repos/:repoId')
    assert.equal(
      createHref(joined, { orgId: 'remix-run', repoId: 'remix' }),
      '/orgs/remix-run/repos/remix',
    )

    // @ts-expect-error - joined pattern requires both params
    assert.throws(() => createHref(joined, { orgId: 'remix-run' }))
  })
})
