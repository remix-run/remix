import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { string } from './schema.ts'

describe('pipe', () => {
  it('runs checks in order and stops at the first failure', () => {
    let calls: string[] = []
    let schema = string().pipe(
      {
        check(value) {
          calls.push('first')
          return value.length >= 2
        },
        message: 'Too short',
      },
      {
        check(value) {
          calls.push('second')
          return value.startsWith('a')
        },
        message: 'Must start with a',
      },
    )

    assert.deepEqual(schema['~standard'].validate('x'), { issues: [{ message: 'Too short' }] })
    assert.deepEqual(calls, ['first'])

    calls = []
    assert.deepEqual(schema['~standard'].validate('bc'), {
      issues: [{ message: 'Must start with a' }],
    })
    assert.deepEqual(calls, ['first', 'second'])

    calls = []
    assert.deepEqual(schema['~standard'].validate('ab'), { value: 'ab' })
    assert.deepEqual(calls, ['first', 'second'])
  })

  it('skips checks when the base schema fails', () => {
    let called = false
    let schema = string().pipe({
      check() {
        called = true
        return true
      },
    })

    assert.deepEqual(schema['~standard'].validate(123), {
      issues: [{ message: 'Expected string' }],
    })
    assert.equal(called, false)
  })

  it('returns the same schema when called with no checks', () => {
    let base = string()
    let piped = base.pipe()

    assert.equal(piped, base)
    assert.deepEqual(piped['~standard'].validate('ok'), { value: 'ok' })
  })
})
