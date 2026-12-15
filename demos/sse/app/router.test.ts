import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { router } from './router.ts'

describe('router', () => {
  describe('home page', () => {
    it('renders the home page with default unlimited state', async () => {
      let response = await router.fetch(new Request('http://localhost/'))
      let text = await response.text()

      assert.equal(response.status, 200)
      assert.match(response.headers.get('Content-Type') ?? '', /^text\/html/)
      assert.ok(text.includes('<html'))
      assert.ok(text.includes('Server-Sent Events Demo'))
      assert.ok(text.includes('No limit set.'))
    })

    it('shows limit info when a valid limit param is provided', async () => {
      let [pluralResponse, singularResponse, invalidResponse] = await Promise.all([
        router.fetch(new Request('http://localhost/?limit=5')),
        router.fetch(new Request('http://localhost/?limit=1')),
        router.fetch(new Request('http://localhost/?limit=abc')),
      ])

      assert.equal(pluralResponse.status, 200)
      assert.ok(
        (await pluralResponse.text()).includes(
          'Stream will close after <strong>5</strong> messages.',
        ),
      )
      assert.ok(
        (await singularResponse.text()).includes(
          'Stream will close after <strong>1</strong> message.',
        ),
      )
      assert.ok((await invalidResponse.text()).includes('No limit set.'))
    })
  })

  describe('messages endpoint', () => {
    it('streams SSE messages and closes when the request is aborted', async (t) => {
      let timers = t.useFakeTimers()
      let controller = new AbortController()
      let response = await router.fetch(
        new Request('http://localhost/messages', { signal: controller.signal }),
      )

      assert.equal(response.status, 200)
      assert.equal(response.headers.get('Content-Type'), 'text/event-stream')
      assert.equal(response.headers.get('Cache-Control'), 'no-cache')
      assert.equal(response.headers.get('Connection'), 'keep-alive')
      assert.ok(response.body)

      let reader = response.body.getReader()
      let decoder = new TextDecoder()

      await timers.advanceAsync(1000)
      let chunk = ''
      while (!chunk.includes('\n\n')) {
        let { value, done } = await reader.read()
        assert.equal(done, false)
        chunk += decoder.decode(value, { stream: true })
      }
      assert.deepEqual(parseSseEvents(chunk), [{ event: 'message', count: 1 }])

      controller.abort()
      assert.equal((await reader.read()).done, true)
    })

    it('streams the requested number of messages and closes', async (t) => {
      let timers = t.useFakeTimers()
      let response = await router.fetch(new Request('http://localhost/messages?limit=2'))

      assert.equal(response.status, 200)
      assert.equal(response.headers.get('Content-Type'), 'text/event-stream')
      assert.ok(response.body)

      let textPromise = response.text()
      await timers.advanceAsync(2000)
      let text = await textPromise

      assert.deepEqual(parseSseEvents(text), [
        { event: 'message', count: 1 },
        { event: 'message', count: 2 },
      ])
    })
  })

  it('returns 405 for non-GET requests', async () => {
    let [homeResponse, messagesResponse] = await Promise.all([
      router.fetch(new Request('http://localhost/', { method: 'POST' })),
      router.fetch(new Request('http://localhost/messages', { method: 'POST' })),
    ])

    assert.equal(homeResponse.status, 405)
    assert.equal(homeResponse.headers.get('Allow'), 'GET, HEAD')
    assert.equal(messagesResponse.status, 405)
    assert.equal(messagesResponse.headers.get('Allow'), 'GET, HEAD')
  })
})

function parseSseEvents(text: string): Array<{ event: string; count: number }> {
  return text
    .split('\n\n')
    .filter((block) => block.trim() !== '')
    .map((block) => {
      let lines = block.split('\n')
      assert.equal(lines.length, 2)
      assert.ok(lines[0].startsWith('event: '))
      assert.ok(lines[1].startsWith('data: '))
      let payload = JSON.parse(lines[1].slice('data: '.length)) as {
        count: number
        message: string
      }
      assert.match(payload.message, new RegExp(`^Message #${payload.count} at `))
      return { event: lines[0].slice('event: '.length), count: payload.count }
    })
}
