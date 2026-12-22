import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { CacheControl } from './cache-control.ts'

describe('CacheControl', () => {
  it('initializes with an empty string', () => {
    let header = new CacheControl('')
    assert.equal(header.maxAge, undefined)
    assert.equal(header.public, undefined)
    assert.equal(`${header}`, '')
  })

  it('initializes with a string', () => {
    let header = new CacheControl('public, max-age=3600, s-maxage=3600')
    assert.equal(header.maxAge, 3600)
    assert.equal(header.sMaxage, 3600)
    assert.equal(header.public, true)
  })

  it('parses all numeric directives', () => {
    let header = new CacheControl(
      'max-age=3600, max-stale=7200, min-fresh=1800, s-maxage=600, stale-while-revalidate=60, stale-if-error=120',
    )
    assert.equal(header.maxAge, 3600)
    assert.equal(header.maxStale, 7200)
    assert.equal(header.minFresh, 1800)
    assert.equal(header.sMaxage, 600)
    assert.equal(header.staleWhileRevalidate, 60)
    assert.equal(header.staleIfError, 120)
  })

  it('serializes all numeric directives', () => {
    let header = new CacheControl({
      maxAge: 3600,
      maxStale: 7200,
      minFresh: 1800,
      sMaxage: 600,
      staleWhileRevalidate: 60,
      staleIfError: 120,
    })
    assert.equal(
      header.toString(),
      'max-age=3600, s-maxage=600, stale-while-revalidate=60, stale-if-error=120, max-stale=7200, min-fresh=1800',
    )
  })

  it('parses all boolean directives', () => {
    let header = new CacheControl(
      'public, private, no-cache, no-store, no-transform, only-if-cached, must-revalidate, proxy-revalidate, must-understand, immutable',
    )
    assert.equal(header.public, true)
    assert.equal(header.private, true)
    assert.equal(header.noCache, true)
    assert.equal(header.noStore, true)
    assert.equal(header.noTransform, true)
    assert.equal(header.onlyIfCached, true)
    assert.equal(header.mustRevalidate, true)
    assert.equal(header.proxyRevalidate, true)
    assert.equal(header.mustUnderstand, true)
    assert.equal(header.immutable, true)
  })

  it('serializes all boolean directives', () => {
    let header = new CacheControl({
      public: true,
      private: true,
      noCache: true,
      noStore: true,
      noTransform: true,
      onlyIfCached: true,
      mustRevalidate: true,
      proxyRevalidate: true,
      mustUnderstand: true,
      immutable: true,
    })
    assert.equal(
      header.toString(),
      'public, private, no-cache, no-store, no-transform, only-if-cached, must-revalidate, proxy-revalidate, must-understand, immutable',
    )
  })

  it('initializes with an object', () => {
    let header = new CacheControl({ public: true, maxAge: 3600, sMaxage: 3600 })
    assert.equal(header.maxAge, 3600)
    assert.equal(header.sMaxage, 3600)
    assert.equal(header.public, true)
  })

  it('initializes with another CacheControl', () => {
    let header = new CacheControl(new CacheControl('public, max-age=3600, s-maxage=3600'))
    assert.equal(header.maxAge, 3600)
    assert.equal(header.sMaxage, 3600)
    assert.equal(header.public, true)
  })

  it('handles whitespace in initial value', () => {
    let header = new CacheControl(' public , max-age = 3600, s-maxage=3600 ')
    assert.equal(header.maxAge, 3600)
    assert.equal(header.sMaxage, 3600)
    assert.equal(header.public, true)
  })

  it('sets and gets attributes', () => {
    let header = new CacheControl('')
    header.maxAge = 3600
    header.sMaxage = 3600
    header.public = true
    assert.equal(header.maxAge, 3600)
    assert.equal(header.sMaxage, 3600)
    assert.equal(header.public, true)
  })

  it('converts to a string properly', () => {
    let header = new CacheControl('public, max-age=3600, s-maxage=3600')
    assert.equal(header.toString(), 'public, max-age=3600, s-maxage=3600')
  })

  it('sets numerical values to 0 instead of omitting them', () => {
    let header = new CacheControl()
    header.maxAge = 0
    assert.equal(header.toString(), 'max-age=0')
  })
})

describe('CacheControl.from', () => {
  it('parses a string value', () => {
    let result = CacheControl.from('max-age=3600, public')
    assert.ok(result instanceof CacheControl)
    assert.equal(result.maxAge, 3600)
    assert.equal(result.public, true)
  })

  it('parses directive names case-insensitively', () => {
    let result = CacheControl.from('PUBLIC, Max-Age=60, No-Store')
    assert.equal(result.public, true)
    assert.equal(result.maxAge, 60)
    assert.equal(result.noStore, true)
    assert.equal(result.toString(), 'public, max-age=60, no-store')
  })

  it('accepts init object', () => {
    let result = CacheControl.from({ maxAge: 3600, public: true })
    assert.ok(result instanceof CacheControl)
    assert.equal(result.maxAge, 3600)
    assert.equal(result.public, true)
  })

  it('returns empty instance for null', () => {
    let result = CacheControl.from(null)
    assert.ok(result instanceof CacheControl)
    assert.equal(result.toString(), '')
  })

  it('ignores missing, empty, or non-integer numeric directive values', () => {
    let invalid = CacheControl.from(
      'public, max-age=abc, s-maxage=-1, min-fresh=1.5, stale-while-revalidate=NaN',
    )
    assert.equal(invalid.public, true)
    assert.equal(invalid.maxAge, undefined)
    assert.equal(invalid.sMaxage, undefined)
    assert.equal(invalid.minFresh, undefined)
    assert.equal(invalid.staleWhileRevalidate, undefined)
    assert.equal(invalid.toString(), 'public')

    let empty = CacheControl.from('public, max-age=, stale-if-error=')
    assert.equal(empty.public, true)
    assert.equal(empty.maxAge, undefined)
    assert.equal(empty.staleIfError, undefined)
    assert.equal(empty.toString(), 'public')

    let missing = CacheControl.from('public, max-age, max-stale')
    assert.equal(missing.public, true)
    assert.equal(missing.maxAge, undefined)
    assert.equal(missing.maxStale, undefined)
    assert.equal(missing.toString(), 'public')

    let zero = CacheControl.from('max-age=0')
    assert.equal(zero.maxAge, 0)
    assert.equal(zero.toString(), 'max-age=0')
  })
})
