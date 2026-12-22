import * as nodeAssert from 'node:assert/strict'
import { describe, it } from 'node:test'

import defaultAssert from '../index.ts'
import * as assert from './assert.ts'

describe('AssertionError', () => {
  it('sets diagnostic fields for explicit and generated messages', () => {
    let explicit = new assert.AssertionError({
      message: 'msg',
      actual: 1,
      expected: 2,
      operator: 'equal',
    })
    nodeAssert.equal(explicit.name, 'AssertionError')
    nodeAssert.equal(explicit.message, 'msg')
    nodeAssert.equal(explicit.actual, 1)
    nodeAssert.equal(explicit.expected, 2)
    nodeAssert.equal(explicit.operator, 'equal')
    nodeAssert.equal(explicit.generatedMessage, false)
    nodeAssert.equal(explicit.code, 'ERR_ASSERTION')

    let generated = new assert.AssertionError({ actual: 1, expected: 2, operator: '===' })
    nodeAssert.equal(generated.message, '1 === 2')
    nodeAssert.equal(generated.generatedMessage, true)

    let failed = new assert.AssertionError({ operator: 'fail' })
    nodeAssert.equal(failed.message, 'Failed')
    nodeAssert.equal(failed.generatedMessage, true)
  })
})

describe('assert.ok', () => {
  it('passes for truthy values and throws AssertionError for falsy values', () => {
    assert.ok(true)
    assert.ok(1)
    assert.ok('str')
    assert.ok({})

    assertFails(() => assert.ok(false), {
      operator: '==',
      actual: false,
      expected: true,
      generatedMessage: true,
    })
    assertFails(() => assert.ok(0), '==')
    assertFails(() => assert.ok(''), '==')
    assertFails(() => assert.ok(null), '==')
    assertFails(() => assert.ok(undefined), '==')
  })

  it('supports custom string messages and throws Error messages directly', () => {
    assertFails(() => assert.ok(false, 'must be truthy'), {
      message: 'must be truthy',
      generatedMessage: false,
    })

    let error = new Error('custom ok')
    nodeAssert.throws(() => assert.ok(false, error), error)
  })
})

describe('default export', () => {
  it('is callable as ok and exposes assertion methods as properties', () => {
    defaultAssert(true)
    assertFails(() => defaultAssert(false), '==')

    nodeAssert.equal(defaultAssert.AssertionError, assert.AssertionError)
    defaultAssert.equal(1, 1)
    defaultAssert.deepEqual({ a: 1 }, { a: 1 })
    defaultAssert.partialDeepEqual({ a: 1, b: 2 }, { a: 1 })
    defaultAssert.match('hello world', /world/)
  })
})

describe('assert.equal', () => {
  it('uses Object.is semantics without type coercion', () => {
    assert.equal(1, 1)
    assert.equal('a', 'a')
    assert.equal(NaN, NaN)

    assertFails(() => assert.equal(1, 2), {
      operator: 'strictEqual',
      actual: 1,
      expected: 2,
      generatedMessage: true,
    })
    assertFails(() => assert.equal(1 as any, '1'), 'strictEqual')
    assertFails(() => assert.equal(null as any, undefined), 'strictEqual')
    assertFails(() => assert.equal(0 as any, false), 'strictEqual')
    assertFails(() => assert.equal(0, -0), 'strictEqual')
  })

  it('handles custom string, empty string, and Error messages', () => {
    assertFails(() => assert.equal(1, 2, 'mismatch'), {
      message: 'mismatch',
      generatedMessage: false,
    })
    assertFails(() => assert.equal(1, 2, ''), {
      message: '1 !== 2',
      generatedMessage: true,
    })

    let error = new Error('custom')
    nodeAssert.throws(() => assert.equal(1, 2, error), error)
  })
})

describe('assert.notEqual', () => {
  it('uses negated Object.is semantics without type coercion', () => {
    assert.notEqual(1, 2)
    assert.notEqual(1 as any, '1')
    assert.notEqual(null as any, undefined)
    assert.notEqual(0, -0)

    assertFails(() => assert.notEqual(1, 1), {
      operator: 'notStrictEqual',
      actual: 1,
      expected: 1,
    })
    assertFails(() => assert.notEqual('a', 'a'), 'notStrictEqual')
    assertFails(() => assert.notEqual(NaN, NaN), 'notStrictEqual')
  })
})

