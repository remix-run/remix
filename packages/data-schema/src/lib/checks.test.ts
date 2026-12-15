import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { email, max, maxLength, min, minLength, url } from './checks.ts'
import * as s from '../index.ts'
import { defaulted, number, object, optional, string } from '../index.ts'
import { getSchemaMetadata } from '../experimental.ts'
import type { InferOutput, Schema } from './schema.ts'

type Equal<left, right> =
  (<value>() => value extends left ? 1 : 2) extends <value>() => value extends right ? 1 : 2
    ? true
    : false

function expectType<condition extends true>(_value?: condition): void {}

describe('checks', () => {
  it('exposes code and values for message mapping', () => {
    let minLengthCheck = minLength(2)
    let maxLengthCheck = maxLength(4)

    assert.equal(minLengthCheck.code, 'string.min_length')
    assert.deepEqual(minLengthCheck.values, { min: 2 })
    assert.equal(maxLengthCheck.code, 'string.max_length')
    assert.deepEqual(maxLengthCheck.values, { max: 4 })
  })

  it('supports common string checks', () => {
    let schema = string().pipe(minLength(2), maxLength(4))

    assert.deepEqual(schema['~standard'].validate('ab'), { value: 'ab' })
    assert.deepEqual(schema['~standard'].validate('test'), { value: 'test' })
    assert.deepEqual(schema['~standard'].validate('a'), {
      issues: [{ message: 'Expected at least 2 characters' }],
    })
    assert.deepEqual(schema['~standard'].validate('toolong'), {
      issues: [{ message: 'Expected at most 4 characters' }],
    })
  })

  it('supports email checks', () => {
    let schema = string().pipe(email())

    assert.deepEqual(schema['~standard'].validate('user@example.com'), {
      value: 'user@example.com',
    })
    for (let invalid of ['not-an-email', 'user @example.com', 'user@example']) {
      assert.deepEqual(schema['~standard'].validate(invalid), {
        issues: [{ message: 'Expected valid email' }],
      })
    }
  })

  it('supports url checks', () => {
    let schema = string().pipe(url())

    assert.deepEqual(schema['~standard'].validate('https://example.com'), {
      value: 'https://example.com',
    })
    assert.deepEqual(schema['~standard'].validate('not-a-url'), {
      issues: [{ message: 'Expected valid URL' }],
    })
  })

  it('supports number checks', () => {
    let schema = number().pipe(min(3), max(5))

    assert.deepEqual(schema['~standard'].validate(3), { value: 3 })
    assert.deepEqual(schema['~standard'].validate(5), { value: 5 })
    assert.deepEqual(schema['~standard'].validate(2), {
      issues: [{ message: 'Expected number greater than or equal to 3' }],
    })
    assert.deepEqual(schema['~standard'].validate(6), {
      issues: [{ message: 'Expected number less than or equal to 5' }],
    })
  })
})

describe('getSchemaMetadata', () => {
  it('exposes original object fields through experimental metadata only', () => {
    let fields = { name: string().pipe(minLength(2)), age: number() }
    let schema = object(fields)
    let metadata = getSchemaMetadata(schema)
    assert.equal(metadata.shape, fields)
    assert.equal(metadata.shape.name, fields.name)
    assert.equal(Object.hasOwn(schema, 'shape'), false)
    assert.equal(Object.hasOwn(schema, '~shape'), false)
    assert.equal('getSchemaMetadata' in s, false)
    let plainSchema: Schema<unknown, { name: string; age: number }> = schema
    expectType<Equal<InferOutput<typeof schema>, { name: string; age: number }>>()
    expectType<Equal<typeof metadata.shape.name, Schema<unknown, string>>>()
    expectType<Equal<typeof metadata.shape.age, Schema<unknown, number>>>()
    expectType<Equal<typeof plainSchema, Schema<unknown, { name: string; age: number }>>>()
    assert.deepEqual(getSchemaMetadata(metadata.shape.name).checks, [
      { code: 'string.min_length', values: { min: 2 } },
    ])
  })
  it('exposes domain check metadata without HTML attributes', () => {
    let metadata = getSchemaMetadata(string().pipe(minLength(2), maxLength(50)))
    expectType<Equal<typeof metadata.shape, Record<string, Schema<any, any>> | undefined>>()
    assert.deepEqual(metadata.checks, [
      { code: 'string.min_length', values: { min: 2 } },
      { code: 'string.max_length', values: { max: 50 } },
    ])
    assert.equal(metadata.acceptsUndefined, undefined)
  })

  it('preserves metadata through optional schemas and refinements', () => {
    let schema = optional(string().pipe(minLength(2)))
      .refine((value) => value !== 'admin')
      .transform((value) => value?.trim())
    let metadata = getSchemaMetadata(schema)
    assert.equal(metadata.acceptsUndefined, true)
    assert.deepEqual(metadata.checks, [{ code: 'string.min_length', values: { min: 2 } }])
    let transformed = optional(
      string()
        .pipe(minLength(2))
        .transform((value) => value.repeat(2))
        .pipe(maxLength(10)),
    ).refine((value) => value !== 'admin')
    let transformedMetadata = getSchemaMetadata(transformed)
    assert.deepEqual(transformedMetadata.checks, [
      { code: 'string.min_length', values: { min: 2 } },
      { code: 'string.max_length', values: { max: 10 } },
    ])
    assert.deepEqual(transformedMetadata.inputChecks, [
      { code: 'string.min_length', values: { min: 2 } },
    ])
  })

  it('inspects defaulted schemas without evaluating their defaults', () => {
    let calls = 0
    let schema = defaulted(string(), () => {
      calls++
      return 'guest'
    })
    assert.equal(getSchemaMetadata(schema).acceptsUndefined, true)
    assert.equal(calls, 0)
  })
})
