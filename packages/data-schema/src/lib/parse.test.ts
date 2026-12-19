import * as vm from 'node:vm'
import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import type { StandardSchemaV1 } from '@standard-schema/spec'

import { minLength } from './checks.ts'
import { number, object, parse, parseSafe, string, ValidationError } from './schema.ts'
import type { ErrorMapContext } from './schema.ts'

describe('parse', () => {
  it('returns validated output', () => {
    let schema = object({ name: string(), age: number() })
    assert.deepEqual(parse(schema, { name: 'Ada', age: 37 }), { name: 'Ada', age: 37 })
  })

  it('throws ValidationError with issues and forwards parse options', () => {
    let schema = object({ name: string(), age: number() })

    assert.throws(
      () => parse(schema, { name: 123, age: 'x' }),
      (error: unknown) => {
        assert.ok(error instanceof ValidationError)
        assert.deepEqual(error.issues, [
          { message: 'Expected string', path: ['name'] },
          { message: 'Expected number', path: ['age'] },
        ])
        return true
      },
    )

    assert.throws(
      () =>
        parse(
          schema,
          { name: 123, age: 'x' },
          {
            abortEarly: true,
            errorMap: (context) =>
              context.code === 'type.string' ? 'Name must be text' : undefined,
          },
        ),
      (error: unknown) => {
        assert.ok(error instanceof ValidationError)
        assert.deepEqual(error.issues, [{ message: 'Name must be text', path: ['name'] }])
        return true
      },
    )
  })

  it('throws a TypeError for async schemas', () => {
    let schema: StandardSchemaV1<unknown, string> = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: async (value) => ({ value: String(value) }),
      },
    }

    assert.throws(
      () => parse(schema, 'a'),
      new TypeError('parse() and parseSafe() do not support async schemas'),
    )
  })

  it('does not leave an unhandled rejection when an async schema rejects', async () => {
    let schema: StandardSchemaV1<unknown, string> = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: async () => {
          throw new Error('Validation service unavailable')
        },
      },
    }
    let unhandled: unknown[] = []
    let onUnhandledRejection = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandledRejection)

    try {
      assert.throws(() => parse(schema, 'a'), TypeError)
      await new Promise((resolve) => setTimeout(resolve, 10))
    } finally {
      process.off('unhandledRejection', onUnhandledRejection)
    }

    assert.deepEqual(unhandled, [])
  })
})

