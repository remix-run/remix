import * as assert from '@remix-run/assert'
import { describe, it } from '../../lib/framework.ts'

describe('test failure output', () => {
  it('has different values', () => {
    assert.deepEqual({ published: false, text: '' }, { published: false, text: undefined })
  })

  it('has circular values', () => {
    let actual = { value: 1, self: {} }
    actual.self = actual
    assert.deepEqual(actual, { value: 2 })
  })

  it('throws a regular error', () => {
    throw new Error('Fixture error')
  })
})
