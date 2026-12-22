import * as nodeAssert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { AssertionError } from './assert.ts'
import { expect } from './expect.ts'

describe('expect.toBe', () => {
  it('uses Object.is equality and supports .not negation', () => {
    expect(1).toBe(1)
    expect('a').toBe('a')
    expect(NaN).toBe(NaN)
    expect(1).not.toBe(2)
    expect(0).not.toBe(-0)

    expectFails(() => expect(1).toBe(2), {
      operator: 'toBe',
      actual: 1,
      expected: 2,
      message: 'expected 1 to be 2',
    })
    expectFails(() => expect({}).toBe({}), 'toBe')
    expectFails(() => expect(0).toBe(-0), 'toBe')
    expectFails(() => expect(1).not.toBe(1), {
      operator: 'toBe',
      message: 'expected not 1 to be 1',
    })
  })
})

describe('expect.toEqual', () => {
  it('uses strict deep equality for objects, arrays, and built-ins', () => {
    expect({ a: 1, b: [2, 3] }).toEqual({ a: 1, b: [2, 3] })
    expect(new Date(1)).toEqual(new Date(1))

    expectFails(() => expect({ a: 1 }).toEqual({ a: '1' }), 'toEqual')
    expectFails(() => expect({ a: 1 }).toEqual({ a: 2 }), {
      operator: 'toEqual',
      actual: { a: 1 },
      expected: { a: 2 },
    })
    expectFails(() => expect(new Date(1)).toEqual(new Date(2)), 'toEqual')
    expectFails(() => expect({ a: undefined }).toEqual({ b: undefined }), 'toEqual')
  })

  it('supports expect.objectContaining partial matches', () => {
    expect({ a: 1, b: 2 }).toEqual(expect.objectContaining({ a: 1 }))
    expect({ a: { b: 1, c: 2 }, d: 3 }).toEqual(expect.objectContaining({ a: { b: 1 } }))

    expectFails(() => expect({}).toEqual(expect.objectContaining({ a: undefined })), 'toEqual')
    expectFails(() => expect({ a: 2 }).toEqual(expect.objectContaining({ a: 1 })), 'toEqual')
  })
})

describe('expect nullish and truthy matchers', () => {
  it('checks toBeNull, toBeUndefined, toBeDefined, and toBeTruthy', () => {
    expect(null).toBeNull()
    expect(undefined).not.toBeNull()
    expectFails(() => expect(undefined).toBeNull(), { operator: 'toBeNull', expected: null })

    expect(undefined).toBeUndefined()
    expectFails(() => expect(null).toBeUndefined(), 'toBeUndefined')

    expect(0).toBeDefined()
    expect(null).toBeDefined()
    expectFails(() => expect(undefined).toBeDefined(), 'toBeDefined')

    expect(1).toBeTruthy()
    expect('hi').toBeTruthy()
    expectFails(() => expect(0).toBeTruthy(), { operator: 'toBeTruthy', expected: true })
    expectFails(() => expect('').toBeTruthy(), 'toBeTruthy')
  })
})

describe('expect.toBeInstanceOf', () => {
  it('checks constructor instances', () => {
    expect(new Error('x')).toBeInstanceOf(Error)
    expect([]).toBeInstanceOf(Array)
    expectFails(() => expect({}).toBeInstanceOf(Error), {
      operator: 'toBeInstanceOf',
      expected: Error,
    })
  })
})

describe('expect numeric comparison matchers', () => {
  it('checks greater/less than comparisons and rejects non-numbers', () => {
    expect(2).toBeGreaterThan(1)
    expect(1).toBeGreaterThanOrEqual(1)
    expect(1).toBeLessThan(2)
    expect(1).toBeLessThanOrEqual(1)

    expectFails(() => expect(1).toBeGreaterThan(1), 'toBeGreaterThan')
    expectFails(() => expect(1).toBeGreaterThanOrEqual(2), 'toBeGreaterThanOrEqual')
    expectFails(() => expect(1).toBeLessThan(1), 'toBeLessThan')
    expectFails(() => expect(2).toBeLessThanOrEqual(1), 'toBeLessThanOrEqual')
    expectFails(() => expect('2').toBeGreaterThan(1), 'toBeGreaterThan')
  })

  it('checks toBeCloseTo with default and custom precision', () => {
    expect(0.1 + 0.2).toBeCloseTo(0.3)
    expect(0.1 + 0.2).toBeCloseTo(0.3, 5)
    expectFails(() => expect(1).toBeCloseTo(2), { operator: 'toBeCloseTo', expected: 2 })
    expectFails(() => expect(0.305).toBeCloseTo(0.3, 2), 'toBeCloseTo')
    expectFails(() => expect('0.3').toBeCloseTo(0.3), 'toBeCloseTo')
  })
})

