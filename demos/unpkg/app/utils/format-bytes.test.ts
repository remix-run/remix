import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { formatBytes } from './format-bytes.ts'

describe('formatBytes', () => {
  it('formats byte counts across zero, B, kB, and MB ranges', () => {
    assert.equal(formatBytes(0), '-')
    assert.equal(formatBytes(1), '1 B')
    assert.equal(formatBytes(1023), '1023 B')
    assert.equal(formatBytes(1024), '1.0 kB')
    assert.equal(formatBytes(1536), '1.5 kB')
    assert.equal(formatBytes(1024 * 1023), '1023.0 kB')
    assert.equal(formatBytes(1024 * 1024), '1.0 MB')
    assert.equal(formatBytes(1024 * 1024 * 2.5), '2.5 MB')
  })
})
