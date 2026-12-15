import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import dedent from 'dedent'

import { ParseError, parsePart, parsePattern } from './parse.ts'
import { createRoutePattern, RoutePattern } from '../route-pattern.ts'
import type { RoutePatternParts, PartPattern } from '../route-pattern.ts'

describe('ParseError', () => {
  it('exposes type, source, and index properties', () => {
    let error = new ParseError('unmatched (', 'foo(bar', 3)
    assert.equal(error.type, 'unmatched (')
    assert.equal(error.source, 'foo(bar')
    assert.equal(error.index, 3)
  })

  it('underlines the error indices', () => {
    let error = new ParseError('unmatched (', 'api/(v:major', 4)
    assert.equal(
      error.toString(),
      dedent`
        ParseError: unmatched (

        api/(v:major
            ^
      `,
    )
  })
})

describe('parsePart', () => {
  function assertParse(source: string, expected: Omit<PartPattern, 'type'>) {
    assert.deepEqual(parsePart(source, { type: 'pathname' }), { ...expected, type: 'pathname' })
  }

  function assertParseError(source: string, type: ParseError['type'], index: number) {
    assert.throws(
      () => parsePart(source, { type: 'pathname' }),
      new ParseError(type, source, index),
    )
  }

  it('parses static text', () => {
    assertParse('abc', {
      tokens: [{ type: 'text', text: 'abc' }],
      optionals: new Map(),
    })
  })

  it('parses a variable', () => {
    assertParse(':abc', {
      tokens: [{ type: ':', name: 'abc' }],
      optionals: new Map(),
    })
    assertParse(':_hello_WORLD', {
      tokens: [{ type: ':', name: '_hello_WORLD' }],
      optionals: new Map(),
    })
    assertParse(':$_hello_WORLD$123$', {
      tokens: [{ type: ':', name: '$_hello_WORLD$123$' }],
      optionals: new Map(),
    })
  })

  it('parses a wildcard', () => {
    assertParse('*', {
      tokens: [{ type: '*', name: '*' }],
      optionals: new Map(),
    })
    assertParse('*abc', {
      tokens: [{ type: '*', name: 'abc' }],
      optionals: new Map(),
    })
    assertParse('*_hello_WORLD', {
      tokens: [{ type: '*', name: '_hello_WORLD' }],
      optionals: new Map(),
    })
    assertParse('*$_hello_WORLD$123$', {
      tokens: [{ type: '*', name: '$_hello_WORLD$123$' }],
      optionals: new Map(),
    })
  })

  it('parses an optional', () => {
    assertParse('aa(bb)cc', {
      tokens: [
        { type: 'text', text: 'aa' },
        { type: '(' },
        { type: 'text', text: 'bb' },
        { type: ')' },
        { type: 'text', text: 'cc' },
      ],
      optionals: new Map([[1, 3]]),
    })
    assertParse('(aa(bb)cc)', {
      tokens: [
        { type: '(' },
        { type: 'text', text: 'aa' },
        { type: '(' },
        { type: 'text', text: 'bb' },
        { type: ')' },
        { type: 'text', text: 'cc' },
        { type: ')' },
      ],
      optionals: new Map([
        [0, 6],
        [2, 4],
      ]),
    })
  })

  it('parses combinations of text, variables, wildcards, optionals', () => {
    assertParse('api/(v:major(.:minor)/)run', {
      tokens: [
        { type: 'text', text: 'api' },
        { type: 'separator' },
        { type: '(' },
        { type: 'text', text: 'v' },
        { type: ':', name: 'major' },
        { type: '(' },
        { type: 'text', text: '.' },
        { type: ':', name: 'minor' },
        { type: ')' },
        { type: 'separator' },
        { type: ')' },
        { type: 'text', text: 'run' },
      ],
      optionals: new Map([
        [2, 10],
        [5, 8],
      ]),
    })

    assertParse('*/node_modules/(*path/):package/dist/index.:ext', {
      tokens: [
        { type: '*', name: '*' },
        { type: 'separator' },
        { type: 'text', text: 'node_modules' },
        { type: 'separator' },
        { type: '(' },
        { type: '*', name: 'path' },
        { type: 'separator' },
        { type: ')' },
        { type: ':', name: 'package' },
        { type: 'separator' },
        { type: 'text', text: 'dist' },
        { type: 'separator' },
        { type: 'text', text: 'index.' },
        { type: ':', name: 'ext' },
      ],
      optionals: new Map([[4, 7]]),
    })
  })

  it('parses repeated param names', () => {
    assertParse(':id/:id', {
      tokens: [{ type: ':', name: 'id' }, { type: 'separator' }, { type: ':', name: 'id' }],
      optionals: new Map(),
    })
    assertParse('*id/*id', {
      tokens: [{ type: '*', name: 'id' }, { type: 'separator' }, { type: '*', name: 'id' }],
      optionals: new Map(),
    })
    assertParse('*/*', {
      tokens: [{ type: '*', name: '*' }, { type: 'separator' }, { type: '*', name: '*' }],
      optionals: new Map(),
    })
    assertParse(':a/*a/:b/*b/:b/*a/:a', {
      tokens: [
        { type: ':', name: 'a' },
        { type: 'separator' },
        { type: '*', name: 'a' },
        { type: 'separator' },
        { type: ':', name: 'b' },
        { type: 'separator' },
        { type: '*', name: 'b' },
        { type: 'separator' },
        { type: ':', name: 'b' },
        { type: 'separator' },
        { type: '*', name: 'a' },
        { type: 'separator' },
        { type: ':', name: 'a' },
      ],
      optionals: new Map(),
    })
  })

  it("throws 'unmatched ('", () => {
    assertParseError('(', 'unmatched (', 0)
    assertParseError('(()', 'unmatched (', 0)
    assertParseError('()(', 'unmatched (', 2)
  })

  it("throws 'unmatched )'", () => {
    assertParseError(')', 'unmatched )', 0)
    assertParseError(')()', 'unmatched )', 0)
    assertParseError('())', 'unmatched )', 2)
  })

  it("throws 'missing variable name'", () => {
    assertParseError(':', 'missing variable name', 0)
    assertParseError('a:', 'missing variable name', 1)
    assertParseError('(a:)', 'missing variable name', 2)
    assertParseError(':(a)', 'missing variable name', 0)
    assertParseError(':123', 'missing variable name', 0)
    assertParseError('::', 'missing variable name', 0)
  })

  it("throws 'dangling escape'", () => {
    assertParseError('\\', 'dangling escape', 0)
  })

  it('uses / as separator for pathname type', () => {
    assert.deepEqual(parsePart('a/b/c', { type: 'pathname' }), {
      type: 'pathname',
      tokens: [
        { type: 'text', text: 'a' },
        { type: 'separator' },
        { type: 'text', text: 'b' },
        { type: 'separator' },
        { type: 'text', text: 'c' },
      ],
      optionals: new Map(),
    })
  })

  it('uses . as separator for hostname type', () => {
    assert.deepEqual(parsePart('a.b.c', { type: 'hostname' }), {
      type: 'hostname',
      tokens: [
        { type: 'text', text: 'a' },
        { type: 'separator' },
        { type: 'text', text: 'b' },
        { type: 'separator' },
        { type: 'text', text: 'c' },
      ],
      optionals: new Map(),
    })
  })
})