describe('assert.deepEqual', () => {
  it('compares primitives, plain objects, arrays, and strict equality edge cases', () => {
    assert.deepEqual(42, 42)
    assert.deepEqual(NaN, NaN)
    assert.deepEqual({ a: 1, b: [2, 3] }, { a: 1, b: [2, 3] })

    assertFails(() => assert.deepEqual(0, -0), 'deepStrictEqual')
    assertFails(() => assert.deepEqual(1 as any, '1'), 'deepStrictEqual')
    assertFails(() => assert.deepEqual({ a: 1 } as any, { a: '1' }), 'deepStrictEqual')
    assertFails(() => assert.deepEqual({ a: 1 }, { a: 2 }), {
      operator: 'deepStrictEqual',
      actual: { a: 1 },
      expected: { a: 2 },
    })
    assertFails(() => assert.deepEqual({ a: 1 }, { a: 1, b: 2 }), 'deepStrictEqual')
    assertFails(() => assert.deepEqual({ a: undefined }, { b: undefined }), 'deepStrictEqual')
  })

  it('compares built-in objects, boxed primitives, and opaque references', () => {
    assert.deepEqual(new Date(1), new Date(1))
    assert.deepEqual(new Date(NaN), new Date(NaN))
    assertFails(() => assert.deepEqual(new Date(1), new Date(2)), 'deepStrictEqual')

    let actualRe = /hello/g
    let expectedRe = /hello/g
    actualRe.lastIndex = 1
    expectedRe.lastIndex = 1
    assert.deepEqual(actualRe, expectedRe)
    expectedRe.lastIndex = 2
    assertFails(() => assert.deepEqual(actualRe, expectedRe), 'deepStrictEqual')

    assert.deepEqual(new Error('boom'), new Error('boom'))
    assert.deepEqual(
      new Error('boom', { cause: { id: 1 } }),
      new Error('boom', { cause: { id: 1 } }),
    )
    assertFails(() => assert.deepEqual(new Error('boom'), new Error('bad')), 'deepStrictEqual')
    assertFails(
      () => assert.deepEqual(new Error('boom', { cause: 1 }), new Error('boom')),
      'deepStrictEqual',
    )
    assert.deepEqual(new AggregateError([1, 2], 'boom'), new AggregateError([1, 2], 'boom'))
    assertFails(
      () => assert.deepEqual(new AggregateError([1], 'boom'), new AggregateError([2], 'boom')),
      'deepStrictEqual',
    )

    assert.deepEqual(new URL('https://remix.run/a'), new URL('https://remix.run/a'))
    assertFails(
      () => assert.deepEqual(new URL('https://remix.run/a'), new URL('https://remix.run/b')),
      'deepStrictEqual',
    )
    assert.deepEqual(new URLSearchParams('a=1'), new URLSearchParams('b=2'))

    assert.deepEqual(new Number(1), new Number(1))
    assertFails(() => assert.deepEqual(new Number(1), new Number(2)), 'deepStrictEqual')

    let p = Promise.resolve(1)
    assert.deepEqual(p, p)
    assertFails(() => assert.deepEqual(Promise.resolve(1), Promise.resolve(1)), 'deepStrictEqual')
    assertFails(() => assert.deepEqual(new WeakMap(), new WeakMap()), 'deepStrictEqual')
  })

  it('compares maps, sets, binary buffers/views, and symbol properties', () => {
    assert.deepEqual(new Map([[{ a: 1 }, new Set([2, 3])]]), new Map([[{ a: 1 }, new Set([3, 2])]]))
    assertFails(() => assert.deepEqual(new Map([['a', 1]]), new Map([['a', 2]])), 'deepStrictEqual')

    let shared = new Uint8Array([0, 1, 2, 3, 4]).buffer
    assert.deepEqual(new Uint8Array(shared, 1, 3), new Uint8Array([1, 2, 3]))
    assertFails(
      () => assert.deepEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])),
      'deepStrictEqual',
    )
    assertFails(
      () => assert.deepEqual(new Uint8Array([1, 2]), new DataView(new Uint8Array([1, 2]).buffer)),
      'deepStrictEqual',
    )
    assert.deepEqual(new Uint8Array([1, 2]).buffer, new Uint8Array([1, 2]).buffer)
    assertFails(
      () => assert.deepEqual(new Uint8Array([1, 2]).buffer, new Uint8Array([1, 3]).buffer),
      'deepStrictEqual',
    )

    let symbol = Symbol('key')
    assert.deepEqual({ [symbol]: 1 }, { [symbol]: 1 })
    assertFails(() => assert.deepEqual({ [symbol]: 1 }, { [symbol]: 2 }), 'deepStrictEqual')
  })

  it('compares prototypes and cyclic object graphs', () => {
    assertFails(() => assert.deepEqual(Object.create(null), {}), 'deepStrictEqual')

    interface Cyclic {
      name: string
      self?: Cyclic
    }
    let a: Cyclic = { name: 'same' }
    a.self = a
    let b: Cyclic = { name: 'same' }
    b.self = b
    let c: Cyclic = { name: 'different' }
    c.self = c

    assert.deepEqual(a, b)
    assertFails(() => assert.deepEqual(a, c), 'deepStrictEqual')
  })
})