describe('parseSafe', () => {
  it('returns success with value', () => {
    let schema = object({ name: string(), age: number() })
    let result = parseSafe(schema, { name: 'Ada', age: 37 })

    assert.ok(result.success)
    assert.deepEqual(result.value, { name: 'Ada', age: 37 })
  })

  it('returns issues on failure', () => {
    let schema = object({ name: string(), age: number() })
    let result = parseSafe(schema, { name: 123, age: 'x' })

    assert.ok(!result.success)
    assert.deepEqual(result.issues, [
      { message: 'Expected string', path: ['name'] },
      { message: 'Expected number', path: ['age'] },
    ])
  })

  it('throws a TypeError for async schemas', () => {
    let schema: StandardSchemaV1<unknown, string> = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: async () => ({ issues: [{ message: 'Invalid' }] }),
      },
    }

    assert.throws(
      () => parseSafe(schema, 'a'),
      new TypeError('parse() and parseSafe() do not support async schemas'),
    )
  })

  it('throws a TypeError for promises from another realm', () => {
    let schema: StandardSchemaV1<unknown, string> = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: () => vm.runInNewContext('Promise.resolve({ value: "a" })'),
      },
    }

    assert.throws(
      () => parseSafe(schema, 'a'),
      new TypeError('parse() and parseSafe() do not support async schemas'),
    )
  })

  it('supports abortEarly option', () => {
    let schema = object({ name: string(), age: number() })
    let result = parseSafe(schema, { name: 123, age: 'x' }, { abortEarly: true })

    assert.ok(!result.success)
    assert.deepEqual(result.issues, [{ message: 'Expected string', path: ['name'] }])
  })

  it('supports errorMap for custom issue messages', () => {
    let schema = object({ name: string(), age: number() })
    let result = parseSafe(
      schema,
      { name: 123, age: 'x' },
      {
        errorMap(context) {
          if (context.code === 'type.string') {
            return 'Expected text input'
          }

          return undefined
        },
      },
    )

    assert.ok(!result.success)
    assert.equal(result.issues[0].message, 'Expected text input')
    assert.equal(result.issues[1].message, 'Expected number')
  })

  it('passes locale and values to errorMap', () => {
    let schema = string().pipe(minLength(3))
    let captured: { code: string; locale: string | undefined; values: unknown } | undefined

    let result = parseSafe(schema, 'ab', {
      locale: 'es',
      errorMap(context) {
        captured = {
          code: context.code,
          locale: context.locale,
          values: context.values,
        }

        if (context.code === 'string.min_length') {
          return (
            'Debe tener al menos ' + String((context.values as { min: number }).min) + ' caracteres'
          )
        }
      },
    })

    assert.ok(!result.success)
    assert.equal(result.issues[0].message, 'Debe tener al menos 3 caracteres')
    assert.deepEqual(captured, {
      code: 'string.min_length',
      locale: 'es',
      values: { min: 3 },
    })
  })

  it('preserves paths in retained error map contexts', () => {
    let captured: ErrorMapContext[] = []
    let schema = object({
      user: object({
        name: string(),
        nickname: string().pipe(minLength(3)),
        age: number().refine((value) => value >= 0),
      }),
    })

    let result = parseSafe(
      schema,
      { user: { name: 123, nickname: 'a', age: -1 } },
      {
        errorMap(context) {
          captured.push(context)
        },
      },
    )

    assert.ok(!result.success)
    assert.deepEqual(
      captured.map((context) => context.path),
      [
        ['user', 'name'],
        ['user', 'nickname'],
        ['user', 'age'],
      ],
    )
    assert.deepEqual(
      result.issues.map((issue) => issue.path),
      [
        ['user', 'name'],
        ['user', 'nickname'],
        ['user', 'age'],
      ],
    )
  })

  it('preserves explicit and empty refinement messages without calling errorMap', () => {
    let explicit = string().refine(() => false, 'Original message')
    assert.deepEqual(
      parseSafe(explicit, 'value', {
        errorMap() {
          throw new Error('Explicit refinement messages must bypass errorMap')
        },
      }),
      { success: false, issues: [{ message: 'Original message' }] },
    )

    let empty = string().refine(() => false, '')
    assert.deepEqual(parseSafe(empty, 'value', { errorMap: () => 'Mapped message' }), {
      success: false,
      issues: [{ message: '' }],
    })
  })

  it('maps refinements without explicit messages and falls back when the map declines', () => {
    let schema = string().refine(() => false)
    let result = parseSafe(schema, 'value', {
      errorMap({ code, defaultMessage }) {
        assert.equal(code, 'refine.failed')
        assert.equal(defaultMessage, 'Refinement failed')
        return 'Mapped message'
      },
    })
    assert.deepEqual(result, { success: false, issues: [{ message: 'Mapped message' }] })
    assert.deepEqual(parseSafe(schema, 'value', { errorMap: () => undefined }), {
      success: false,
      issues: [{ message: 'Refinement failed' }],
    })
  })

  it('preserves uncoded check messages and defaults without calling errorMap', () => {
    let withMessage = string().pipe({ check: () => false, message: 'Original check' })
    assert.deepEqual(
      parseSafe(withMessage, 'value', {
        errorMap() {
          throw new Error('Uncoded checks must bypass errorMap')
        },
      }),
      { success: false, issues: [{ message: 'Original check' }] },
    )

    let withDefault = string().pipe({ check: () => false })
    assert.deepEqual(parseSafe(withDefault, 'value', { errorMap: () => 'Mapped check' }), {
      success: false,
      issues: [{ message: 'Check failed' }],
    })
  })

  it('continues mapping coded checks with explicit messages', () => {
    let schema = string().pipe({
      check: () => false,
      code: 'username.reserved',
      message: 'Original check',
    })
    let result = parseSafe(schema, 'value', {
      errorMap({ code, defaultMessage }) {
        assert.equal(code, 'username.reserved')
        assert.equal(defaultMessage, 'Original check')
        return 'Mapped check'
      },
    })
    assert.ok(!result.success)
    assert.equal(result.issues[0].message, 'Mapped check')
  })
})
