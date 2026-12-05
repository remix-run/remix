import * as assert from 'node:assert/strict'
import * as http2 from 'node:http2'
import { describe, it } from 'node:test'

import { FastResponse } from './fast-response.ts'
import { createRequestListener } from './request-listener.ts'
import { serve } from './serve.ts'

describe('FastResponse', () => {
  it('is an instance of Response and works with new Response(res.body, res)', async () => {
    let response = new FastResponse('Hello, world!', {
      status: 201,
      statusText: 'Created',
      headers: { 'X-Custom': 'value' },
    })

    assert.ok(response instanceof FastResponse)
    assert.ok(response instanceof Response)
    assert.equal(new Response('native') instanceof FastResponse, false)
    assert.equal(response.status, 201)
    assert.equal(response.statusText, 'Created')
    assert.equal(response.ok, true)
    assert.equal(response.type, 'default')
    assert.equal(response.url, '')
    assert.equal(response.redirected, false)
    assert.equal(response.bodyUsed, false)

    let wrapped = new Response(response.body, response)
    assert.equal(wrapped.status, 201)
    assert.equal(wrapped.statusText, 'Created')
    assert.equal(wrapped.headers.get('X-Custom'), 'value')
    assert.equal(wrapped.headers.get('Content-Type'), 'text/plain;charset=UTF-8')
    assert.equal(await wrapped.text(), 'Hello, world!')
  })

  it('matches native Response constructor validation', () => {
    assert.throws(() => new FastResponse(null, { status: 199 }), RangeError)
    assert.throws(() => new FastResponse(null, { status: 600 }), RangeError)
    assert.throws(() => new FastResponse(null, { status: 200.5 }), RangeError)
    assert.throws(() => new FastResponse('body', { status: 204 }), TypeError)
    assert.throws(() => new FastResponse('body', { status: 205 }), TypeError)
    assert.throws(() => new FastResponse('body', { status: 304 }), TypeError)
    assert.throws(() => new FastResponse('ok', { statusText: 'Bad\r\nLine' }), TypeError)
    assert.throws(() => FastResponse.json(undefined), TypeError)
    assert.throws(() => FastResponse.redirect('https://example.com', 200), RangeError)
  })

  it('snapshots caller-owned Headers instances at construction time', () => {
    let headers = new Headers({ 'X-One': '1' })
    let response = new FastResponse('ok', { headers })
    headers.set('X-One', 'mutated')

    assert.equal(response.headers.get('X-One'), '1')
  })

  it('preserves lazy body inspection methods and header mutations', async () => {
    let response = FastResponse.json({ hello: 'world' }, { status: 202 })
    response.headers.set('X-Added', 'yes')

    let cloned = response.clone()
    assert.deepEqual(await response.json(), { hello: 'world' })
    assert.equal(response.bodyUsed, true)
    assert.equal(cloned.status, 202)
    assert.equal(cloned.headers.get('X-Added'), 'yes')
    assert.equal(cloned.headers.get('Content-Type'), 'application/json')
    assert.equal(await cloned.text(), '{"hello":"world"}')

    let bytesRes = new FastResponse(new Uint8Array([1, 2, 3]))
    assert.deepEqual(await bytesRes.bytes(), new Uint8Array([1, 2, 3]))

    let blobRes = new FastResponse(new Blob(['blob-data'], { type: 'text/plain' }))
    assert.equal(blobRes.headers.get('Content-Type'), 'text/plain')
    assert.equal(await (await blobRes.blob()).text(), 'blob-data')

    let paramsRes = new FastResponse(new URLSearchParams({ a: '1', b: '2' }))
    assert.equal(
      paramsRes.headers.get('Content-Type'),
      'application/x-www-form-urlencoded;charset=UTF-8',
    )
    assert.equal(await paramsRes.text(), 'a=1&b=2')
  })

  it('creates redirect and error responses matching native Response', () => {
    let redirect = FastResponse.redirect('https://example.com/next', 301)
    assert.equal(redirect.status, 301)
    assert.equal(redirect.ok, false)
    assert.equal(redirect.body, null)
    assert.equal(redirect.headers.get('Location'), 'https://example.com/next')

    let error = FastResponse.error()
    assert.equal(error.type, 'error')
    assert.equal(error.status, 0)
  })

  it('sends FastResponse payloads over HTTP/1 with Content-Length and no chunked framing', async (t) => {
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        let pathname = new URL(request.url).pathname

        if (pathname === '/text') {
          return new FastResponse('Hello, fast!')
        }

        if (pathname === '/json') {
          return FastResponse.json({ ok: true }, { headers: { 'X-Custom': '1' } })
        }

        if (pathname === '/bytes') {
          return new FastResponse(new Uint8Array([104, 105]), {
            headers: { 'Content-Type': 'application/octet-stream' },
          })
        }

        if (pathname === '/arraybuffer') {
          return new FastResponse(new Uint8Array([65, 66, 67]).buffer)
        }

        if (pathname === '/dataview') {
          let raw = new Uint8Array([0, 68, 69, 0])
          return new FastResponse(new DataView(raw.buffer, 1, 2))
        }

        if (pathname === '/blob') {
          return new FastResponse(new Blob(['hello-blob'], { type: 'text/plain' }))
        }

        if (pathname === '/stream') {
          return new FastResponse(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('streamed'))
                controller.close()
              },
            }),
            { headers: { 'Content-Type': 'text/plain' } },
          )
        }

        if (pathname === '/cookies') {
          let res = new FastResponse('cookies')
          res.headers.append('Set-Cookie', 'a=1')
          res.headers.append('Set-Cookie', 'b=2')
          return res
        }

        if (pathname === '/empty') {
          return new FastResponse(null, { status: 204 })
        }

        if (pathname === '/redirect') {
          return FastResponse.redirect('https://example.com/done', 307)
        }

        return new FastResponse('Not Found', { status: 404 })
      },
    })
    t.after(() => server.stop(true))

    let textRes = await fetch(new URL('/text', server.url))
    assert.equal(textRes.status, 200)
    assert.equal(textRes.headers.get('Content-Type'), 'text/plain;charset=UTF-8')
    assert.equal(textRes.headers.get('Content-Length'), '12')
    assert.equal(textRes.headers.get('Transfer-Encoding'), null)
    assert.equal(await textRes.text(), 'Hello, fast!')

    let headRes = await fetch(new URL('/text', server.url), { method: 'HEAD' })
    assert.equal(headRes.status, 200)
    assert.equal(headRes.headers.get('Content-Length'), '12')
    assert.equal(await headRes.text(), '')

    let jsonRes = await fetch(new URL('/json', server.url))
    assert.equal(jsonRes.headers.get('Content-Type'), 'application/json')
    assert.equal(jsonRes.headers.get('X-Custom'), '1')
    assert.equal(jsonRes.headers.get('Content-Length'), '11')
    assert.deepEqual(await jsonRes.json(), { ok: true })

    let bytesRes = await fetch(new URL('/bytes', server.url))
    assert.equal(bytesRes.headers.get('Content-Type'), 'application/octet-stream')
    assert.equal(bytesRes.headers.get('Content-Length'), '2')
    assert.equal(await bytesRes.text(), 'hi')

    let abRes = await fetch(new URL('/arraybuffer', server.url))
    assert.equal(abRes.headers.get('Content-Length'), '3')
    assert.equal(await abRes.text(), 'ABC')

    let dvRes = await fetch(new URL('/dataview', server.url))
    assert.equal(dvRes.headers.get('Content-Length'), '2')
    assert.equal(await dvRes.text(), 'DE')

    let blobRes = await fetch(new URL('/blob', server.url))
    assert.equal(blobRes.headers.get('Content-Type'), 'text/plain')
    assert.equal(blobRes.headers.get('Content-Length'), '10')
    assert.equal(await blobRes.text(), 'hello-blob')

    let streamRes = await fetch(new URL('/stream', server.url))
    assert.equal(await streamRes.text(), 'streamed')

    let cookieRes = await fetch(new URL('/cookies', server.url))
    assert.deepEqual(cookieRes.headers.getSetCookie(), ['a=1', 'b=2'])
    assert.equal(await cookieRes.text(), 'cookies')

    let emptyRes = await fetch(new URL('/empty', server.url))
    assert.equal(emptyRes.status, 204)
    assert.equal(await emptyRes.text(), '')

    let redirectRes = await fetch(new URL('/redirect', server.url), { redirect: 'manual' })
    assert.equal(redirectRes.status, 307)
    assert.equal(redirectRes.headers.get('Location'), 'https://example.com/done')
  })

  it('recovers cleanly when writeHead throws on invalid plain headers', async (t) => {
    let onError = t.mock.fn(() => new FastResponse('Recovered', { status: 500 }))
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      onError,
      fetch() {
        return new FastResponse('bad-header-body', {
          headers: { 'X-Bad': 'line1\r\nline2' },
        })
      },
    })
    t.after(() => server.stop(true))

    let res = await fetch(server.url)
    assert.equal(res.status, 500)
    assert.equal(await res.text(), 'Recovered')
    assert.equal(onError.mock.callCount(), 1)
  })

  it('sends FastResponse over HTTP/2 and omits connection-specific headers', async (t) => {
    let server = http2.createServer()
    server.on(
      'request',
      createRequestListener(
        () =>
          new FastResponse('h2-fast', {
            status: 201,
            headers: {
              Connection: 'Keep-Alive',
              'Keep-Alive': 'timeout=5',
              'X-Custom': 'ok',
            },
          }),
      ),
    )
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    let address = server.address()
    assert.ok(address && typeof address !== 'string')

    let client = http2.connect(`http://127.0.0.1:${address.port}`)
    t.after(async () => {
      client.destroy()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    })

    let req = client.request({ ':method': 'GET', ':scheme': 'http', ':path': '/' })
    let responseHeaders: http2.IncomingHttpHeaders = {}
    req.on('response', (headers) => {
      responseHeaders = headers
    })
    req.setEncoding('utf8')
    req.end()

    let body = ''
    for await (let chunk of req) body += chunk

    assert.equal(responseHeaders[':status'], 201)
    assert.equal(responseHeaders['x-custom'], 'ok')
    assert.equal(responseHeaders['content-length'], '7')
    assert.equal(responseHeaders['content-type'], 'text/plain;charset=UTF-8')
    assert.equal(responseHeaders.connection, undefined)
    assert.equal(responseHeaders['keep-alive'], undefined)
    assert.equal(body, 'h2-fast')
  })
})