describe('expect.toContain', () => {
  it('checks strings, arrays, sets, and custom iterables', () => {
    expect('hello world').toContain('world')
    expect('hello').not.toContain('xyz')
    expectFails(() => expect('hello').toContain('foo'), { operator: 'toContain', expected: 'foo' })

    expect([1, 2, NaN]).toContain(2)
    expect([1, 2, NaN]).toContain(NaN)
    expectFails(() => expect([1, 2]).toContain(3), 'toContain')

    expect(new Set(['a', 'b'])).toContain('b')
    expect(new Map([['k', 1]]).keys()).toContain('k')
    expectFails(() => expect(123).toContain(1), 'toContain')
  })
})

describe('expect.toMatch', () => {
  it('matches regexes and escaped literal strings', () => {
    expect('hello').toMatch(/ell/)
    expectFails(() => expect('hello').toMatch(/foo/), { operator: 'toMatch', expected: /foo/ })

    expect('a.b').toMatch('a.b')
    expectFails(() => expect('axb').toMatch('a.b'), { operator: 'toMatch', expected: 'a.b' })
    expectFails(() => expect(123).toMatch(/123/), 'toMatch')
  })
})

describe('expect.toHaveLength', () => {
  it('checks .length on arrays and strings and fails when missing', () => {
    expect([1, 2, 3]).toHaveLength(3)
    expect('abc').toHaveLength(3)
    expectFails(() => expect([1, 2]).toHaveLength(3), {
      operator: 'toHaveLength',
      expected: 3,
      message: /got 2/,
    })
    expectFails(() => expect(null).toHaveLength(0), {
      operator: 'toHaveLength',
      message: /got undefined/,
    })
  })
})

describe('expect.toHaveProperty', () => {
  it('checks nested presence and optional deep value equality', () => {
    expect({ a: { b: 1 } }).toHaveProperty('a.b')
    expect({ a: 1 }).toHaveProperty('a', 1)
    expect({ a: { b: [1, 2] } }).toHaveProperty('a.b', [1, 2])
    expect({ a: undefined }).toHaveProperty('a', undefined)

    expectFails(() => expect({ a: 1 }).toHaveProperty('b'), 'toHaveProperty')
    expectFails(() => expect({ a: null }).toHaveProperty('a.b'), 'toHaveProperty')
    expectFails(() => expect({ a: 1 }).toHaveProperty('a', 2), {
      operator: 'toHaveProperty',
      expected: 2,
    })
    expectFails(() => expect({ a: 1 }).toHaveProperty('a', undefined), 'toHaveProperty')
  })

  it('fails with AssertionError for primitive values', () => {
    expectFails(() => expect(42).toHaveProperty('a'))
    expectFails(() => expect('hi').toHaveProperty('a'))
    expectFails(() => expect(true).toHaveProperty('a'))
    expectFails(() => expect({ a: 42 }).toHaveProperty('a.b'))
    expect(42).not.toHaveProperty('a')
  })
})

describe('expect.toMatchObject', () => {
  it('performs recursive partial matching on plain objects and arrays', () => {
    expect({ a: { b: 1, c: 2 }, d: new Date(1) }).toMatchObject({ a: { b: 1 }, d: new Date(1) })
    expect([
      { a: 1, b: 2 },
      { c: 3, d: 4 },
    ]).toMatchObject([{ a: 1 }, { c: 3 }])

    expectFails(() => expect({}).toMatchObject({ a: undefined }), 'toMatchObject')
    expectFails(() => expect({ a: { b: 1 } }).toMatchObject({ a: { b: 2 } }), 'toMatchObject')
    expectFails(() => expect([{ a: 1 }]).toMatchObject([{ a: 1 }, { b: 2 }]), 'toMatchObject')
    expectFails(() => expect({ d: new Date(1) }).toMatchObject({ d: new Date(2) }), 'toMatchObject')
  })
})

describe('expect.toThrow', () => {
  it('matches thrown errors by presence, string, regex, subclass, Error instance, and validator', () => {
    let throwRender = () => {
      throw new TypeError('Render error!')
    }

    expect(throwRender).toThrow()
    expect(throwRender).toThrow('Render')
    expect(throwRender).toThrow(/render/i)
    expect(throwRender).toThrow(Error)
    expect(throwRender).toThrow(TypeError)
    expect(throwRender).toThrow(new Error('Render error!'))
    expect(throwRender).toThrow((err: unknown) => err instanceof TypeError)
    expect(() => {}).not.toThrow()
  })

  it('fails for non-functions, non-throwing functions, and mismatched errors', () => {
    let throwOops = () => {
      throw new Error('oops')
    }
    expectFails(() => expect('not a fn').toThrow(), {
      operator: 'toThrow',
      message: /requires a function/,
    })
    expectFails(() => expect(() => {}).toThrow(), {
      operator: 'toThrow',
      message: 'expected function to throw an error',
    })
    expectFails(() => expect(throwOops).toThrow('different'), {
      operator: 'toThrow',
      expected: 'different',
    })
    expectFails(() => expect(throwOops).toThrow(TypeError), {
      operator: 'toThrow',
      expected: TypeError,
    })
    expectFails(
      () =>
        expect(() => {
          throw 'not an error'
        }).toThrow(Error),
      {
        operator: 'toThrow',
        expected: Error,
        message: /an instance of Error/,
      },
    )
  })
})

