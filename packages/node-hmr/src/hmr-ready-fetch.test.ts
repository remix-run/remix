import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createHmrReadyFetch, HmrServerExitedError, type NodeHmrRunner } from './index.ts'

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

  it('serves a recovery page after the child crashes without forwarding the request', async () => {
    let runner = createMockRunner({
      ready: async (options) => {
        assert.equal(options?.rejectOnCrash, true)
        throw new HmrServerExitedError()
      },
    })
    runner.getBrowserHmrUrl = async () => 'http://127.0.0.1:1234/events'
    let fetch = createHmrReadyFetch(
      runner,
      () => {
        assert.fail('A crashed child cannot handle requests')
      },
      { errorPage: true },
    )

    let response = await fetch(
      new Request('https://remix.run/', { headers: { 'Sec-Fetch-Mode': 'navigate' } }),
    )
    assert.equal(response.status, 503)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    let html = await response.text()
    assert.match(html, /The development server stopped/)
    assert.match(html, /Check your terminal for error details\./)
    assert.match(html, /new EventSource\("http:\/\/127\.0\.0\.1:1234\/events"\)/)
    assert.match(html, /payload\.type !== 'server:ready'/)
    assert.match(html, /payload\.generation === currentGeneration/)

    let rootCause = new Error('ENOENT: missing sqlite.db')
    rootCause.stack = 'Error: ENOENT: missing sqlite.db\n    at openDb (db.ts:1:1)'
    let cause = new SyntaxError('Unexpected <script>', { cause: rootCause })
    cause.stack =
      '\u001b[31mSyntaxError: Unexpected <script>\u001b[0m\n    at server.ts:1:1\n    at ModuleJob.run (node:internal/modules/esm/module_job:439:25)'
    let crashRunner = createMockRunner({
      ready: async () => {
        throw new HmrServerExitedError({ cause, exitCode: 1, signal: null })
      },
    })
    crashRunner.getBrowserHmrUrl = () => '/__remix_hmr'
    let detailsFetch = createHmrReadyFetch(crashRunner, () => new Response(), { errorPage: true })
    let detailsResponse = await detailsFetch(
      new Request('https://remix.run/', { headers: { 'Sec-Fetch-Mode': 'navigate' } }),
    )
    assert.equal(detailsResponse.status, 503)
    let detailsHtml = await detailsResponse.text()
    assert.match(detailsHtml, /HTTP ERROR 503 · EXIT CODE 1/)
    assert.match(
      detailsHtml,
      /<div class="details-summary">SyntaxError: Unexpected &lt;script&gt;<\/div>/,
    )
    assert.match(detailsHtml, /<span class="stack-frame"> {4}at server\.ts:1:1<\/span>/)
    assert.match(
      detailsHtml,
      /<span class="stack-frame stack-frame-dim"> {4}at ModuleJob\.run \(node:internal\/modules\/esm\/module_job:439:25\)<\/span>/,
    )
    assert.match(
      detailsHtml,
      /<span class="stack-frame">Caused by: Error: ENOENT: missing sqlite\.db<\/span>/,
    )
    assert.doesNotMatch(detailsHtml, /\u001b\[/)
    assert.doesNotMatch(detailsHtml, /Check your terminal for error details\./)

    runner.getBrowserHmrUrl = () => '/__remix_hmr'
    let relativeResponse = await fetch(
      new Request('https://remix.run/', { headers: { 'Sec-Fetch-Mode': 'navigate' } }),
    )
    assert.equal(relativeResponse.status, 503)
    assert.match(await relativeResponse.text(), /new EventSource\("\/__remix_hmr"\)/)

    runner.getBrowserHmrUrl = () => '/hmr?token=1#frag'
    let queryResponse = await fetch(
      new Request('https://remix.run/', { headers: { 'Sec-Fetch-Mode': 'navigate' } }),
    )
    assert.equal(queryResponse.status, 503)
    assert.match(await queryResponse.text(), /new EventSource\("\/hmr\?token=1#frag"\)/)
  })

  it('does not automatically replay a failed form submission', async () => {
    let runner = createMockRunner({
      ready: async () => {
        throw new HmrServerExitedError()
      },
    })
    runner.getBrowserHmrUrl = () => 'http://127.0.0.1:1234/events'
    let fetch = createHmrReadyFetch(runner, () => new Response(), { errorPage: true })

    let response = await fetch(
      new Request('https://remix.run/', {
        method: 'POST',
        headers: { 'Sec-Fetch-Mode': 'navigate' },
      }),
    )
    assert.equal(response.status, 503)
    assert.doesNotMatch(await response.text(), /<script>/)
  })

  it('serves a static error page when browser HMR is disabled', async () => {
    let runner = createMockRunner({
      ready: async () => {
        throw new HmrServerExitedError()
      },
    })
    let fetch = createHmrReadyFetch(runner, () => new Response(), { errorPage: true })

    let response = await fetch(
      new Request('https://remix.run/', { headers: { 'Sec-Fetch-Mode': 'navigate' } }),
    )
    assert.equal(response.status, 503)
    assert.doesNotMatch(await response.text(), /<script>/)
    let head = await fetch(
      new Request('https://remix.run/', {
        method: 'HEAD',
        headers: { 'Sec-Fetch-Mode': 'navigate' },
      }),
    )
    assert.equal(head.status, 503)
    assert.equal(await head.text(), '')
  })

  it('keeps asset requests waiting instead of returning recovery HTML', async () => {
    let ready = Promise.withResolvers<void>()
    let calledReady = Promise.withResolvers<void>()
    let runner = createMockRunner({
      ready: async (options) => {
        assert.equal(options?.rejectOnCrash, false)
        calledReady.resolve()
        await ready.promise
      },
    })
    let fetchCount = 0
    let fetch = createHmrReadyFetch(
      runner,
      () => {
        fetchCount += 1
        return new Response('export let loaded = true', {
          headers: { 'Content-Type': 'text/javascript' },
        })
      },
      { errorPage: true },
    )
    let pending = fetch(
      new Request('https://remix.run/entry.js', {
        headers: { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'script' },
      }),
    )
    await calledReady.promise
    assert.equal(fetchCount, 0)
    ready.resolve()
    let response = await pending
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Type'), 'text/javascript')
    assert.equal(await response.text(), 'export let loaded = true')
  })

  it('keeps HTML fetches and requests without navigation metadata on the waiting policy', async () => {
    let runner = createMockRunner({
      ready: async (options) => {
        assert.equal(options?.rejectOnCrash, false)
      },
    })
    let fetch = createHmrReadyFetch(runner, () => new Response('frame'), { errorPage: true })
    let response = await fetch(
      new Request('https://remix.run/', {
        headers: { Accept: 'text/html', 'X-Remix-Frame': 'true', 'Sec-Fetch-Mode': 'same-origin' },
      }),
    )
    assert.equal(await response.text(), 'frame')
    let unknown = await fetch(
      new Request('https://remix.run/', { headers: { Accept: 'text/html' } }),
    )
    assert.equal(await unknown.text(), 'frame')
  })

  it('preserves application errors while the child is ready', async () => {
    let fetch = createHmrReadyFetch(
      createMockRunner(),
      () => new Response('app error', { status: 500 }),
      { errorPage: true },
    )

    let response = await fetch(new Request('https://remix.run/'))
    assert.equal(response.status, 500)
    assert.equal(await response.text(), 'app error')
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

function createMockRunner(options: { ready?: NodeHmrRunner['ready'] } = {}): NodeHmrRunner & {
  generation: number
} {
  return {
    generation: 0,
    close() {
      return Promise.resolve()
    },
    getBrowserHmrUrl() {
      return undefined
    },
    ready(readyOptions) {
      return options.ready?.(readyOptions) ?? Promise.resolve()
    },
  }
}
