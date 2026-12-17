import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

describe('vdom module initialization', () => {
  it('does not call AbortSignal.abort() during module evaluation', async () => {
    let originalAbort = AbortSignal.abort
    let called = false
    AbortSignal.abort = () => {
      called = true
      throw new Error('Disallowed operation called within global scope.')
    }

    try {
      let moduleUrl = new URL('../runtime/vdom.ts?global-scope-check', import.meta.url).href
      await import(moduleUrl)
      expect(called).toBe(false)
    } finally {
      AbortSignal.abort = originalAbort
    }
  })
})