describe('assert.partialDeepEqual', () => {
  it('matches partial object structures, symbol keys, and differing prototypes', () => {
    let key = Symbol('key')
    assert.partialDeepEqual({ a: { b: 1, c: 2 }, d: 3, [key]: 4 }, { a: { b: 1 }, [key]: 4 })

    class Result {
      id = 1
      name = 'Alice'
    }
    assert.partialDeepEqual(new Result(), { id: 1 })

    assertFails(
      () => assert.partialDeepEqual({ a: { b: 1 } }, { a: { b: 2 } }),
      'partialDeepStrictEqual',
    )
    assertFails(() => assert.partialDeepEqual({}, { a: undefined }), 'partialDeepStrictEqual')

    let error = new Error('custom partial failure')
    nodeAssert.throws(() => assert.partialDeepEqual({ a: 1 }, { a: 2 }, error), error)
  })

  it('matches ordered array and byte subsequences', () => {
    assert.partialDeepEqual([1, 2, 3], [1, 2])
    assert.partialDeepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9], [4, 5, 8])
    assertFails(() => assert.partialDeepEqual([1], [1, 2]), 'partialDeepStrictEqual')
    assertFails(() => assert.partialDeepEqual([1, 2, 3], [2, 1]), 'partialDeepStrictEqual')

    assert.partialDeepEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2]))
    assert.partialDeepEqual(new Uint8Array([1, 2, 3]), new Uint8Array([2, 3]))
    assertFails(
      () => assert.partialDeepEqual(new Uint8Array([1, 3, 3]), new Uint8Array([1, 2])),
      'partialDeepStrictEqual',
    )

    let actualBuffer = Object.assign(new Uint8Array([1, 2, 3]).buffer, { label: 'ok' })
    let expectedBuffer = Object.assign(new Uint8Array([2, 3]).buffer, { label: 'ok' })
    assert.partialDeepEqual(actualBuffer, expectedBuffer)
  })

  it('matches map/set subsets and Error cause/errors partially', () => {
    assert.partialDeepEqual(
      new Map([
        [
          { a: 1, b: 2 },
          { c: 3, d: 4 },
        ],
      ]),
      new Map([[{ a: 1 }, { c: 3 }]]),
    )
    assertFails(
      () => assert.partialDeepEqual(new Map([[{ a: 1 }, 'v']]), new Map([[{ b: 1 }, 'v']])),
      'partialDeepStrictEqual',
    )

    assert.partialDeepEqual(new Set([{ a: 1, b: 2 }]), new Set([{ a: 1 }]))
    assertFails(
      () => assert.partialDeepEqual(new Set([{ a: 1 }]), new Set([{ a: 2 }])),
      'partialDeepStrictEqual',
    )

    assert.partialDeepEqual(
      new Error('boom', { cause: { code: 'ERR_TEST', detail: 'extra' } }),
      new Error('boom', { cause: { code: 'ERR_TEST' } }),
    )
    assertFails(
      () => assert.partialDeepEqual(new Error('boom'), new Error('boom', { cause: 'missing' })),
      'partialDeepStrictEqual',
    )
    assert.partialDeepEqual(new AggregateError([1, 2], 'boom'), new AggregateError([1], 'boom'))
  })
})

describe('assert.notDeepEqual', () => {
  it('passes when objects differ and throws AssertionError when deeply equal', () => {
    assert.notDeepEqual({ a: 1 }, { a: 2 })
    assert.notDeepEqual({ a: 1 } as any, { a: '1' })
    assert.notDeepEqual({ a: undefined }, { b: undefined })

    assertFails(() => assert.notDeepEqual({ a: 1 }, { a: 1 }), {
      operator: 'notDeepStrictEqual',
      actual: { a: 1 },
      expected: { a: 1 },
    })
  })
})

