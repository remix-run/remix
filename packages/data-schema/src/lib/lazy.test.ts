import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { lazy } from './lazy.ts'
import { array, object, string } from './schema.ts'
import type { Schema } from './schema.ts'

type NodeOutput = {
  id: string
  children: NodeOutput[]
}

describe('lazy', () => {
  it('validates recursive schemas and reports nested failure paths', () => {
    let Node: Schema<unknown, NodeOutput> = lazy(() =>
      object({
        id: string(),
        children: array(Node),
      }),
    )

    assert.deepEqual(
      Node['~standard'].validate({
        id: 'root',
        children: [{ id: 'child', children: [] }],
      }),
      {
        value: {
          id: 'root',
          children: [{ id: 'child', children: [] }],
        },
      },
    )

    assert.deepEqual(
      Node['~standard'].validate({ id: 'root', children: [{ id: 123, children: [] }] }),
      { issues: [{ message: 'Expected string', path: ['children', 0, 'id'] }] },
    )
  })

  it('defers schema resolution until first validation and caches the result', () => {
    let calls = 0
    let schema = lazy(() => {
      calls += 1
      return string()
    })

    assert.equal(calls, 0)
    assert.deepEqual(schema['~standard'].validate('a'), { value: 'a' })
    assert.deepEqual(schema['~standard'].validate('b'), { value: 'b' })
    assert.equal(calls, 1)
  })
})
