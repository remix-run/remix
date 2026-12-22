import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  any,
  array,
  bigint,
  boolean,
  createSchema,
  defaulted,
  enum_,
  instanceof_,
  literal,
  map,
  null_,
  nullable,
  number,
  object,
  optional,
  record,
  set,
  string,
  symbol,
  tuple,
  undefined_,
  union,
  variant,
} from './schema.ts'
import { minLength } from './checks.ts'
import type { InferOutput, Issue } from './schema.ts'

type Equal<left, right> =
  (<value>() => value extends left ? 1 : 2) extends <value>() => value extends right ? 1 : 2
    ? true
    : false

function expectType<condition extends true>(_value?: condition): void {}

describe('primitives', () => {
  it('validates strings', () => {
    let schema = string()

    assert.deepEqual(schema['~standard'].validate('ok'), { value: 'ok' })
    assert.deepEqual(schema['~standard'].validate(123), {
      issues: [{ message: 'Expected string' }],
    })
  })

  it('validates numbers and rejects NaN and Infinity', () => {
    let schema = number()

    assert.deepEqual(schema['~standard'].validate(42), { value: 42 })
    for (let bad of [Number.NaN, Infinity, -Infinity]) {
      assert.deepEqual(schema['~standard'].validate(bad), {
        issues: [{ message: 'Expected number' }],
      })
    }
  })

  it('validates booleans', () => {
    let schema = boolean()

    assert.deepEqual(schema['~standard'].validate(true), { value: true })
    assert.deepEqual(schema['~standard'].validate('true'), {
      issues: [{ message: 'Expected boolean' }],
    })
  })

  it('validates null and undefined', () => {
    let nullSchema = null_()
    let undefinedSchema = undefined_()

    assert.deepEqual(nullSchema['~standard'].validate(null), { value: null })
    assert.deepEqual(nullSchema['~standard'].validate(undefined), {
      issues: [{ message: 'Expected null' }],
    })
    assert.deepEqual(undefinedSchema['~standard'].validate(undefined), { value: undefined })
    assert.deepEqual(undefinedSchema['~standard'].validate(null), {
      issues: [{ message: 'Expected undefined' }],
    })
  })

  it('validates literals, bigints, and symbols', () => {
    let lit = literal('yes')
    assert.deepEqual(lit['~standard'].validate('yes'), { value: 'yes' })
    assert.deepEqual(lit['~standard'].validate('no'), {
      issues: [{ message: 'Expected literal value' }],
    })

    let big = bigint()
    assert.deepEqual(big['~standard'].validate(42n), { value: 42n })
    assert.deepEqual(big['~standard'].validate(42), {
      issues: [{ message: 'Expected bigint' }],
    })

    let mySymbol = Symbol('test')
    let sym = symbol()
    assert.deepEqual(sym['~standard'].validate(mySymbol), { value: mySymbol })
    assert.deepEqual(sym['~standard'].validate('symbol'), {
      issues: [{ message: 'Expected symbol' }],
    })
  })
})

describe('array', () => {
  it('validates array elements and rejects non-arrays', () => {
    assert.deepEqual(array(number())['~standard'].validate([1, 2, 3]), { value: [1, 2, 3] })
    assert.deepEqual(array(string())['~standard'].validate({ 0: 'a', length: 1 }), {
      issues: [{ message: 'Expected array' }],
    })
  })

  it('preserves explicit undefined elements for sparse inputs', () => {
    let result = array(optional(string()))['~standard'].validate(new Array(1))

    assert.ok(!result.issues)
    assert.ok(0 in result.value)
    assert.equal(result.value[0], undefined)
  })

  it('validates elements yielded by a custom iterator', () => {
    let shorter = ['a', 'b']
    shorter[Symbol.iterator] = () => ['a'].values()
    assert.deepEqual(array(string())['~standard'].validate(shorter), { value: ['a'] })

    let longer = ['a']
    longer[Symbol.iterator] = () => ['a', 'b'].values()
    assert.deepEqual(array(string())['~standard'].validate(longer), { value: ['a', 'b'] })
  })

  it('collects all issues with paths by default and supports abortEarly', () => {
    let schema = array(number())

    assert.deepEqual(schema['~standard'].validate(['a', 'b', 'c']), {
      issues: [
        { message: 'Expected number', path: [0] },
        { message: 'Expected number', path: [1] },
        { message: 'Expected number', path: [2] },
      ],
    })
    assert.deepEqual(
      schema['~standard'].validate(['a', 'b', 'c'], { libraryOptions: { abortEarly: true } }),
      { issues: [{ message: 'Expected number', path: [0] }] },
    )
  })
})