describe('expect mock matchers', () => {
  function createMockFn() {
    let calls: Array<{ arguments: unknown[] }> = []
    let fn = ((...args: unknown[]) => {
      calls.push({ arguments: args })
    }) as ((...args: unknown[]) => void) & { mock: { calls: typeof calls } }
    fn.mock = { calls }
    return fn
  }

  it('checks call presence, call counts, call arguments, and rejects non-mocks', () => {
    let fn = createMockFn()
    expect(fn).not.toHaveBeenCalled()
    expectFails(() => expect(fn).toHaveBeenCalled(), 'toHaveBeenCalled')

    fn('first', { id: 1 })
    fn('second')

    expect(fn).toHaveBeenCalled()
    expect(fn).toHaveBeenCalledTimes(2)
    expect(fn).toHaveBeenCalledWith('first', { id: 1 })
    expect(fn).toHaveBeenNthCalledWith(1, 'first', { id: 1 })
    expect(fn).toHaveBeenNthCalledWith(2, 'second')

    expectFails(() => expect(fn).toHaveBeenCalledTimes(1), {
      operator: 'toHaveBeenCalledTimes',
      expected: 1,
    })
    expectFails(() => expect(fn).toHaveBeenCalledWith('first', { id: 2 }), 'toHaveBeenCalledWith')
    expectFails(() => expect(fn).toHaveBeenNthCalledWith(2, 'first'), 'toHaveBeenNthCalledWith')
    expectFails(() => expect(fn).toHaveBeenNthCalledWith(3, 'third'), {
      operator: 'toHaveBeenNthCalledWith',
      message: /<no call>/,
    })
    expectFails(() => expect(() => {}).toHaveBeenCalled(), {
      operator: 'toHaveBeenCalled',
      message: /requires a mock function/,
    })
  })
})

describe('expect.rejects / resolves', () => {
  it('asserts on rejected promises and thunks', async () => {
    await expect(Promise.reject(new Error('Render error!'))).rejects.toThrow('Render error!')
    await expect(Promise.reject(new Error('Render error!'))).rejects.toThrow(/render/i)
    await expect(Promise.reject(new Error('x'))).rejects.toThrow(Error)
    await expect(Promise.reject(new TypeError('x'))).rejects.toThrow(TypeError)
    await expectFailsAsync(() => expect(Promise.reject('not an error')).rejects.toThrow(Error), {
      operator: 'rejects.toThrow',
      expected: Error,
      message: /an instance of Error/,
    })
    await expect(() => Promise.reject(new Error('boom'))).rejects.toThrow('boom')
    await expect(Promise.reject('reason')).rejects.toBe('reason')

    await expectFailsAsync(() => expect(Promise.resolve(1)).rejects.toThrow(), {
      operator: 'rejects.toThrow',
      actual: 1,
      message: /expected promise to reject/,
    })
    await expectFailsAsync(
      () => expect(Promise.reject(new Error('oops'))).rejects.toThrow('different'),
      { operator: 'rejects.toThrow', expected: 'different' },
    )
  })

  it('asserts on resolved promises and thunks', async () => {
    await expect(Promise.resolve(undefined)).resolves.toBeUndefined()
    await expect(Promise.resolve(42)).resolves.toBe(42)
    await expect(() => Promise.resolve(42)).resolves.toBe(42)

    await expectFailsAsync(() => expect(Promise.resolve(42)).resolves.toBe(43), {
      operator: 'toBe',
      actual: 42,
      expected: 43,
    })
    await expectFailsAsync(() => expect(Promise.reject(new Error('x'))).resolves.toBeUndefined(), {
      operator: 'resolves.toBeUndefined',
      message: /expected promise to resolve/,
    })
  })
})

interface ExpectedFailure {
  operator?: string
  actual?: unknown
  expected?: unknown
  message?: string | RegExp
}

function verifyFailure(err: unknown, expected?: string | ExpectedFailure) {
  nodeAssert.ok(err instanceof AssertionError, `expected AssertionError, got ${err}`)
  if (typeof expected === 'string') {
    nodeAssert.equal(err.operator, expected)
  } else if (expected) {
    if ('operator' in expected) nodeAssert.equal(err.operator, expected.operator)
    if ('actual' in expected) nodeAssert.deepEqual(err.actual, expected.actual)
    if ('expected' in expected) nodeAssert.deepEqual(err.expected, expected.expected)
    if (expected.message instanceof RegExp) nodeAssert.match(err.message, expected.message)
    else if (expected.message !== undefined) nodeAssert.equal(err.message, expected.message)
  }
}

function expectFails(fn: () => void, expected?: string | ExpectedFailure) {
  let err: unknown = null
  try {
    fn()
  } catch (e) {
    err = e
  }
  verifyFailure(err, expected)
}

async function expectFailsAsync(fn: () => Promise<void>, expected?: string | ExpectedFailure) {
  let err: unknown = null
  try {
    await fn()
  } catch (e) {
    err = e
  }
  verifyFailure(err, expected)
}
