import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { coerceBigint, coerceBoolean, coerceDate, coerceNumber, coerceString } from './coerce.ts'

describe('coerce', () => {
  it('coerces numbers from strings and passes through finite numbers', () => {
    let schema = coerceNumber()

    assert.deepEqual(schema['~standard'].validate('42'), { value: 42 })
    assert.deepEqual(schema['~standard'].validate(' 3.5 '), { value: 3.5 })
    assert.deepEqual(schema['~standard'].validate(3.14), { value: 3.14 })
  })

  it('rejects non-finite, empty, and non-numeric values for coerceNumber', () => {
    let schema = coerceNumber()

    for (let bad of [
      Infinity,
      -Infinity,
      NaN,
      'Infinity',
      '-Infinity',
      'NaN',
      'nope',
      '',
      '   ',
      null,
      true,
      [],
    ]) {
      assert.deepEqual(schema['~standard'].validate(bad), {
        issues: [{ message: 'Expected number' }],
      })
    }
  })

  it('coerces booleans from strings and passes through booleans', () => {
    let schema = coerceBoolean()

    assert.deepEqual(schema['~standard'].validate('true'), { value: true })
    assert.deepEqual(schema['~standard'].validate('FALSE'), { value: false })
    assert.deepEqual(schema['~standard'].validate('  TRUE  '), { value: true })
    assert.deepEqual(schema['~standard'].validate(true), { value: true })
    assert.deepEqual(schema['~standard'].validate(false), { value: false })

    for (let bad of ['yes', 1, {}]) {
      assert.deepEqual(schema['~standard'].validate(bad), {
        issues: [{ message: 'Expected boolean' }],
      })
    }
  })

  it('coerces dates from strings and passes through valid Date instances', () => {
    let schema = coerceDate()

    let ok = schema['~standard'].validate('2025-01-01T00:00:00Z')
    assert.ok(!ok.issues)
    assert.ok(ok.value instanceof Date)
    assert.equal(ok.value.toISOString(), '2025-01-01T00:00:00.000Z')

    let input = new Date('2025-06-15')
    let passthrough = schema['~standard'].validate(input)
    assert.ok(!passthrough.issues)
    assert.equal(passthrough.value, input)

    for (let bad of ['not-a-date', '', new Date('invalid'), 1234567890, {}]) {
      assert.deepEqual(schema['~standard'].validate(bad), {
        issues: [{ message: 'Expected date' }],
      })
    }
  })

  it('coerces bigints from strings, integers, and bigints', () => {
    let schema = coerceBigint()

    assert.deepEqual(schema['~standard'].validate('9007199254740993'), {
      value: BigInt('9007199254740993'),
    })
    assert.deepEqual(schema['~standard'].validate(10), { value: 10n })
    assert.deepEqual(schema['~standard'].validate(999n), { value: 999n })
  })

  it('enforces maximum length on bigint strings including surrounding whitespace', () => {
    let schema = coerceBigint()

    assert.deepEqual(schema['~standard'].validate('42'.padStart(4_096, '0')), { value: 42n })
    assert.deepEqual(schema['~standard'].validate('42'.padStart(4_097, '0')), {
      issues: [{ message: 'Expected bigint string of at most 4096 characters' }],
    })
    assert.deepEqual(schema['~standard'].validate('42'.padStart(4_097, ' ')), {
      issues: [{ message: 'Expected bigint string of at most 4096 characters' }],
    })
  })

  it('rejects invalid and non-integer values for coerceBigint', () => {
    let schema = coerceBigint()

    for (let bad of [1.5, '   ', '12.5', Infinity, -Infinity, NaN, null, true]) {
      assert.deepEqual(schema['~standard'].validate(bad), {
        issues: [{ message: 'Expected bigint' }],
      })
    }
  })

  it('coerces strings from primitives and rejects nullish or object values', () => {
    let schema = coerceString()

    assert.deepEqual(schema['~standard'].validate('hello'), { value: 'hello' })
    assert.deepEqual(schema['~standard'].validate(5), { value: '5' })
    assert.deepEqual(schema['~standard'].validate(false), { value: 'false' })
    assert.deepEqual(schema['~standard'].validate(7n), { value: '7' })
    assert.deepEqual(schema['~standard'].validate(Symbol('test')), { value: 'Symbol(test)' })

    for (let bad of [null, undefined, [1, 2], { a: 1 }]) {
      assert.deepEqual(schema['~standard'].validate(bad), {
        issues: [{ message: 'Expected string' }],
      })
    }
  })
})