describe('assert.fail', () => {
  it('throws AssertionError by default, uses custom messages, and throws Error directly', () => {
    assertFails(() => assert.fail(), {
      operator: 'fail',
      message: 'Failed',
      generatedMessage: true,
    })
    assertFails(() => assert.fail('custom fail'), {
      operator: 'fail',
      message: 'custom fail',
      generatedMessage: false,
    })

    let error = new Error('custom fail')
    nodeAssert.throws(() => assert.fail(error), error)
  })
})

describe('assert.match and assert.doesNotMatch', () => {
  it('match passes on match, fails on mismatch/non-string, and validates regexp', () => {
    assert.match('hello world', /world/)
    assertFails(() => assert.match('hello world', /foo/), {
      operator: 'match',
      actual: 'hello world',
      expected: /foo/,
    })
    assertFails(() => assert.match(123 as any, /foo/), {
      operator: 'match',
      actual: 123,
      expected: /foo/,
      generatedMessage: true,
    })
    nodeAssert.throws(() => assert.match('hello', 'world' as any), {
      name: 'TypeError',
      code: 'ERR_INVALID_ARG_TYPE',
    })
  })

  it('doesNotMatch passes on mismatch, fails on match/non-string, and validates regexp', () => {
    assert.doesNotMatch('hello world', /foo/)
    assertFails(() => assert.doesNotMatch('hello world', /world/), {
      operator: 'doesNotMatch',
      actual: 'hello world',
      expected: /world/,
    })
    assertFails(() => assert.doesNotMatch(123 as any, /foo/), {
      operator: 'doesNotMatch',
      actual: 123,
      expected: /foo/,
      generatedMessage: true,
    })
    nodeAssert.throws(() => assert.doesNotMatch('hello', 'world' as any), {
      name: 'TypeError',
      code: 'ERR_INVALID_ARG_TYPE',
    })
  })
})

describe('assert.throws', () => {
  it('handles basic throws, missing throws, and string message second argument', () => {
    assert.throws(thrower(new Error('oops')))
    assert.throws(thrower(new Error('oops')), 'custom failure')

    assertFails(() => assert.throws(() => {}), {
      operator: 'throws',
      message: 'Missing expected exception.',
      generatedMessage: false,
    })
    assertFails(() => assert.throws(() => {}, 'custom failure'), {
      operator: 'throws',
      message: 'Missing expected exception: custom failure',
      generatedMessage: false,
    })
  })

  it('validates error constructors and RegExp patterns', () => {
    assert.throws(thrower(new Error('bad')), Error)
    assert.throws(thrower(new TypeError('bad type')), TypeError)
    assertFails(() => assert.throws(thrower(new Error('nope')), TypeError), {
      operator: 'throws',
      expected: TypeError,
      message: 'Expected error to be instance of TypeError',
    })

    assert.throws(thrower(new Error('bad input')), /bad input/)
    assertFails(() => assert.throws(thrower(new Error('other')), /bad input/), {
      operator: 'throws',
      expected: /bad input/,
      message: "Error message doesn't match pattern",
    })
  })

  it('validates Error instances, plain object matchers, and validator functions', () => {
    let makeErr = (msg: string, code: string) =>
      Object.assign(new Error(msg) as NodeJS.ErrnoException, { code })

    let expectedErr = makeErr('boom', 'ERR_INVALID_ARG_VALUE')
    assert.throws(thrower(makeErr('boom', 'ERR_INVALID_ARG_VALUE')), expectedErr)
    assertFails(() => assert.throws(thrower(makeErr('boom', 'ERR_OTHER')), expectedErr), {
      operator: 'throws',
      expected: expectedErr,
    })

    assert.throws(thrower(makeErr('boom: bad input', 'ERR_INVALID_ARG_VALUE')), {
      code: 'ERR_INVALID_ARG_VALUE',
      message: /bad input/,
    })
    assertFails(
      () => assert.throws(thrower(makeErr('boom', 'ERR_OTHER')), { code: 'ERR_INVALID_ARG_VALUE' }),
      { operator: 'throws', message: 'Error property "code" doesn\'t match' },
    )

    assert.throws(
      thrower(new Error('oops')),
      (err: unknown) => err instanceof Error && err.message === 'oops',
    )
    assertFails(() => assert.throws(thrower(new Error('oops')), () => 'truthy'), {
      operator: 'throws',
      message: /The validation function is expected to return "true"/,
    })
  })

  it('validates argument types and values with Node error codes', () => {
    nodeAssert.throws(() => assert.throws(123 as any), {
      name: 'TypeError',
      code: 'ERR_INVALID_ARG_TYPE',
    })
    nodeAssert.throws(() => assert.throws(thrower(new Error('oops')), {}), {
      name: 'TypeError',
      code: 'ERR_INVALID_ARG_VALUE',
    })
    nodeAssert.throws(() => assert.throws(thrower(new Error('oops')), true), {
      name: 'TypeError',
      code: 'ERR_INVALID_ARG_TYPE',
    })
  })
})

