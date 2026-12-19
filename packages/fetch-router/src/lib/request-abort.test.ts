import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { getRejectionReason, throwIfRequestAborted } from './request-abort.ts'

describe('throwIfRequestAborted', () => {
  it('leaves the response alone when the request has not aborted', async () => {
    let controller = new AbortController()
    let response = new Response('ok')
    throwIfRequestAborted(controller.signal, response)
    assert.equal(await response.text(), 'ok')
  })

  it('throws the abort reason when the request has aborted', () => {
    let controller = new AbortController()
    let reason = new Error('Request cancelled')
    controller.abort(reason)

    assert.throws(() => throwIfRequestAborted(controller.signal), reason)
  })

  it('cancels the body of a response that arrives after the request aborted', async () => {
    let controller = new AbortController()
    let reason = new Error('Request cancelled')
    let cancelled = Promise.withResolvers<unknown>()
    let response = new Response(new ReadableStream({ cancel: cancelled.resolve }))
    controller.abort(reason)

    assert.throws(() => throwIfRequestAborted(controller.signal, response), reason)
    assert.equal(await cancelled.promise, reason)
  })
})

describe('getRejectionReason', () => {
  it('returns the original error when the signal is not aborted', () => {
    let controller = new AbortController()
    let error = new Error('Handler failed')

    assert.equal(getRejectionReason(controller.signal, error), error)
  })

  it('returns the abort reason when the signal is aborted', () => {
    let controller = new AbortController()
    let reason = new Error('Request cancelled')
    let error = new Error('Handler failed')
    controller.abort(reason)

    assert.equal(getRejectionReason(controller.signal, error), reason)
  })
})
