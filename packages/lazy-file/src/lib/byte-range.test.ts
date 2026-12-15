import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { getByteLength, getIndexes } from './byte-range.ts'

describe('getByteLength', () => {
  it('returns the correct length for positive, negative, out-of-bounds, and empty ranges', () => {
    assert.equal(getByteLength({ start: 10, end: 20 }, 100), 10)
    assert.equal(getByteLength({ start: 10, end: -10 }, 100), 80)
    assert.equal(getByteLength({ start: -10, end: -10 }, 100), 0)
    assert.equal(getByteLength({ start: -10, end: 20 }, 100), 0)
    assert.equal(getByteLength({ start: 50, end: 20 }, 100), 0)
    assert.equal(getByteLength({ start: 50, end: 150 }, 100), 50)
    assert.equal(getByteLength({ start: -150, end: 20 }, 100), 20)
    assert.equal(getByteLength({ start: -150, end: -120 }, 100), 0)
    assert.equal(getByteLength({ start: 0, end: Infinity }, 100), 100)
    assert.equal(getByteLength({ start: Infinity, end: 0 }, 100), 0)
    assert.equal(getByteLength({ start: Infinity, end: Infinity }, 100), 0)
    assert.equal(getByteLength({ start: 0, end: 10 }, 0), 0)
    assert.equal(getByteLength({ start: -5, end: -1 }, 0), 0)
  })
})

describe('getIndexes', () => {
  it('returns the correct indexes for positive, negative, out-of-bounds, and empty ranges', () => {
    assert.deepEqual(getIndexes({ start: 10, end: 20 }, 100), [10, 20])
    assert.deepEqual(getIndexes({ start: 10, end: -10 }, 100), [10, 90])
    assert.deepEqual(getIndexes({ start: -10, end: -10 }, 100), [90, 90])
    assert.deepEqual(getIndexes({ start: -10, end: 20 }, 100), [90, 90])
    assert.deepEqual(getIndexes({ start: 50, end: 20 }, 100), [50, 50])
    assert.deepEqual(getIndexes({ start: 50, end: 150 }, 100), [50, 100])
    assert.deepEqual(getIndexes({ start: -150, end: 20 }, 100), [0, 20])
    assert.deepEqual(getIndexes({ start: -150, end: -120 }, 100), [0, 0])
    assert.deepEqual(getIndexes({ start: 0, end: Infinity }, 100), [0, 100])
    assert.deepEqual(getIndexes({ start: Infinity, end: 0 }, 100), [100, 100])
    assert.deepEqual(getIndexes({ start: Infinity, end: Infinity }, 100), [100, 100])
    assert.deepEqual(getIndexes({ start: 0, end: 10 }, 0), [0, 0])
    assert.deepEqual(getIndexes({ start: -5, end: -1 }, 0), [0, 0])
  })
})