describe('object', () => {
  it('preserves paths passed to and returned by custom child schemas', () => {
    let capturedPath: Issue['path']
    let customOk = createSchema<unknown, string>(function validate(value, context) {
      capturedPath = context.path
      return typeof value === 'string' ? { value } : { issues: [{ message: 'Expected string' }] }
    })
    assert.deepEqual(object({ name: customOk })['~standard'].validate({ name: 'Ada' }), {
      value: { name: 'Ada' },
    })
    assert.deepEqual(capturedPath, ['name'])

    let customErr = createSchema<unknown, never>(function validate(_value, context) {
      return { issues: [{ message: 'Invalid', path: context.path }] }
    })
    assert.deepEqual(object({ name: customErr })['~standard'].validate({ name: 'Ada' }), {
      issues: [{ message: 'Invalid', path: ['name'] }],
    })
  })

  it('preserves custom paths through schema wrappers', () => {
    let custom = createSchema(function validate(_value, context) {
      return { value: context.path }
    })
    let schema = object({
      optional: optional(custom),
      nullable: nullable(custom),
      defaulted: defaulted(custom, []),
      union: union([string(), custom]),
      variant: variant('type', { custom }),
      derived: optional(custom)
        .pipe({ check: () => true })
        .refine(() => true)
        .transform((value) => value),
    })

    assert.deepEqual(
      schema['~standard'].validate({
        optional: 1,
        nullable: 1,
        defaulted: 1,
        union: 1,
        variant: { type: 'custom' },
        derived: 1,
      }),
      {
        value: {
          optional: ['optional'],
          nullable: ['nullable'],
          defaulted: ['defaulted'],
          union: ['union'],
          variant: ['variant'],
          derived: ['derived'],
        },
      },
    )
  })

  it('preserves issues retained by wrapped custom schemas', () => {
    let captured: Issue[] = []
    let custom = createSchema(function validate(_value, context) {
      let issue = { message: 'Invalid', path: context.path }
      captured.push(issue)
      return { issues: [issue] }
    })
    let schema = object({ name: optional(custom), age: nullable(custom) })

    let result = schema['~standard'].validate({ name: 'Ada', age: 37 })

    assert.ok(result.issues)
    assert.deepEqual(captured, [
      { message: 'Invalid', path: ['name'] },
      { message: 'Invalid', path: ['age'] },
    ])
    assert.deepEqual(result.issues, captured)
  })

  it('handles unknown keys according to unknownKeys option', () => {
    assert.deepEqual(
      object({ name: string() })['~standard'].validate({ name: 'Ada', extra: 'x' }),
      {
        value: { name: 'Ada' },
      },
    )
    assert.deepEqual(
      object({ name: string() }, { unknownKeys: 'passthrough' })['~standard'].validate({
        name: 'Ada',
        extra: 'x',
      }),
      { value: { name: 'Ada', extra: 'x' } },
    )
    assert.deepEqual(
      object({ name: string() }, { unknownKeys: 'error' })['~standard'].validate({
        name: 'Ada',
        extra: 'x',
      }),
      { issues: [{ message: 'Unknown key', path: ['extra'] }] },
    )
  })

  it('preserves special passthrough and declared keys as own fields', () => {
    let passthroughInput = { name: 'Ada', ['__proto__']: 'label' }
    let passthrough = object({ name: string() }, { unknownKeys: 'passthrough' })[
      '~standard'
    ].validate(passthroughInput)
    assert.ok(!passthrough.issues)
    assert.deepEqual(passthrough.value, passthroughInput)
    assert.equal(Object.hasOwn(passthrough.value, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(passthrough.value), Object.prototype)

    let declaredInput = { ['__proto__']: 'label' }
    let declared = object({ ['__proto__']: string() })['~standard'].validate(declaredInput)
    assert.ok(!declared.issues)
    assert.deepEqual(declared.value, declaredInput)
    assert.equal(Object.hasOwn(declared.value, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(declared.value), Object.prototype)
  })

  it('rejects non-object values', () => {
    let schema = object({ name: string() })

    for (let bad of ['not-object', ['a', 'b'], null]) {
      assert.deepEqual(schema['~standard'].validate(bad), {
        issues: [{ message: 'Expected object' }],
      })
    }
  })

  it('validates nested objects with paths', () => {
    let schema = object({ user: object({ profile: object({ email: string() }) }) })

    assert.deepEqual(schema['~standard'].validate({ user: { profile: { email: 123 } } }), {
      issues: [{ message: 'Expected string', path: ['user', 'profile', 'email'] }],
    })
  })

  it('collects all issues by default and supports abortEarly', () => {
    let schema = object({ name: string(), age: number() })

    assert.deepEqual(schema['~standard'].validate({ name: 123, age: 'x' }), {
      issues: [
        { message: 'Expected string', path: ['name'] },
        { message: 'Expected number', path: ['age'] },
      ],
    })
    assert.deepEqual(
      schema['~standard'].validate(
        { name: 123, age: 'x' },
        { libraryOptions: { abortEarly: true } },
      ),
      { issues: [{ message: 'Expected string', path: ['name'] }] },
    )
  })

  it('does not include undefined values unless present in input', () => {
    let schema = object({ a: optional(string()), b: string() })
    let omitted = schema['~standard'].validate({ b: 'hello' })
    let explicit = schema['~standard'].validate({ a: undefined, b: 'hello' })

    assert.ok(!omitted.issues)
    assert.equal(Object.hasOwn(omitted.value, 'a'), false)
    assert.deepEqual(omitted.value, { b: 'hello' })

    assert.ok(!explicit.issues)
    assert.equal(Object.hasOwn(explicit.value, 'a'), true)
    assert.equal(explicit.value.a, undefined)
  })
})

describe('modifiers', () => {
  it('supports optional values', () => {
    let schema = optional(string())

    assert.deepEqual(schema['~standard'].validate(undefined), { value: undefined })
    assert.deepEqual(schema['~standard'].validate('hello'), { value: 'hello' })
    assert.deepEqual(schema['~standard'].validate(123), {
      issues: [{ message: 'Expected string' }],
    })
  })

  it('supports defaulted values and functions', () => {
    let staticSchema = defaulted(number(), 0)
    assert.deepEqual(staticSchema['~standard'].validate(undefined), { value: 0 })
    assert.deepEqual(staticSchema['~standard'].validate(42), { value: 42 })
    assert.deepEqual(staticSchema['~standard'].validate('not-a-number'), {
      issues: [{ message: 'Expected number' }],
    })

    let callCount = 0
    let fnSchema = defaulted(number(), () => ++callCount)
    assert.deepEqual(fnSchema['~standard'].validate(undefined), { value: 1 })
    assert.deepEqual(fnSchema['~standard'].validate(undefined), { value: 2 })
  })

  it('supports nullable values', () => {
    let schema = nullable(string())

    assert.deepEqual(schema['~standard'].validate(null), { value: null })
    assert.deepEqual(schema['~standard'].validate('hello'), { value: 'hello' })
    assert.deepEqual(schema['~standard'].validate(123), {
      issues: [{ message: 'Expected string' }],
    })
  })

  it('supports refine predicates and custom messages', () => {
    let defaultMsg = number().refine((value) => value > 0)
    assert.deepEqual(defaultMsg['~standard'].validate(1), { value: 1 })
    assert.deepEqual(defaultMsg['~standard'].validate(-1), {
      issues: [{ message: 'Refinement failed' }],
    })

    let customMsg = number().refine((value) => value > 0, 'Must be positive')
    assert.deepEqual(customMsg['~standard'].validate(-1), {
      issues: [{ message: 'Must be positive' }],
    })
  })

  it('supports transform functions', () => {
    let schema = number().transform((n) => n.toString())
    expectType<Equal<InferOutput<typeof schema>, string>>()

    assert.deepEqual(schema['~standard'].validate(42), { value: '42' })
    assert.deepEqual(schema['~standard'].validate('not-a-number'), {
      issues: [{ message: 'Expected number' }],
    })
  })
})

describe('tuple', () => {
  it('validates tuples, enforces length, and reports element paths', () => {
    let schema = tuple([string(), number()])

    assert.deepEqual(schema['~standard'].validate(['hello', 42]), { value: ['hello', 42] })
    assert.deepEqual(schema['~standard'].validate('not-array'), {
      issues: [{ message: 'Expected array' }],
    })
    assert.deepEqual(schema['~standard'].validate([123]), {
      issues: [{ message: 'Expected tuple length 2' }, { message: 'Expected string', path: [0] }],
    })
    assert.deepEqual(schema['~standard'].validate(['a', 1, 'extra']), {
      issues: [{ message: 'Expected tuple length 2' }],
    })
    assert.deepEqual(schema['~standard'].validate(['ok', 'not-a-number']), {
      issues: [{ message: 'Expected number', path: [1] }],
    })
  })
})

describe('union', () => {
  it('preserves paths from every failing nested variant', () => {
    let schema = object({
      value: union([string(), object({ name: string(), age: number() }), array(number())]),
      other: number(),
    })

    let result = schema['~standard'].validate({ value: { name: 123, age: 'bad' }, other: 'bad' })

    assert.ok(result.issues)
    assert.deepEqual(
      result.issues.map((issue) => issue.path),
      [['value'], ['value', 'name'], ['value', 'age'], ['value'], ['other']],
    )
  })

  it('returns the first matching variant, collects issues, and supports abortEarly', () => {
    let schema = union([string(), number()])

    assert.deepEqual(schema['~standard'].validate(123), { value: 123 })
    assert.deepEqual(schema['~standard'].validate(false), {
      issues: [{ message: 'Expected string' }, { message: 'Expected number' }],
    })
    assert.deepEqual(
      schema['~standard'].validate(false, { libraryOptions: { abortEarly: true } }),
      { issues: [{ message: 'Expected string' }] },
    )
    assert.deepEqual(union([])['~standard'].validate('anything'), {
      issues: [{ message: 'No union variant matched' }],
    })
  })
})

describe('record', () => {
  it('validates record entries and empty records', () => {
    let schema = record(string(), number())

    assert.deepEqual(schema['~standard'].validate({ a: 1, b: 2 }), { value: { a: 1, b: 2 } })
    assert.deepEqual(schema['~standard'].validate({}), { value: {} })
  })

  it('preserves special keys produced by transforms as own entries', () => {
    let schema = record(
      string().transform((key) => key.toLowerCase()),
      number(),
    )
    let result = schema['~standard'].validate({ __PROTO__: 1 })

    assert.ok(!result.issues)
    assert.deepEqual(result.value, { ['__proto__']: 1 })
    assert.equal(Object.hasOwn(result.value, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(result.value), Object.prototype)
  })

  it('ignores inherited prototype properties', () => {
    let schema = record(string(), number())
    let input = Object.assign(Object.create({ inherited: 'not-a-number' }), { own: 1 })

    assert.deepEqual(schema['~standard'].validate(input), { value: { own: 1 } })
  })

  it('validates record keys and values with paths and rejects non-objects', () => {
    let schema = record(
      string().refine((s) => s.includes('@')),
      number(),
    )

    assert.deepEqual(schema['~standard'].validate({ 'a@b': 'nope' }), {
      issues: [{ message: 'Expected number', path: ['a@b'] }],
    })
    assert.deepEqual(schema['~standard'].validate({ 'not-an-email': 1 }), {
      issues: [{ message: 'Refinement failed', path: ['not-an-email'] }],
    })
    for (let bad of [[1, 2], null, 'string']) {
      assert.deepEqual(schema['~standard'].validate(bad), {
        issues: [{ message: 'Expected object' }],
      })
    }
  })
})

describe('map', () => {
  it('validates map entries, empty maps, and non-string keys', () => {
    let schema = map(string(), number())
    let result = schema['~standard'].validate(
      new Map([
        ['a', 1],
        ['b', 2],
      ]),
    )
    assert.ok(!result.issues)
    assert.ok(result.value instanceof Map)
    assert.deepEqual(
      [...result.value],
      [
        ['a', 1],
        ['b', 2],
      ],
    )

    let empty = schema['~standard'].validate(new Map())
    assert.ok(!empty.issues)
    assert.equal(empty.value.size, 0)

    let numeric = map(number(), string())['~standard'].validate(
      new Map([
        [1, 'one'],
        [2, 'two'],
      ]),
    )
    assert.ok(!numeric.issues)
    assert.deepEqual(
      [...numeric.value],
      [
        [1, 'one'],
        [2, 'two'],
      ],
    )
  })

  it('validates map keys and values with paths and rejects non-Maps', () => {
    let schema = map(
      string().refine((s) => s.includes('@')),
      number(),
    )

    assert.deepEqual(schema['~standard'].validate(new Map([['a@b', 'nope']])), {
      issues: [{ message: 'Expected number', path: ['a@b'] }],
    })
    assert.deepEqual(schema['~standard'].validate(new Map([['not-an-email', 1]])), {
      issues: [{ message: 'Refinement failed', path: ['not-an-email'] }],
    })
    for (let bad of [{ a: 1 }, [1, 2], null]) {
      assert.deepEqual(schema['~standard'].validate(bad), {
        issues: [{ message: 'Expected Map' }],
      })
    }
  })
})

describe('set', () => {
  it('validates set values, empty sets, and complex objects', () => {
    let result = set(number())['~standard'].validate(new Set([1, 2, 3]))
    assert.ok(!result.issues)
    assert.ok(result.value instanceof Set)
    assert.deepEqual([...result.value], [1, 2, 3])

    let empty = set(string())['~standard'].validate(new Set())
    assert.ok(!empty.issues)
    assert.equal(empty.value.size, 0)

    let complex = set(object({ id: number() }))['~standard'].validate(
      new Set([{ id: 1, extra: true }, { id: 2 }]),
    )
    assert.ok(!complex.issues)
    assert.deepEqual([...complex.value], [{ id: 1 }, { id: 2 }])
  })

  it('collects all issues with paths and rejects non-Sets', () => {
    let schema = set(number())

    assert.deepEqual(schema['~standard'].validate(new Set(['a', 'b', 'c'])), {
      issues: [
        { message: 'Expected number', path: [0] },
        { message: 'Expected number', path: [1] },
        { message: 'Expected number', path: [2] },
      ],
    })
    for (let bad of [[1, 2, 3], { a: 1 }, null]) {
      assert.deepEqual(schema['~standard'].validate(bad), {
        issues: [{ message: 'Expected Set' }],
      })
    }
  })
})

describe('any', () => {
  it('accepts and preserves any value', () => {
    let schema = any()
    let obj = { nested: true }

    for (let value of ['hello', 42, null, undefined, [1, 2]]) {
      assert.deepEqual(schema['~standard'].validate(value), { value })
    }
    let result = schema['~standard'].validate(obj)
    assert.ok(!result.issues)
    assert.equal(result.value, obj)
  })
})

describe('enum_', () => {
  it('validates string and numeric enums with strict equality', () => {
    let strings = enum_(['active', 'inactive'])
    assert.deepEqual(strings['~standard'].validate('active'), { value: 'active' })
    assert.deepEqual(strings['~standard'].validate('deleted'), {
      issues: [{ message: 'Expected one of: active, inactive' }],
    })

    let numbers = enum_([0, 1, 2])
    assert.deepEqual(numbers['~standard'].validate(1), { value: 1 })
    assert.deepEqual(numbers['~standard'].validate(3), {
      issues: [{ message: 'Expected one of: 0, 1, 2' }],
    })
    assert.deepEqual(numbers['~standard'].validate('1'), {
      issues: [{ message: 'Expected one of: 0, 1, 2' }],
    })
  })

  it('infers literal types without as const', () => {
    let stringEnum = enum_(['active', 'inactive', 'pending'])
    expectType<Equal<InferOutput<typeof stringEnum>, 'active' | 'inactive' | 'pending'>>()

    let numericEnum = enum_([0, 1, 2])
    expectType<Equal<InferOutput<typeof numericEnum>, 0 | 1 | 2>>()
  })
})

describe('instanceof_', () => {
  it('validates built-in, custom, and subclass instances and reports nested paths', () => {
    let date = new Date()
    let dateResult = instanceof_(Date)['~standard'].validate(date)
    assert.ok(!dateResult.issues)
    assert.equal(dateResult.value, date)
    assert.deepEqual(instanceof_(Date)['~standard'].validate('2025-01-01'), {
      issues: [{ message: 'Expected instance of Date' }],
    })

    class Base {}
    class Child extends Base {
      value = 42
    }
    let child = new Child()
    let customResult = instanceof_(Base)['~standard'].validate(child)
    assert.ok(!customResult.issues)
    assert.equal(customResult.value, child)
    assert.deepEqual(instanceof_(Child)['~standard'].validate({ value: 42 }), {
      issues: [{ message: 'Expected instance of Child' }],
    })

    assert.deepEqual(
      object({ created: instanceof_(Date) })['~standard'].validate({ created: 'x' }),
      {
        issues: [{ message: 'Expected instance of Date', path: ['created'] }],
      },
    )
  })
})

describe('modifiers (composition)', () => {
  it('preserves paths for custom check and refine messages', () => {
    let schema = object({
      name: string().pipe({ check: () => false, message: 'Invalid name' }),
      age: number().refine((value) => value > 0, 'Must be positive'),
    })

    assert.deepEqual(schema['~standard'].validate({ name: 'Ada', age: -1 }), {
      issues: [
        { message: 'Invalid name', path: ['name'] },
        { message: 'Must be positive', path: ['age'] },
      ],
    })
  })

  it('defaulted fills missing and explicit undefined keys in objects', () => {
    let schema = object({ name: string(), role: defaulted(string(), 'user') })

    assert.deepEqual(schema['~standard'].validate({ name: 'Ada' }), {
      value: { name: 'Ada', role: 'user' },
    })
    assert.deepEqual(schema['~standard'].validate({ name: 'Ada', role: undefined }), {
      value: { name: 'Ada', role: 'user' },
    })
  })

  it('chains pipe, refine, and transform in any order', () => {
    let pipeThenRefine = string()
      .pipe(minLength(3))
      .refine((s) => s.startsWith('a'), 'Must start with a')
    assert.deepEqual(pipeThenRefine['~standard'].validate('abc'), { value: 'abc' })
    assert.deepEqual(pipeThenRefine['~standard'].validate('ab'), {
      issues: [{ message: 'Expected at least 3 characters' }],
    })
    assert.deepEqual(pipeThenRefine['~standard'].validate('bcd'), {
      issues: [{ message: 'Must start with a' }],
    })

    let refineThenPipe = string()
      .refine((s) => s.startsWith('a'), 'Must start with a')
      .pipe(minLength(3))
    assert.deepEqual(refineThenPipe['~standard'].validate('abc'), { value: 'abc' })
    assert.deepEqual(refineThenPipe['~standard'].validate('bcd'), {
      issues: [{ message: 'Must start with a' }],
    })
    assert.deepEqual(refineThenPipe['~standard'].validate('ab'), {
      issues: [{ message: 'Expected at least 3 characters' }],
    })

    let transformThenRefine = number()
      .transform((n) => n.toString())
      .refine((s) => s.length === 2, 'Must be two digits')
    assert.deepEqual(transformThenRefine['~standard'].validate(42), { value: '42' })
    assert.deepEqual(transformThenRefine['~standard'].validate(7), {
      issues: [{ message: 'Must be two digits' }],
    })

    let refineThenTransform = number()
      .refine((n) => n > 0, 'Must be positive')
      .transform((n) => n.toString())
    assert.deepEqual(refineThenTransform['~standard'].validate(42), { value: '42' })
    assert.deepEqual(refineThenTransform['~standard'].validate(-1), {
      issues: [{ message: 'Must be positive' }],
    })
  })
})
