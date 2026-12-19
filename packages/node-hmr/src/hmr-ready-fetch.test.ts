import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createHmrReadyFetch, type NodeHmrRunner } from './index.ts'

describe('createHmrReadyFetch', () => {
  it('waits for the runner to be ready before fetching', async () => {
    let ready = Promise.withResolvers<void>()
    let events: string[] = []
    let runner = createMockRunner({
      ready() {
        events.push('ready-called')
        return ready.promise
      },
    })
    let fetch = createHmrReadyFetch(runner, () => {
      events.push('fetch-called')
      return new Response('ready')
    })

    let responsePromise = fetch(new Request('https://remix.run/'))
    assert.deepEqual(events, ['ready-called'])

    events.push('ready-resolved')
    ready.resolve()
    let response = await responsePromise

    assert.deepEqual(events, ['ready-called', 'ready-resolved', 'fetch-called'])
    assert.equal(await response.text(), 'ready')
  })

  it('returns retryable responses when the runner generation does not change', async () => {
    let runner = createMockRunner()
    let fetch = createHmrReadyFetch(runner, () => new Response('unavailable', { status: 503 }))

    let response = await fetch(new Request('https://remix.run/'))

    assert.equal(response.status, 503)
    assert.equal(await response.text(), 'unavailable')
  })

  it('retries safe unavailable responses when the runner generation changes', async () => {
    let runner = createMockRunner()
    let fetchCount = 0
    let fetch = createHmrReadyFetch(runner, () => {
      fetchCount += 1
      if (fetchCount === 1) {
        runner.generation = 1
        return new Response('stale', { status: 503 })
      }
      return new Response('fresh')
    })

    let response = await fetch(new Request('https://remix.run/', { method: 'HEAD' }))

    assert.equal(fetchCount, 2)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'fresh')
  })

  it('waits for an in-flight restart to settle before deciding to retry', async () => {
    let secondReadyCalled = Promise.withResolvers<void>()
    let restartReady = Promise.withResolvers<void>()
    let readyCalls = 0
    let runner = createMockRunner({
      ready() {
        readyCalls += 1
        if (readyCalls === 2) {
          secondReadyCalled.resolve()
          return restartReady.promise
        }
        return Promise.resolve()
      },
    })
    let fetchCount = 0
    let fetch = createHmrReadyFetch(runner, () => {
      fetchCount += 1
      if (fetchCount === 1) return new Response('stale', { status: 502 })
      return new Response('fresh')
    })

    let responsePromise = fetch(new Request('https://remix.run/'))
    await secondReadyCalled.promise
    runner.generation = 1
    restartReady.resolve()
    let response = await responsePromise

    assert.equal(fetchCount, 2)
    assert.equal(readyCalls, 3)
    assert.equal(await response.text(), 'fresh')
  })

  it('throws retryable errors when the runner generation does not change', async () => {
    let runner = createMockRunner()
    let fetchError = new Error('fetch failed')
    let fetch = createHmrReadyFetch(runner, () => {
      throw fetchError
    })

    await assert.rejects(fetch(new Request('https://remix.run/')), fetchError)
  })

  it('retries safe thrown errors when the runner generation changes', async () => {
    let runner = createMockRunner()
    let fetchCount = 0
    let fetch = createHmrReadyFetch(runner, () => {
      fetchCount += 1
      if (fetchCount === 1) {
        runner.generation = 1
        throw new Error('fetch failed')
      }
      return new Response('fresh')
    })

    let response = await fetch(new Request('https://remix.run/'))

    assert.equal(fetchCount, 2)
    assert.equal(await response.text(), 'fresh')
  })

  it('does not retry unsafe methods or non-retryable statuses by default', async () => {
    let runner = createMockRunner()
    let postCount = 0
    let postFetch = createHmrReadyFetch(runner, () => {
      postCount += 1
      runner.generation += 1
      return new Response('unavailable', { status: 503 })
    })

    let postResponse = await postFetch(new Request('https://remix.run/', { method: 'POST' }))
    assert.equal(postCount, 1)
    assert.equal(postResponse.status, 503)

    let errorCount = 0
    let errorFetch = createHmrReadyFetch(runner, () => {
      errorCount += 1
      runner.generation += 1
      return new Response('internal error', { status: 500 })
    })

    let errorResponse = await errorFetch(new Request('https://remix.run/'))
    assert.equal(errorCount, 1)
    assert.equal(errorResponse.status, 500)
  })

  it('uses custom retry predicates for responses and errors', async () => {
    let runner = createMockRunner()
    let fetchCount = 0
    let retryContextCount = 0
    let fetch = createHmrReadyFetch(
      runner,
      () => {
        fetchCount += 1
        runner.generation = fetchCount

        if (fetchCount === 1) {
          return new Response('conflict', { status: 409 })
        }

        if (fetchCount === 2) {
          throw new TypeError('socket closed')
        }

        return new Response('fresh')
      },
      {
        shouldRetry({ error, response }) {
          retryContextCount += 1

          return (
            response?.status === 409 ||
            (error instanceof TypeError && error.message === 'socket closed')
          )
        },
      },
    )

    let response = await fetch(new Request('https://remix.run/'))

    assert.equal(fetchCount, 3)
    assert.equal(retryContextCount, 3)
    assert.equal(await response.text(), 'fresh')
  })
})

function createMockRunner(options: { ready?: () => Promise<void> } = {}): NodeHmrRunner & {
  generation: number
} {
  return {
    generation: 0,
    close() {
      return Promise.resolve()
    },
    ready() {
      return options.ready?.() ?? Promise.resolve()
    },
  }
}
