import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { literal, number, object, string, variant } from './schema.ts'
import type { InferOutput } from './schema.ts'

type Equal<left, right> =
  (<value>() => value extends left ? 1 : 2) extends <value>() => value extends right ? 1 : 2
    ? true
    : false

function expectType<condition extends true>(_value?: condition): void {}

describe('variant', () => {
  it('infers literal discriminator values and validates matching variants', () => {
    let schema = variant('type', {
      created: object({ type: literal('created'), id: string() }),
      updated: object({ type: literal('updated'), id: string(), version: number() }),
    })

    expectType<
      Equal<
        InferOutput<typeof schema>,
        { type: 'created'; id: string } | { type: 'updated'; id: string; version: number }
      >
    >()

    assert.deepEqual(schema['~standard'].validate({ type: 'created', id: 'a' }), {
      value: { type: 'created', id: 'a' },
    })
    assert.deepEqual(schema['~standard'].validate({ type: 'updated', id: 'b', version: 2 }), {
      value: { type: 'updated', id: 'b', version: 2 },
    })
  })

  it('rejects missing, unknown, prototype-inherited, and non-key discriminators', () => {
    let schema = variant('type', {
      created: object({ type: literal('created'), id: string() }),
    })

    assert.deepEqual(schema['~standard'].validate({ id: 'a' }), {
      issues: [{ message: 'Expected discriminator', path: ['type'] }],
    })

    for (let type of ['other', 'toString', '__proto__', null]) {
      assert.deepEqual(schema['~standard'].validate({ type, id: 'a' }), {
        issues: [{ message: 'Unknown discriminator', path: ['type'] }],
      })
    }
  })

  it('rejects non-object inputs', () => {
    let schema = variant('type', {
      created: object({ type: literal('created'), id: string() }),
    })

    for (let input of [null, ['created'], 'created']) {
      assert.deepEqual(schema['~standard'].validate(input), {
        issues: [{ message: 'Expected object' }],
      })
    }
  })

  it('preserves nested paths when a matched variant fails', () => {
    let schema = object({
      event: variant('type', {
        updated: object({ type: literal('updated'), id: string(), version: number() }),
      }),
    })

    assert.deepEqual(
      schema['~standard'].validate({ event: { type: 'updated', id: 'b', version: 'bad' } }),
      { issues: [{ message: 'Expected number', path: ['event', 'version'] }] },
    )
  })
})