describe('assert.doesNotThrow', () => {
  it('passes when silent, throws AssertionError on match, and rethrows non-matches', () => {
    assert.doesNotThrow(() => {})

    let boom = new Error('oops')
    assertFails(() => assert.doesNotThrow(thrower(boom), 'should not fail'), {
      operator: 'doesNotThrow',
      actual: boom,
      message: 'Got unwanted exception: should not fail\nActual message: "oops"',
    })
    assertFails(() => assert.doesNotThrow(thrower(boom), Error), {
      operator: 'doesNotThrow',
      expected: Error,
    })
    assertFails(() => assert.doesNotThrow(thrower(boom), /oops/), {
      operator: 'doesNotThrow',
      expected: /oops/,
    })

    let typeErr = new TypeError('oops')
    nodeAssert.throws(() => assert.doesNotThrow(thrower(typeErr), SyntaxError), typeErr)
  })

  it('validates fn immediately and matcher after an unwanted throw', () => {
    nodeAssert.throws(() => assert.doesNotThrow(123 as any), {
      name: 'TypeError',
      code: 'ERR_INVALID_ARG_TYPE',
    })
    nodeAssert.throws(() => assert.doesNotThrow(thrower(new Error('oops')), {}), {
      name: 'TypeError',
      code: 'ERR_INVALID_ARG_TYPE',
    })
  })
})

describe('assert.rejects', () => {
  it('accepts thunks and direct promises, fails on resolve, and propagates sync throws', async () => {
    await assert.rejects(() => Promise.reject(new Error('oops')))
    await assert.rejects(Promise.reject(new Error('oops')))
    await assert.rejects(() => Promise.reject(new Error('oops')), 'custom failure')

    await assertFailsAsync(() => assert.rejects(() => Promise.resolve()), {
      operator: 'rejects',
      message: 'Missing expected rejection.',
    })
    await assertFailsAsync(() => assert.rejects(Promise.resolve(), 'custom failure'), {
      operator: 'rejects',
      message: 'Missing expected rejection: custom failure',
      generatedMessage: false,
    })

    let syncError = new Error('sync')
    await nodeAssert.rejects(() => assert.rejects(thrower(syncError)), syncError)
  })

  it('validates rejections and argument shapes with Node error codes', async () => {
    await assert.rejects(() => Promise.reject(new TypeError('bad type')), TypeError)
    await assert.rejects(Promise.reject(new Error('bad input')), /bad input/)

    let err = Object.assign(new Error('boom') as NodeJS.ErrnoException, {
      code: 'ERR_INVALID_ARG_VALUE',
    })
    await assert.rejects(() => Promise.reject(err), {
      code: 'ERR_INVALID_ARG_VALUE',
      message: /boom/,
    })
    await assert.rejects(Promise.reject(err), (caught: unknown) => caught === err)
    await assertFailsAsync(() => assert.rejects(Promise.reject(new Error('wrong')), TypeError), {
      operator: 'rejects',
      expected: TypeError,
    })

    await nodeAssert.rejects(() => assert.rejects(123 as any), {
      name: 'TypeError',
      code: 'ERR_INVALID_ARG_TYPE',
    })
    await nodeAssert.rejects(() => assert.rejects(() => 123 as any), {
      name: 'TypeError',
      code: 'ERR_INVALID_RETURN_VALUE',
    })
    await nodeAssert.rejects(() => assert.rejects(() => Promise.reject(new Error('oops')), {}), {
      name: 'TypeError',
      code: 'ERR_INVALID_ARG_VALUE',
    })
    await nodeAssert.rejects(() => assert.rejects(() => Promise.reject(new Error('oops')), true), {
      name: 'TypeError',
      code: 'ERR_INVALID_ARG_TYPE',
    })
  })
})

