import * as assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getDefaultEnvironment, shouldUseColors } from './env.ts'

describe('shouldUseColors', () => {
  it('disables colors with NO_COLOR, even when FORCE_COLOR is set', () => {
    assert.equal(shouldUseColors({ env: { NO_COLOR: '' }, stream: { isTTY: true } }), false)
    assert.equal(
      shouldUseColors({ env: { NO_COLOR: '', FORCE_COLOR: '1' }, stream: { isTTY: true } }),
      false,
    )
  })

  it('respects FORCE_COLOR and overrides CI, TERM=dumb, and non-TTY streams', () => {
    assert.equal(shouldUseColors({ env: { FORCE_COLOR: '1' }, stream: { isTTY: false } }), true)
    assert.equal(shouldUseColors({ env: { FORCE_COLOR: '' }, stream: { isTTY: false } }), true)
    assert.equal(
      shouldUseColors({
        env: { FORCE_COLOR: 'true', CI: 'true', TERM: 'dumb' },
        stream: { isTTY: false },
      }),
      true,
    )
    assert.equal(shouldUseColors({ env: { FORCE_COLOR: '0' }, stream: { isTTY: true } }), false)
    assert.equal(shouldUseColors({ env: { FORCE_COLOR: 'FALSE' }, stream: { isTTY: true } }), false)
  })

  it('disables colors in CI=true and TERM=dumb, and falls back to TTY support', () => {
    assert.equal(shouldUseColors({ env: { CI: 'true' }, stream: { isTTY: true } }), false)
    assert.equal(shouldUseColors({ env: { CI: 'false' }, stream: { isTTY: true } }), true)
    assert.equal(shouldUseColors({ env: { TERM: 'dumb' }, stream: { isTTY: true } }), false)
    assert.equal(shouldUseColors({ env: {}, stream: { isTTY: true } }), true)
    assert.equal(shouldUseColors({ env: {}, stream: { isTTY: false } }), false)
    assert.equal(shouldUseColors({ env: {}, stream: {} }), false)
  })
})

describe('getDefaultEnvironment', () => {
  it('returns the current process environment in Node-compatible runtimes', () => {
    assert.equal(getDefaultEnvironment(), process.env)
  })
})