describe('RoutePattern', () => {
  it('is returned by parsePattern', () => {
    assert.equal(parsePattern('/posts/:id') instanceof RoutePattern, true)
  })

  it('derives source from parsed parts', () => {
    let pattern = createRoutePattern({
      protocol: null,
      hostname: null,
      port: null,
      pathname: parsePart('posts/:id', { type: 'pathname' }),
      search: new Map(),
    })

    assert.equal(pattern.source, '/posts/:id')
    assert.equal(pattern.toString(), '/posts/:id')
  })

  it('accepts repeated capture names', () => {
    assert.doesNotThrow(() => RoutePattern.parse('://:id.example.com/:id/:id'))
  })

  it('rejects adjacent wildcards', () => {
    assert.throws(
      () => RoutePattern.parse('/*left*right'),
      new ParseError('adjacent wildcards', '/*left*right', 6),
    )
  })

  it('rejects wildcards that become adjacent when an optional is omitted', () => {
    assert.throws(
      () => RoutePattern.parse('/*left(/middle)*right'),
      new ParseError('adjacent wildcards', '/*left(/middle)*right', 15),
    )
  })

  it('rejects params followed by non-delimiter text', () => {
    assert.throws(
      () => RoutePattern.parse('/:year-:month'),
      new ParseError('invalid param delimiter', '/:year-:month', 6),
    )
  })

  it('rejects params followed by non-delimiter text after an optional', () => {
    assert.throws(
      () => RoutePattern.parse('/:id(/details)-suffix'),
      new ParseError('invalid param delimiter', '/:id(/details)-suffix', 14),
    )
  })

  it('rejects params followed by non-delimiter text after a nested optional', () => {
    assert.throws(
      () => parsePattern('/:id((/details)-suffix)'),
      new ParseError('invalid param delimiter', '/:id((/details)-suffix)', 15),
    )
  })

  it('rejects empty optional groups', () => {
    assert.throws(
      () => RoutePattern.parse('/users()'),
      new ParseError('empty optional', '/users()', 6),
    )
  })

  it('rejects optional branches with ambiguous capture schemas', () => {
    assert.throws(
      () => RoutePattern.parse('/users(/:id)(/:slug)'),
      new ParseError('ambiguous optional captures', '/users(/:id)(/:slug)', 12),
    )
  })
})