describe('assert.doesNotReject', () => {
  it('accepts thunks and direct promises, rethrows non-matches, and validates arguments', async () => {
    await assert.doesNotReject(() => Promise.resolve())
    await assert.doesNotReject(Promise.resolve())

    let boom = new Error('oops')
    await assertFailsAsync(() => assert.doesNotReject(Promise.reject(boom)), {
      operator: 'doesNotReject',
      actual: boom,
      message: 'Got unwanted rejection.\nActual message: "oops"',
    })

    let typeErr = new TypeError('oops')
    await nodeAssert.rejects(
      () => assert.doesNotReject(() => Promise.reject(typeErr), SyntaxError),
      typeErr,
    )
    await assertFailsAsync(() => assert.doesNotReject(() => Promise.reject(typeErr), /oops/), {
      operator: 'doesNotReject',
      actual: typeErr,
      expected: /oops/,
    })

    await nodeAssert.rejects(() => assert.doesNotReject(123 as any), {
      name: 'TypeError',
      code: 'ERR_INVALID_ARG_TYPE',
    })
    await nodeAssert.rejects(() => assert.doesNotReject(() => 123 as any), {
      name: 'TypeError',
      code: 'ERR_INVALID_RETURN_VALUE',
    })
    await nodeAssert.rejects(
      () => assert.doesNotReject(() => Promise.reject(new Error('oops')), {}),
      { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' },
    )
  })
})

// ---------------------------------------------------------------------------
// node:assert/strict compatibility — verifies that our errors match node's
// on the fields that matter: name, code, operator, generatedMessage, actual, expected.
// ---------------------------------------------------------------------------

describe('node:assert/strict compatibility', () => {
  it('matches ok, equal, notEqual, and fail', () => {
    checkParity(
      () => assert.ok(true),
      () => nodeAssert.ok(true),
    )
    checkParity(
      () => assert.ok(false),
      () => nodeAssert.ok(false),
    )
    checkParity(
      () => assert.equal(1, 1),
      () => nodeAssert.strictEqual(1, 1),
    )
    checkParity(
      () => assert.equal(1, 2),
      () => nodeAssert.strictEqual(1, 2),
    )
    checkParity(
      () => assert.equal(1 as any, '1'),
      () => nodeAssert.strictEqual(1, '1' as any),
    )
    checkParity(
      () => assert.notEqual(1, 2),
      () => nodeAssert.notStrictEqual(1, 2),
    )
    checkParity(
      () => assert.notEqual(1, 1),
      () => nodeAssert.notStrictEqual(1, 1),
    )
    checkParity(
      () => assert.fail(),
      () => nodeAssert.fail(),
    )
  })

  it('matches deepEqual, notDeepEqual, and partialDeepEqual', () => {
    let a = { x: 1 }
    let b = { x: 2 }
    let ab = { x: 1, y: 2 }
    checkParity(
      () => assert.deepEqual(a, { x: 1 }),
      () => nodeAssert.deepStrictEqual(a, { x: 1 }),
    )
    checkParity(
      () => assert.deepEqual(a, b),
      () => nodeAssert.deepStrictEqual(a, b),
    )
    checkParity(
      () => assert.notDeepEqual(a, b),
      () => nodeAssert.notDeepStrictEqual(a, b),
    )
    checkParity(
      () => assert.notDeepEqual(a, a),
      () => nodeAssert.notDeepStrictEqual(a, a),
    )
    checkParity(
      () => assert.partialDeepEqual(ab, a),
      () => nodeAssert.partialDeepStrictEqual(ab, a),
    )
    checkParity(
      () => assert.partialDeepEqual(a, ab),
      () => nodeAssert.partialDeepStrictEqual(a, ab),
    )
  })

  it('matches match, doesNotMatch, throws, and doesNotThrow', () => {
    checkParity(
      () => assert.match('hi', /i/),
      () => nodeAssert.match('hi', /i/),
    )
    checkParity(
      () => assert.match('hi', /x/),
      () => nodeAssert.match('hi', /x/),
    )
    checkParity(
      () => assert.doesNotMatch('hi', /x/),
      () => nodeAssert.doesNotMatch('hi', /x/),
    )
    checkParity(
      () => assert.doesNotMatch('hi', /i/),
      () => nodeAssert.doesNotMatch('hi', /i/),
    )

    let throwing = thrower(new Error('oops'))
    let silent = () => {}
    checkParity(
      () => assert.throws(throwing),
      () => nodeAssert.throws(throwing),
    )
    checkParity(
      () => assert.throws(silent),
      () => nodeAssert.throws(silent),
    )
    checkParity(
      () => assert.doesNotThrow(silent),
      () => nodeAssert.doesNotThrow(silent),
    )
    checkParity(
      () => assert.doesNotThrow(throwing),
      () => nodeAssert.doesNotThrow(throwing),
    )
  })

  it('matches rejects and doesNotReject', async () => {
    let rej = () => Promise.reject(new Error('oops'))
    let res = () => Promise.resolve()
    await checkParityAsync(
      () => assert.rejects(rej),
      () => nodeAssert.rejects(rej),
    )
    await checkParityAsync(
      () => assert.rejects(res),
      () => nodeAssert.rejects(res),
    )
    await checkParityAsync(
      () => assert.doesNotReject(res),
      () => nodeAssert.doesNotReject(res),
    )
    await checkParityAsync(
      () => assert.doesNotReject(rej),
      () => nodeAssert.doesNotReject(rej),
    )
  })
})

interface ExpectedAssertionError {
  operator?: string
  actual?: unknown
  expected?: unknown
  generatedMessage?: boolean
  message?: string | RegExp
}

function thrower(error: unknown): () => never {
  return () => {
    throw error
  }
}

function capture(fn: () => void): unknown {
  try {
    fn()
    return null
  } catch (e) {
    return e
  }
}

async function captureAsync(fn: () => Promise<void>): Promise<unknown> {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

function verifyAssertionError(err: unknown, expected?: string | ExpectedAssertionError) {
  nodeAssert.ok(err instanceof assert.AssertionError, `expected AssertionError, got ${err}`)
  nodeAssert.equal(err.name, 'AssertionError')
  nodeAssert.equal(err.code, 'ERR_ASSERTION')

  if (typeof expected === 'string') {
    nodeAssert.equal(err.operator, expected)
  } else if (expected) {
    if ('operator' in expected) nodeAssert.equal(err.operator, expected.operator)
    if ('actual' in expected) nodeAssert.deepEqual(err.actual, expected.actual)
    if ('expected' in expected) nodeAssert.deepEqual(err.expected, expected.expected)
    if ('generatedMessage' in expected) {
      nodeAssert.equal(err.generatedMessage, expected.generatedMessage)
    }
    if (expected.message instanceof RegExp) nodeAssert.match(err.message, expected.message)
    else if (expected.message !== undefined) nodeAssert.equal(err.message, expected.message)
  }
}

function assertFails(fn: () => void, expected?: string | ExpectedAssertionError) {
  verifyAssertionError(capture(fn), expected)
}

async function assertFailsAsync(
  fn: () => Promise<void>,
  expected?: string | ExpectedAssertionError,
) {
  verifyAssertionError(await captureAsync(fn), expected)
}

function compareNodeErrors(ours: unknown, nodes: unknown) {
  nodeAssert.equal(ours === null, nodes === null, 'throw/pass disagrees with node:assert/strict')
  if (ours !== null && nodes !== null) {
    nodeAssert.ok(ours instanceof assert.AssertionError)
    let nodeErr = nodes as nodeAssert.AssertionError
    nodeAssert.equal(ours.name, nodeErr.name)
    nodeAssert.equal(ours.code, nodeErr.code)
    // Bun's node:assert shim omits diagnostic fields for some newer assertions.
    if (nodeErr.operator === undefined) return

    nodeAssert.equal(ours.operator, nodeErr.operator)
    nodeAssert.equal(ours.generatedMessage, nodeErr.generatedMessage)
    nodeAssert.deepEqual(ours.actual, nodeErr.actual)
    nodeAssert.deepEqual(ours.expected, nodeErr.expected)
  }
}

function checkParity(ours: () => void, nodes: () => void) {
  compareNodeErrors(capture(ours), capture(nodes))
}

async function checkParityAsync(ours: () => Promise<void>, nodes: () => Promise<void>) {
  compareNodeErrors(await captureAsync(ours), await captureAsync(nodes))
}