describe('parsePattern', () => {
  function assertParse(
    source: string,
    expected: {
      protocol?: RoutePatternParts['protocol']
      hostname?: string
      port?: string
      pathname?: string
      search?: Record<string, Array<string>>
    },
  ) {
    let pattern = parsePattern(source)
    let expectedSearch = new Map<string, Set<string>>()
    if (expected.search) {
      for (let name in expected.search) {
        let value = expected.search[name]
        expectedSearch.set(name, value.length === 0 ? new Set() : new Set(value))
      }
    }
    assert.deepEqual(pattern._parts, {
      protocol: expected.protocol ?? null,
      hostname: expected.hostname ? parsePart(expected.hostname, { type: 'hostname' }) : null,
      port: expected.port ?? null,
      pathname: parsePart(expected.pathname ?? '', { type: 'pathname' }),
      search: expectedSearch,
    })
  }

  it('parses protocol', () => {
    assert.equal(parsePattern('http://')._parts.protocol, 'http')
    assert.equal(parsePattern('https://')._parts.protocol, 'https')
    assert.equal(parsePattern('http(s)://')._parts.protocol, 'http(s)')
  })

  it('parses hostname', () => {
    assertParse('://example.com', { hostname: 'example.com' })
  })

  it('parses port', () => {
    assertParse('://example.com:8000', { hostname: 'example.com', port: '8000' })
  })

  it('parses pathname', () => {
    assertParse('products/:id', { pathname: 'products/:id' })
  })

  it('parses search', () => {
    assertParse('?q', { search: { q: [] } })
    assertParse('?q=', { search: { q: [] } })
    assertParse('?q=1', { search: { q: ['1'] } })
  })

  it('decodes search params like URLSearchParams (spaces, +, reserved chars, UTF-8)', () => {
    assertParse('?q=a+b', { search: { q: ['a b'] } })
    assertParse('?q=a%20b', { search: { q: ['a b'] } })
    assertParse('?q=a%2Bb', { search: { q: ['a+b'] } })
    assertParse('?q=caf%C3%A9', { search: { q: ['café'] } })
  })

  it('parses protocol + hostname', () => {
    assertParse('https://example.com', { protocol: 'https', hostname: 'example.com' })
  })

  it('parses protocol + pathname', () => {
    assertParse('http:///dir/file', { protocol: 'http', pathname: 'dir/file' })
  })

  it('parses hostname + pathname', () => {
    assertParse('://example.com/about', { hostname: 'example.com', pathname: 'about' })
  })

  it('parses protocol + hostname + pathname', () => {
    assertParse('https://example.com/about', {
      protocol: 'https',
      hostname: 'example.com',
      pathname: 'about',
    })
  })

  it('parses protocol + hostname + search', () => {
    assertParse('https://example.com?q=1', {
      protocol: 'https',
      hostname: 'example.com',
      search: { q: ['1'] },
    })
  })

  it('parses protocol + pathname + search', () => {
    assertParse('http:///dir/file?q=1', {
      protocol: 'http',
      pathname: 'dir/file',
      search: { q: ['1'] },
    })
  })

  it('parses hostname + pathname + search', () => {
    assertParse('://example.com/about?q=1', {
      hostname: 'example.com',
      pathname: 'about',
      search: { q: ['1'] },
    })
  })

  it('parses protocol + hostname + pathname + search', () => {
    assertParse('https://example.com/about?q=1', {
      protocol: 'https',
      hostname: 'example.com',
      pathname: 'about',
      search: { q: ['1'] },
    })
  })

  it('parses search params into constraints grouped by param name', () => {
    assertParse('?q&q', { search: { q: [] } })
    assertParse('?q&q=', { search: { q: [] } })
    assertParse('?q&q=1', { search: { q: ['1'] } })
    assertParse('?q=&q=1', { search: { q: ['1'] } })
    assertParse('?q=1&q=2', { search: { q: ['1', '2'] } })
    assertParse('?q&q=&q=1&q=2', { search: { q: ['1', '2'] } })
  })

  it('throws on invalid protocol', () => {
    assert.throws(
      () => parsePattern('ftp://example.com'),
      new ParseError('invalid protocol', 'ftp://example.com', 0),
    )
    assert.throws(
      () => parsePattern('ws://example.com/path'),
      new ParseError('invalid protocol', 'ws://example.com/path', 0),
    )
    assert.throws(
      () => parsePattern('httpx://example.com'),
      new ParseError('invalid protocol', 'httpx://example.com', 0),
    )
    assert.throws(
      () => parsePattern('http(s)x://example.com'),
      new ParseError('invalid protocol', 'http(s)x://example.com', 0),
    )
  })

  it('throws on port without hostname', () => {
    assert.throws(
      () => parsePattern('://:8080/users'),
      new ParseError('missing hostname', '://:8080/users', 3),
    )
    assert.throws(
      () => parsePattern('http://:80/users'),
      new ParseError('missing hostname', 'http://:80/users', 7),
    )
  })

  it('parses an empty pattern as empty pathname', () => {
    assertParse('', {})
    assertParse('/', {})
  })

  it('parses nameless hostname wildcard as null', () => {
    assertParse('://*', {})
  })
})
