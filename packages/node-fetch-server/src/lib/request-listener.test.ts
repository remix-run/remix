import * as assert from 'node:assert/strict'
import type * as http from 'node:http'
import * as stream from 'node:stream'
import type { TestContext } from 'node:test'
import { describe, it } from 'node:test'

import type { ClientAddress } from './fetch-handler.ts'
import {
  createHeaders,
  createRequest,
  createRequestListener,
  sendResponse,
} from './request-listener.ts'

describe('createRequestListener', () => {
  it('passes native Request instances with a stable signal and writes the response body', async () => {
    let observedRequest: Request | undefined
    let sameSignal = false
    let forwardedUrl: string | undefined
    let forwardedMethod: string | undefined
    let forwardedHeader: string | null = null

    let listener = createRequestListener(async (request) => {
      observedRequest = request
      sameSignal = request.signal === request.signal

      let forwarded = new Request(request, { headers: { 'X-Forwarded': 'yes' } })
      forwardedUrl = forwarded.url
      forwardedMethod = forwarded.method
      forwardedHeader = forwarded.headers.get('X-Forwarded')

      return new Response('Hello, world!')
    })

    let req = createMockRequest({ headers: { Host: 'example.com' } })
    let mock = createMockResponse({ req })

    await listener(req, mock.res)

    assert.ok(observedRequest instanceof Request)
    assert.equal(Object.getPrototypeOf(observedRequest), Request.prototype)
    assert.equal(sameSignal, true)
    assert.equal(forwardedUrl, 'http://example.com/')
    assert.equal(forwardedMethod, 'GET')
    assert.equal(forwardedHeader, 'yes')
    assert.equal(mock.body(), 'Hello, world!')
  })

  it('writes custom status, statusText, connection headers, and multiple Set-Cookie headers (HTTP/1)', async () => {
    let listener = createRequestListener(async () => {
      let headers = new Headers({
        'Content-Type': 'text/plain',
        Connection: 'X-A',
        'Keep-Alive': 'timeout=5',
        'X-A': 'A',
        'X-B': 'B',
      })
      headers.append('Set-Cookie', 'a=1')
      headers.append('Set-Cookie', 'b=2')
      return new Response('Hello, world!', { status: 201, statusText: 'Created!', headers })
    })

    let req = createMockRequest()
    let mock = createMockResponse({ req })

    await listener(req, mock.res)

    assert.equal(mock.status, 201)
    assert.equal(mock.statusText, 'Created!')
    assert.deepEqual(mock.headers, {
      'content-type': 'text/plain',
      connection: 'X-A',
      'keep-alive': 'timeout=5',
      'x-a': 'A',
      'x-b': 'B',
      'set-cookie': ['a=1', 'b=2'],
    })
    assert.equal(mock.body(), 'Hello, world!')
  })

  it('omits connection-specific fields while preserving HTTP/2 response metadata', async (t) => {
    let listener = createRequestListener(
      () =>
        new Response(null, {
          status: 201,
          statusText: 'Created!',
          headers: [
            ['Connection', 'x-Hop, X-Other-Hop'],
            ['Keep-Alive', 'timeout=5'],
            ['TE', 'trailers'],
            ['X-Hop', 'a'],
            ['X-Other-Hop', 'b'],
            ['X-End-To-End', 'retained'],
            ['X-Middleware-Hop', 'fetch'],
            ['Set-Cookie', 'a=1'],
            ['Set-Cookie', 'b=2'],
          ],
        }),
    )
    let req = createMockRequest({ httpVersionMajor: 2 })
    let queuedHeaders = new Map([
      ['connection', 'x-middleware-hop'],
      ['keep-alive', 'timeout=5'],
      ['x-middleware-hop', 'node-only'],
      ['x-hop', 'middleware'],
    ])
    let mock = createMockResponse({ req, queuedHeaders })
    let writeHead = t.mock.method(mock.res, 'writeHead')

    await listener(req, mock.res)

    assert.deepEqual(writeHead.mock.calls[0].arguments, [
      201,
      { 'set-cookie': ['a=1', 'b=2'], 'x-end-to-end': 'retained', 'x-middleware-hop': 'fetch' },
    ])
    assert.deepEqual(Object.fromEntries(queuedHeaders), { 'x-hop': 'middleware' })
  })

  it('reads request method, headers, and body text', async () => {
    let observedMethod: string | undefined
    let observedHeader: string | null = null
    let bodyUsedBefore = true
    let bodyText: string | undefined
    let bodyUsedAfter = false
    let secondReadError: unknown

    let listener = createRequestListener(async (request) => {
      observedMethod = request.method
      observedHeader = request.headers.get('X-Test')
      bodyUsedBefore = request.bodyUsed
      bodyText = await request.text()
      bodyUsedAfter = request.bodyUsed
      try {
        await request.text()
      } catch (error) {
        secondReadError = error
      }
      return new Response('ok')
    })

    let req = createMockRequest({
      method: 'POST',
      headers: { 'X-Test': 'yes' },
      body: 'Hello, world!',
    })
    let mock = createMockResponse({ req })

    await listener(req, mock.res)

    assert.equal(observedMethod, 'POST')
    assert.equal(observedHeader, 'yes')
    assert.equal(bodyUsedBefore, false)
    assert.equal(bodyText, 'Hello, world!')
    assert.equal(bodyUsedAfter, true)
    assert.ok(secondReadError instanceof TypeError)
    assert.equal(secondReadError.message, 'Body is unusable: Body has already been read')
    assert.equal(mock.body(), 'ok')
  })

  it('truncates the response body when the request method is HEAD', async () => {
    let listener = createRequestListener(async () => new Response('Hello, world!'))
    let req = createMockRequest({ method: 'HEAD' })
    let mock = createMockResponse({ req })

    await listener(req, mock.res)

    assert.equal(mock.writeCalls, 0)
    assert.equal(mock.endCalls, 1)
    assert.equal(mock.body(), '')
  })

  it('handles backpressure when writing response chunks', async () => {
    let listener = createRequestListener(async () => {
      let chunks = ['chunk1', 'chunk2', 'chunk3', 'chunk4', 'chunk5']
      let body = new ReadableStream({
        start(controller) {
          for (let chunk of chunks) {
            controller.enqueue(new TextEncoder().encode(chunk))
          }
          controller.close()
        },
      })
      return new Response(body)
    })

    let req = createMockRequest()
    let writtenChunks: Uint8Array[] = []
    let drainWaiters: Array<() => void> = []
    let drainWaiterRegistered!: () => void
    let nextDrainWaiter = new Promise<void>((resolve) => {
      drainWaiterRegistered = resolve
    })

    let writable = new stream.Writable()
    let res = Object.assign(writable, {
      req,
      writeHead() {},
      write(chunk: Uint8Array) {
        writtenChunks.push(chunk)
        return writtenChunks.length !== 2 && writtenChunks.length !== 4
      },
      end() {},
      once(event: string, callback: () => void) {
        stream.Writable.prototype.once.call(writable, event, callback)
        if (event === 'drain') {
          drainWaiters.push(() => writable.emit('drain'))
          drainWaiterRegistered()
        }
        return writable
      },
    }) as unknown as http.ServerResponse

    let handled = listener(req, res)

    await nextDrainWaiter
    assert.equal(writtenChunks.length, 2)

    nextDrainWaiter = new Promise<void>((resolve) => {
      drainWaiterRegistered = resolve
    })
    drainWaiters.shift()!()

    await nextDrainWaiter
    assert.equal(writtenChunks.length, 4)

    drainWaiters.shift()!()
    await handled

    assert.equal(writtenChunks.length, 5)
    assert.equal(Buffer.concat(writtenChunks).toString(), 'chunk1chunk2chunk3chunk4chunk5')
  })

  it('ends single-chunk responses with Content-Length directly and cancels the body reader', async () => {
    let encoder = new TextEncoder()
    let cancelled = false
    let singleChunkStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('hello'))
      },
      cancel() {
        cancelled = true
      },
    })

    let listener = createRequestListener(
      () =>
        new Response(singleChunkStream, {
          headers: { 'Content-Type': 'text/plain', 'Content-Length': '5' },
        }),
    )
    let req = createMockRequest()
    let mock = createMockResponse({ req })

    await listener(req, mock.res)

    assert.equal(mock.writeCalls, 0)
    assert.equal(mock.endCalls, 1)
    assert.equal(mock.body(), 'hello')
    assert.equal(cancelled, true)
  })

  it('writes all chunks when the first chunk is shorter than Content-Length', async () => {
    let encoder = new TextEncoder()
    let listener = createRequestListener(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('hel'))
              controller.enqueue(encoder.encode('lo'))
              controller.close()
            },
          }),
          {
            headers: { 'Content-Type': 'text/plain', 'Content-Length': '5' },
          },
        ),
    )
    let req = createMockRequest()
    let mock = createMockResponse({ req })

    await listener(req, mock.res)

    assert.equal(mock.writeCalls, 2)
    assert.equal(mock.body(), 'hello')
  })

  it('writes the first response stream chunk before waiting for the second chunk', async () => {
    let encoder = new TextEncoder()
    let resolveSecondChunk!: () => void
    let secondChunkReady = new Promise<void>((resolve) => {
      resolveSecondChunk = resolve
    })

    let listener = createRequestListener(
      async () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(encoder.encode('first'))
              await secondChunkReady
              controller.enqueue(encoder.encode('second'))
              controller.close()
            },
          }),
        ),
    )

    let req = createMockRequest()
    let resolveFirstWrite!: () => void
    let firstWrite = new Promise<void>((resolve) => {
      resolveFirstWrite = resolve
    })
    let mock = createMockResponse({
      req,
      onWrite() {
        resolveFirstWrite()
      },
    })

    let handled = listener(req, mock.res)
    await firstWrite
    assert.equal(mock.body(), 'first')

    resolveSecondChunk()
    await handled
    assert.equal(mock.body(), 'firstsecond')
  })

  it('cancels a streaming response body when the response closes before it finishes', async () => {
    let requestAborted = false
    let resolveBodyCancelled!: () => void
    let bodyCancelled = new Promise<void>((resolve) => {
      resolveBodyCancelled = resolve
    })

    let listener = createRequestListener(async (request) => {
      request.signal.addEventListener('abort', () => {
        requestAborted = true
      })

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('first'))
          },
          cancel() {
            resolveBodyCancelled()
          },
        }),
      )
    })

    let req = createMockRequest()
    let resolveFirstWrite!: () => void
    let firstWrite = new Promise<void>((resolve) => {
      resolveFirstWrite = resolve
    })
    let mock = createMockResponse({
      req,
      onWrite() {
        resolveFirstWrite()
      },
    })

    let handled = listener(req, mock.res)
    await firstWrite
    assert.equal(mock.body(), 'first')

    mock.res.emit('close')
    await Promise.all([handled, bodyCancelled])
    assert.equal(requestAborted, true)
  })

  it('cancels the response stream when res is destroyed during backpressure before close fires', async () => {
    let resolveCancelled!: () => void
    let cancelled = new Promise<void>((resolve) => {
      resolveCancelled = resolve
    })

    let listener = createRequestListener(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('chunk'))
            },
            cancel() {
              resolveCancelled()
            },
          }),
        ),
    )

    let req = createMockRequest()
    let res = Object.assign(new stream.Writable(), {
      req,
      destroyed: false,
      writeHead() {},
      write() {
        // Mark destroyed synchronously before `'close'` is emitted on a later tick.
        this.destroyed = true
        return false
      },
      end() {},
    }) as unknown as http.ServerResponse

    await listener(req, res)
    await cancelled
  })

  it('calls onError and returns 500 Internal Server Error when the handler throws', async (t) => {
    let boom = new Error('boom!')
    let errorHandler = t.mock.fn(async (_error: unknown) => undefined)
    let listener = createRequestListener(
      async () => {
        throw boom
      },
      { onError: errorHandler },
    )

    let req = createMockRequest()
    let mock = createMockResponse({ req })

    await listener(req, mock.res)

    assert.deepEqual(
      errorHandler.mock.calls.map((call) => call.arguments),
      [[boom]],
    )
    assert.equal(mock.status, 500)
    assert.deepEqual(mock.headers, { 'content-type': 'text/plain' })
    assert.equal(mock.body(), 'Internal Server Error')
  })

  it('returns 500 Internal Server Error when onError itself throws', async (t) => {
    let logError = t.mock.method(console, 'error', () => {})
    let listener = createRequestListener(
      () => {
        throw new Error('handler failed')
      },
      {
        onError() {
          throw new Error('onError failed')
        },
      },
    )

    let req = createMockRequest()
    let mock = createMockResponse({ req })

    await listener(req, mock.res)

    assert.equal(mock.status, 500)
    assert.equal(mock.body(), 'Internal Server Error')
    assert.equal(logError.mock.calls.length, 1)
  })

  it('reports a failed fallback write and closes the response', async (t) => {
    let responseWriteError = new Error('Initial write failed')
    let fallbackWriteError = new Error('Fallback write failed')
    let onError = t.mock.fn((_error: unknown) => new Response(null, { status: 500 }))
    let logError = t.mock.method(console, 'error', (_message: string, _error: unknown) => {})
    let listener = createRequestListener(() => new Response('ok'), { onError })
    let req = createMockRequest()
    let mock = createMockResponse({ req })
    t.mock.method(mock.res, 'writeHead', (status: number) => {
      throw status === 500 ? fallbackWriteError : responseWriteError
    })

    await listener(req, mock.res)

    assert.equal(mock.res.destroyed, true)
    assert.deepEqual(
      onError.mock.calls.map((call) => call.arguments),
      [[responseWriteError]],
    )
    assert.equal(logError.mock.calls[0].arguments[1], fallbackWriteError)
  })

  it('routes Request construction errors to onError without calling the handler', async (t) => {
    let handler = t.mock.fn((_request: Request, _client: ClientAddress) => new Response('ok'))
    let onError = t.mock.fn(() => new Response('boom', { status: 500 }))
    let listener = createRequestListener(handler, { onError })

    // `TRACE` is a forbidden method for the `Request` constructor, so `createRequest()` throws.
    let req = createMockRequest({ method: 'TRACE', headers: { Host: 'example.com' } })
    let mock = createMockResponse({ req })

    await listener(req, mock.res)

    assert.equal(handler.mock.callCount(), 0)
    assert.equal(onError.mock.callCount(), 1)
    assert.equal(mock.status, 500)
    assert.equal(mock.body(), 'boom')
  })

  it('passes a Request to rest-parameter handlers and routes their errors through onError', async (t) => {
    let receivedRequest: Request | undefined
    let okListener = createRequestListener((...args: [Request]) => {
      receivedRequest = args[0]
      return new Response('ok')
    })

    let req1 = createMockRequest({ url: '/hello', headers: { Host: 'example.com' } })
    let mock1 = createMockResponse({ req: req1 })
    await okListener(req1, mock1.res)

    assert.ok(receivedRequest instanceof Request)
    assert.equal(receivedRequest.url, 'http://example.com/hello')
    assert.equal(mock1.body(), 'ok')

    let onError = t.mock.fn((_error: unknown) => undefined)
    let errListener = createRequestListener(
      (..._args: [Request]) => {
        throw new Error('boom')
      },
      { onError },
    )

    let req2 = createMockRequest({ headers: { Host: 'example.com' } })
    let mock2 = createMockResponse({ req: req2 })
    await errListener(req2, mock2.res)

    assert.equal(onError.mock.callCount(), 1)
    assert.equal(mock2.status, 500)
  })

  it('does not forward request abort errors to onError when the response closes before the handler returns', async (t) => {
    let errorHandler = t.mock.fn()
    let listener = createRequestListener(
      async (request) =>
        await new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          })
        }),
      { onError: errorHandler },
    )

    let req = createMockRequest()
    let mock = createMockResponse({ req })

    let handled = listener(req, mock.res)
    mock.res.emit('close')
    await handled

    assert.equal(errorHandler.mock.calls.length, 0)
    assert.equal(mock.writeHeadCalls, 0)
    assert.equal(mock.endCalls, 0)
  })

  it('drops the response without writing when the request was aborted before send', async (t) => {
    let errorHandler = t.mock.fn()
    let listener = createRequestListener(
      (request) =>
        new Promise<Response>((resolve) => {
          request.signal.addEventListener(
            'abort',
            () => resolve(new Response('Internal Server Error', { status: 500 })),
            { once: true },
          )
        }),
      { onError: errorHandler },
    )

    let req = createMockRequest()
    let mock = createMockResponse({ req })

    let handled = listener(req, mock.res)
    mock.res.emit('close')
    await handled

    assert.equal(errorHandler.mock.calls.length, 0)
    assert.equal(mock.writeHeadCalls, 0)
    assert.equal(mock.writeCalls, 0)
    assert.equal(mock.endCalls, 0)
  })

  it('drops a late response after close when the handler does not read the request signal', async (t) => {
    let resolveResponse!: (response: Response) => void
    let handlerResponse = new Promise<Response>((resolve) => {
      resolveResponse = resolve
    })
    let errorHandler = t.mock.fn()
    let listener = createRequestListener((_request) => handlerResponse, { onError: errorHandler })

    let req = createMockRequest()
    let mock = createMockResponse({ req })

    let handled = listener(req, mock.res)
    mock.res.emit('close')
    resolveResponse(new Response('late'))
    await handled

    assert.equal(errorHandler.mock.calls.length, 0)
    assert.equal(mock.writeHeadCalls, 0)
    assert.equal(mock.writeCalls, 0)
    assert.equal(mock.endCalls, 0)
  })

  it('does not forward request abort errors to onError while streaming the response body', async (t) => {
    let encoder = new TextEncoder()
    let errorHandler = t.mock.fn()
    let listener = createRequestListener(
      (request) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode('first'))
              request.signal.addEventListener(
                'abort',
                () => controller.error(request.signal.reason),
                { once: true },
              )
            },
          }),
        ),
      { onError: errorHandler },
    )

    let req = createMockRequest()
    let mock = createMockResponse({
      req,
      onWrite() {
        mock.res.emit('close')
      },
    })

    await listener(req, mock.res)

    assert.equal(errorHandler.mock.calls.length, 0)
    assert.equal(mock.writeHeadCalls, 1)
    assert.equal(mock.endCalls, 0)
  })

  it('destroys the response without waiting for a slow error handler for committed stream errors', async (t) => {
    let encoder = new TextEncoder()
    let streamError = new Error('boom after commit')
    let resolveErrorHandler!: () => void
    let errorHandlerStarted = false
    let errorHandlerFinished = false
    let errorHandler = t.mock.fn(async () => {
      errorHandlerStarted = true
      await new Promise<void>((resolve) => {
        resolveErrorHandler = resolve
      })
      errorHandlerFinished = true
      return new Response('fallback', { status: 500 })
    })

    let req = createMockRequest()
    let resolveDestroyed!: () => void
    let responseDestroyed = new Promise<void>((resolve) => {
      resolveDestroyed = resolve
    })
    let mock = createMockResponse({
      req,
      onDestroy() {
        resolveDestroyed()
      },
    })

    let listener = createRequestListener(
      (_request) =>
        new Response(
          new ReadableStream({
            pull(controller) {
              if (mock.chunks.length === 0) {
                controller.enqueue(encoder.encode('partial'))
              } else {
                controller.error(streamError)
              }
            },
          }),
        ),
      { onError: errorHandler },
    )

    let handled = listener(req, mock.res)
    await responseDestroyed
    await handled

    assert.equal(mock.writeHeadCalls, 1)
    assert.equal(mock.endCalls, 0)
    assert.equal(errorHandler.mock.calls.length, 1)
    assert.equal(errorHandlerStarted, true)
    assert.equal(errorHandlerFinished, false)
    assert.equal(mock.destroyedError, streamError)
    assert.equal(mock.body(), 'partial')

    resolveErrorHandler()
  })

  it('rejects request body reads when the request aborts before ending', async (t) => {
    await assertListenerRequestBodyReadRejects(
      t,
      (request) => request.text(),
      (req) => {
        req.emit('aborted')
        req.emit('error', new Error('late socket error'))
      },
      (error, signalReason) => {
        assert.equal(error, signalReason)
        assert.equal((error as DOMException).name, 'AbortError')
      },
    )
  })

  it('rejects buffered request body reads when the request closes before ending', async (t) => {
    await assertListenerRequestBodyReadRejects(
      t,
      (request) => request.arrayBuffer(),
      (req) => {
        req.emit('close')
      },
      (error, signalReason) => {
        assert.equal(error, signalReason)
        assert.equal((error as DOMException).name, 'AbortError')
      },
    )
  })

  it('treats request body errors as request abort errors', async (t) => {
    let bodyError = new Error('client upload failed')

    await assertListenerRequestBodyReadRejects(
      t,
      (request) => request.bytes(),
      (req) => {
        req.emit('error', bodyError)
      },
      (error, signalReason) => {
        assert.equal(error, bodyError)
        assert.equal(signalReason, bodyError)
      },
    )
  })

  it('treats request body errors as request abort errors after response close', async (t) => {
    let bodyError = new Error('client upload failed')
    let bodyReadRejected = false
    let errorHandler = t.mock.fn()

    let listener = createRequestListener(
      async (request) => {
        try {
          await request.text()
          return new Response('ok')
        } catch (error) {
          bodyReadRejected = true
          throw error
        }
      },
      { onError: errorHandler },
    )

    let req = createPendingMockRequest()
    let mock = createMockResponse({ req })

    let handled = listener(req, mock.res)
    mock.res.emit('close')
    req.emit('error', bodyError)
    await handled

    assert.equal(bodyReadRejected, true)
    assert.equal(errorHandler.mock.calls.length, 0)
    assert.equal(mock.writeHeadCalls, 0)
    assert.equal(mock.writeCalls, 0)
    assert.equal(mock.endCalls, 0)
  })

  it('rejects already-aborted request body reads and absorbs late socket errors', async (t) => {
    let continueHandler!: () => void
    let handlerCanContinue = new Promise<void>((resolve) => {
      continueHandler = resolve
    })
    let reqRef: http.IncomingMessage | undefined

    await assertListenerRequestBodyReadRejects(
      t,
      async (request) => {
        await handlerCanContinue
        return await request.text()
      },
      (req) => {
        reqRef = req
        markMockRequestAborted(req)
        req.emit('aborted')
        continueHandler()
      },
      (error, signalReason) => {
        assert.equal(error, signalReason)
        assert.equal((error as DOMException).name, 'AbortError')
      },
    )

    assert.doesNotThrow(() => reqRef!.emit('error', new Error('late socket error')))
  })

  it('does not attach data listeners when the handler does not read the body', async () => {
    let handler: FetchHandler = async (_request) => new Response('ok')
    let listener = createRequestListener(handler)

    let req = createPendingMockRequest()
    let { res } = createMockResponse({ req })

    await listener(req, res)

    assert.equal(req.listenerCount('data'), 0)
  })

  it('applies backpressure and pauses the request when the body stream queue fills', async (t) => {
    let reader!: ReadableStreamDefaultReader<Uint8Array>
    let handler: FetchHandler = async (request) => {
      reader = request.body!.getReader()
      return new Response('ok')
    }
    let listener = createRequestListener(handler)

    let req = createPendingMockRequest()
    let pause = t.mock.method(req, 'pause')
    let { res } = createMockResponse({ req })

    let handled = listener(req, res)

    // Once `pull()` resumes the request, emit more chunks than the stream's queue holds.
    req.once('resume', () => {
      req.emit('data', Buffer.alloc(1024))
      req.emit('data', Buffer.alloc(1024))
      req.emit('data', Buffer.alloc(1024))
    })

    await reader.read()
    await handled

    assert.ok(
      pause.mock.calls.length >= 1,
      'Expected the request to be paused when the body queue fills',
    )
  })

  it('resolves client address from the socket by default and ignores proxy headers', async () => {
    let client = await captureClientAddress({
      headers: {
        Forwarded: 'for=203.0.113.43',
        'X-Forwarded-For': '203.0.113.43',
      },
      socket: {
        remoteAddress: '10.0.0.1',
        remoteFamily: 'IPv4',
        remotePort: 12345,
      },
    })

    assert.deepEqual(client, {
      address: '10.0.0.1',
      family: 'IPv4',
      port: 12345,
    })
  })

  it('resolves client address from Forwarded and X-Forwarded-For when proxies are trusted', async () => {
    let socket = {
      remoteAddress: '10.0.0.1',
      remoteFamily: 'IPv4',
      remotePort: 12345,
    }

    assert.deepEqual(
      await captureClientAddress(
        { headers: { 'X-Forwarded-For': '203.0.113.43, 10.0.0.1' }, socket },
        { trustProxy: true },
      ),
      { address: '203.0.113.43', family: 'IPv4', port: 12345 },
    )

    assert.deepEqual(
      await captureClientAddress(
        {
          headers: {
            Forwarded: 'for="[2001:db8:cafe::17]:4711"',
            'X-Forwarded-For': '203.0.113.43',
          },
          socket,
        },
        { trustProxy: true },
      ),
      { address: '2001:db8:cafe::17', family: 'IPv6', port: 4711 },
    )

    assert.deepEqual(
      await captureClientAddress(
        { headers: { Forwarded: 'for=203.0.113.43:5432' }, socket },
        { trustProxy: true },
      ),
      { address: '203.0.113.43', family: 'IPv4', port: 5432 },
    )

    // Unknown/obfuscated `Forwarded` `for` falls back to `X-Forwarded-For`, then to socket.
    assert.deepEqual(
      await captureClientAddress(
        {
          headers: {
            Forwarded: 'for=unknown',
            'X-Forwarded-For': '198.51.100.7',
          },
          socket,
        },
        { trustProxy: true },
      ),
      { address: '198.51.100.7', family: 'IPv4', port: 12345 },
    )

    assert.deepEqual(
      await captureClientAddress(
        { headers: { Forwarded: 'for=_hidden' }, socket },
        { trustProxy: true },
      ),
      { address: '10.0.0.1', family: 'IPv4', port: 12345 },
    )
  })
})

describe('createRequest', () => {
  it('constructs the URL from Host, :authority, socket encryption, and host/protocol options', () => {
    let fromHost = createMockRequest({ headers: { Host: 'example.com' } })
    assert.equal(
      createRequest(fromHost, createMockResponse({ req: fromHost }).res).url,
      'http://example.com/',
    )

    let fromAuthority = createMockRequest({ headers: { ':authority': 'example.com' } })
    assert.equal(
      createRequest(fromAuthority, createMockResponse({ req: fromAuthority }).res).url,
      'http://example.com/',
    )

    let encrypted = createMockRequest({
      headers: { Host: 'example.com' },
      socket: { encrypted: true },
    })
    assert.equal(
      createRequest(encrypted, createMockResponse({ req: encrypted }).res).url,
      'https://example.com/',
    )

    let defaultHost = createMockRequest()
    assert.equal(
      createRequest(defaultHost, createMockResponse({ req: defaultHost }).res).url,
      'http://localhost/',
    )

    assert.equal(
      createRequest(fromHost, createMockResponse({ req: fromHost }).res, {
        host: 'remix.run',
        protocol: 'https:',
      }).url,
      'https://remix.run/',
    )
  })

  it('ignores proxy headers by default', () => {
    let req = createMockRequest({
      url: '/secret?value=%2F',
      headers: {
        Host: 'tenant.example.com:8080',
        Forwarded: 'for=203.0.113.43; proto=https; host="example.com/../admin"',
        'X-Forwarded-Host': 'example.com?admin',
        'X-Forwarded-Proto': 'https',
      },
    })
    let request = createRequest(req, createMockResponse({ req }).res)
    assert.equal(request.url, 'http://tenant.example.com:8080/secret?value=%2F')
  })

  it('resolves trusted proxy protocol and host headers with correct precedence', () => {
    let forwarded = createMockRequest({
      headers: {
        Host: 'example.com',
        Forwarded: 'for=203.0.113.43; proto=https; host=remix.run',
      },
    })
    assert.equal(
      createRequest(forwarded, createMockResponse({ req: forwarded }).res, { trustProxy: true })
        .url,
      'https://remix.run/',
    )

    let quotedForwarded = createMockRequest({
      headers: {
        Host: 'example.com',
        Forwarded: 'for="[2001:db8:cafe::17]"; proto="https"; host="[2001:db8::1]:8080"',
        'X-Forwarded-Host': 'example.com/../admin',
      },
    })
    assert.equal(
      createRequest(quotedForwarded, createMockResponse({ req: quotedForwarded }).res, {
        trustProxy: true,
      }).url,
      'https://[2001:db8::1]:8080/',
    )

    let xForwarded = createMockRequest({
      headers: {
        Host: 'example.com',
        'X-Forwarded-Host': 'remix.run, example.com',
        'X-Forwarded-Proto': 'https, http',
      },
    })
    assert.equal(
      createRequest(xForwarded, createMockResponse({ req: xForwarded }).res, { trustProxy: true })
        .url,
      'https://remix.run/',
    )

    let invalidProto = createMockRequest({
      headers: {
        Host: 'example.com',
        Forwarded: 'proto=javascript',
        'X-Forwarded-Proto': 'file',
      },
    })
    assert.equal(
      createRequest(invalidProto, createMockResponse({ req: invalidProto }).res, {
        trustProxy: true,
      }).url,
      'http://example.com/',
    )

    let overridden = createMockRequest({
      headers: {
        Host: 'example.com/../admin',
        Forwarded: 'proto=https; host="example.com/../admin"',
        'X-Forwarded-Host': 'example.com/../admin',
      },
    })
    assert.equal(
      createRequest(overridden, createMockResponse({ req: overridden }).res, {
        host: '[2001:db8::1]:8080',
        protocol: 'http:',
        trustProxy: true,
      }).url,
      'http://[2001:db8::1]:8080/',
    )
  })

  it('enqueues request body chunks as plain Uint8Array instances', async () => {
    let req = createMockRequest({ method: 'POST', body: 'hello' })
    let request = createRequest(req, createMockResponse({ req }).res)

    let reader = request.body!.getReader()
    let { value } = await reader.read()
    assert.ok(value instanceof Uint8Array)
    assert.equal(value.constructor, Uint8Array)
    assert.equal(new TextDecoder().decode(value), 'hello')
  })

  it('omits the request body stream for bodyless HTTP/1 requests', async () => {
    let reqZero = createMockRequest({
      method: 'POST',
      headers: { Host: 'example.com', 'Content-Length': '0' },
    })
    let requestZero = createRequest(reqZero, createMockResponse({ req: reqZero }).res)
    assert.equal(requestZero.body, null)
    assert.equal(await requestZero.text(), '')

    let reqNone = createMockRequest({
      method: 'DELETE',
      headers: { Host: 'example.com' },
    })
    let requestNone = createRequest(reqNone, createMockResponse({ req: reqNone }).res)
    assert.equal(requestNone.body, null)

    let reqChunked = createMockRequest({
      method: 'POST',
      headers: { Host: 'example.com', 'Transfer-Encoding': 'chunked' },
      body: 'chunked',
    })
    let requestChunked = createRequest(reqChunked, createMockResponse({ req: reqChunked }).res)
    assert.notEqual(requestChunked.body, null)
    assert.equal(await requestChunked.text(), 'chunked')

    let reqLength = createMockRequest({
      method: 'POST',
      headers: { Host: 'example.com', 'Content-Length': '5' },
      body: 'hello',
    })
    let requestLength = createRequest(reqLength, createMockResponse({ req: reqLength }).res)
    assert.equal(await requestLength.text(), 'hello')

    let reqH2 = createMockRequest({
      method: 'POST',
      httpVersionMajor: 2,
      headers: { ':authority': 'example.com' },
      body: 'h2-body',
    })
    let requestH2 = createRequest(reqH2, createMockResponse({ req: reqH2 }).res)
    assert.equal(await requestH2.text(), 'h2-body')
  })
})

describe('createRequest request targets', () => {
  it('throws for literal backslashes in the path', () => {
    let req = createMockRequest({ url: '/files\\..\\notes.txt' })
    let mock = createMockResponse({ req })

    assert.throws(() => createRequest(req, mock.res), {
      message: 'Invalid request target: backslash in path',
    })
  })

  it('preserves encoded path backslashes, literal query backslashes, and normalizes dot segments', () => {
    let encoded = createMockRequest({ url: '/files%5C..%5Cnotes.txt?value=\\draft' })
    assert.equal(
      createRequest(encoded, createMockResponse({ req: encoded }).res).url,
      'http://localhost/files%5C..%5Cnotes.txt?value=\\draft',
    )

    let dotSegments = createMockRequest({ url: '/files/../notes.txt?value=%2F' })
    assert.equal(
      createRequest(dotSegments, createMockResponse({ req: dotSegments }).res).url,
      'http://localhost/notes.txt?value=%2F',
    )
  })
})

describe('createRequest authority', () => {
  it('throws for an invalid HTTP/2 authority without Host', () => {
    let req = createMockRequest({
      url: '/secret',
      headers: { ':authority': 'example.com/../admin' },
    })

    assert.throws(() => createRequest(req, createMockResponse({ req }).res), {
      message: 'Invalid request authority',
    })
  })

  it('throws for an invalid HTTP/2 authority before applying overrides', () => {
    let req = createMockRequest({
      headers: {
        ':authority': 'example.com/../admin',
        Host: 'example.com',
        Forwarded: 'host=proxy.example.com',
      },
    })

    assert.throws(
      () =>
        createRequest(req, createMockResponse({ req }).res, {
          host: 'app.example.com',
          trustProxy: true,
        }),
      { message: 'Invalid request authority' },
    )
  })

  it('throws for an invalid Host whose parsed host matches HTTP/2 authority', () => {
    let req = createMockRequest({
      headers: { ':authority': 'example.com', Host: 'example.com/../admin' },
    })

    assert.throws(
      () => createRequest(req, createMockResponse({ req }).res, { host: 'app.example.com' }),
      { message: 'Invalid request authority' },
    )
  })

  it('throws when Host and authority identify different hosts', () => {
    let req = createMockRequest({
      headers: { ':authority': 'example.com', Host: 'other.example.com' },
    })

    assert.throws(() => createRequest(req, createMockResponse({ req }).res), {
      message: 'Host header does not match :authority',
    })
  })

  it('throws for invalid authority syntax in host overrides', () => {
    let req = createMockRequest({ url: '/secret', headers: { Host: 'example.com' } })
    let res = createMockResponse({ req }).res

    for (let host of [
      '',
      'example.com\\admin',
      'example.com%2fadmin',
      'exam\tple.com',
      'example.123',
      'foo.0x123',
      '256.0.0.1',
      '1.2.3.4.5',
      'example.com:65536',
      'example.com:abc',
      '[::1',
    ]) {
      assert.throws(
        () => createRequest(req, res, { host }),
        { message: 'Invalid request authority' },
        `expected invalid authority to throw: ${host}`,
      )
    }
  })

  it('matches URL.parse for valid hostnames, IPv4, IPv6, punycode, and ports', () => {
    let longHost = `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.example.com`

    for (let host of [
      '127.0.0.1:3000',
      'api.example.com:0',
      'api.example.com:65535',
      'example.com:0080',
      'example.com:',
      'example.com.',
      'EXAMPLE.com',
      'a-b.c-d.com',
      '01.2.3.4',
      '1.2.3',
      'xn--nxasmq6b.com',
      '[::1]',
      '[::1]:3000',
      longHost,
    ]) {
      let req = createMockRequest({ url: '/ok' })
      let expected = new URL(`http://${host}/ok`).href
      assert.equal(createRequest(req, createMockResponse({ req }).res, { host }).url, expected)
    }
  })

  it('preserves URL hostname normalization and request-target encoding', () => {
    let req = createMockRequest({ url: '/secret%2Fvalue?next=%2Fadmin' })
    let request = createRequest(req, createMockResponse({ req }).res, {
      host: '%65XAMPLE.com:8080',
    })

    assert.equal(request.url, 'http://example.com:8080/secret%2Fvalue?next=%2Fadmin')
  })
})

describe('createRequest abort behavior', () => {
  it('aborts request.signal when response closes before finishing, but not after finish', () => {
    let req1 = createMockRequest()
    let mock1 = createMockResponse({ req: req1 })
    let request1 = createRequest(req1, mock1.res)

    assert.equal(request1.signal.aborted, false)
    mock1.res.emit('close')
    assert.equal(request1.signal.aborted, true)

    let req2 = createMockRequest()
    let mock2 = createMockResponse({ req: req2 })
    let request2 = createRequest(req2, mock2.res)

    mock2.res.emit('finish')
    mock2.res.emit('close')
    assert.equal(request2.signal.aborted, false)
  })

  it('aborts request.signal, rejects body reads, and ignores late errors when the request aborts', async () => {
    let req = createPendingMockRequest()
    let request = createRequest(req, createMockResponse({ req }).res)
    let body = request.text()

    req.emit('data', Buffer.from('partial'))
    req.emit('aborted')
    assert.doesNotThrow(() => req.emit('error', new Error('late socket error')))

    await assert.rejects(body, (error) => {
      assert.equal(error, request.signal.reason)
      assert.equal((error as DOMException).name, 'AbortError')
      return true
    })
    assert.equal(request.signal.aborted, true)
  })

  it('aborts request.signal and rejects body reads when the request errors before ending', async () => {
    let req = createPendingMockRequest()
    let request = createRequest(req, createMockResponse({ req }).res)
    let bodyError = new Error('client upload failed')
    let body = request.text()

    req.emit('data', Buffer.from('partial'))
    req.emit('error', bodyError)

    await assert.rejects(body, (error) => {
      assert.equal(error, bodyError)
      return true
    })
    assert.equal(request.signal.aborted, true)
    assert.equal(request.signal.reason, bodyError)
  })

  it('aborts request.signal and rejects body reads when the request closes before ending', async () => {
    let req = createPendingMockRequest()
    let request = createRequest(req, createMockResponse({ req }).res)
    let body = request.text()

    req.emit('data', Buffer.from('partial'))
    req.emit('close')

    await assert.rejects(body, (error) => {
      assert.equal(error, request.signal.reason)
      assert.equal((error as DOMException).name, 'AbortError')
      return true
    })
    assert.equal(request.signal.aborted, true)
  })

  it('aborts request.signal and rejects body reads when the request already aborted', async () => {
    let req = createPendingMockRequest()
    markMockRequestAborted(req)

    let request = createRequest(req, createMockResponse({ req }).res)
    let body = request.text()

    await assert.rejects(body, (error) => {
      assert.equal(error, request.signal.reason)
      assert.equal((error as DOMException).name, 'AbortError')
      return true
    })
    assert.equal(request.signal.aborted, true)
    assert.doesNotThrow(() => req.emit('error', new Error('late socket error')))
  })

  it('returns an already-aborted stable signal when accessed after response close', () => {
    let req = createMockRequest()
    let { res } = createMockResponse({ req })
    let request = createRequest(req, res)

    res.emit('close')

    let signal = request.signal
    assert.equal(signal.aborted, true)
    assert.equal((signal.reason as DOMException).name, 'AbortError')
    assert.equal(request.signal, signal)
  })

  it('propagates disconnect aborts to cloned request signals', () => {
    let req = createMockRequest()
    let { res } = createMockResponse({ req })
    let request = createRequest(req, res)
    let cloned = request.clone()
    let chainedClone = cloned.clone()

    let abortEvents = 0
    cloned.signal.addEventListener('abort', () => {
      abortEvents++
    })

    assert.equal(cloned.signal.aborted, false)
    assert.equal(chainedClone.signal.aborted, false)

    res.emit('close')

    assert.equal(abortEvents, 1)
    assert.equal(request.signal.aborted, true)
    assert.equal(cloned.signal.aborted, true)
    assert.equal(chainedClone.signal.aborted, true)
    assert.equal(cloned.signal.reason, request.signal.reason)
  })

  it('propagates aborts when forwarding with new Request(request, { signal: request.signal })', () => {
    let req = createMockRequest()
    let { res } = createMockResponse({ req })
    let request = createRequest(req, res)

    assert.equal(Object.getPrototypeOf(request), Request.prototype)
    let forwarded = new Request(request, { signal: request.signal })
    assert.equal(forwarded.signal.aborted, false)

    res.emit('close')

    assert.equal(forwarded.signal.aborted, true)
    assert.equal(forwarded.signal.reason, request.signal.reason)
  })

  it('marks request.signal aborted immediately when res is already destroyed before handler runs', async () => {
    let syncAborted = false
    let asyncPrefixAborted = false
    let cancelledStream = false

    let syncListener = createRequestListener((request) => {
      syncAborted = request.signal.aborted
      return new Response('ignored')
    })
    let req1 = createMockRequest()
    let { res: res1 } = createMockResponse({ req: req1 })
    res1.destroy()
    await syncListener(req1, res1)
    assert.equal(syncAborted, true)

    let asyncListener = createRequestListener(async (request) => {
      asyncPrefixAborted = request.signal.aborted
      await Promise.resolve()
      return new Response(
        new ReadableStream<Uint8Array>({
          cancel() {
            cancelledStream = true
          },
        }),
      )
    })
    let req2 = createMockRequest()
    let { res: res2 } = createMockResponse({ req: req2 })
    res2.destroy()
    await asyncListener(req2, res2)
    assert.equal(asyncPrefixAborted, true)
    assert.equal(cancelledStream, true)
  })
})

describe('createHeaders', () => {
  it('handles HTTP/1 string headers, array headers, and HTTP/2 pseudo-headers without mutating req.headers', () => {
    let req1 = createMockRequest({ headers: { Host: 'example.com', 'X-Test': 'one' } })
    let headers1 = createHeaders(req1)
    headers1.set('X-Test', 'mutated')
    assert.equal(req1.headers['x-test'], 'one')

    let reqArray = createMockRequest({ headers: { Host: 'example.com' } })
    reqArray.headers['x-multi'] = ['a', 'b']
    assert.equal(createHeaders(reqArray).get('X-Multi'), 'a, b')

    let req2 = createMockRequest({
      httpVersionMajor: 2,
      headers: { ':authority': 'example.com', ':method': 'GET', 'X-Test': 'two' },
    })
    assert.deepEqual([...createHeaders(req2)], [['x-test', 'two']])
  })
})

describe('sendResponse', () => {
  it('writes status, headers, and body and removes its close listener on completion', async () => {
    let req = createMockRequest()
    let mock = createMockResponse({ req })

    await sendResponse(
      mock.res,
      new Response('hello', {
        status: 201,
        statusText: 'Created',
        headers: { 'X-Custom': 'yes' },
      }),
    )

    assert.equal(mock.status, 201)
    assert.equal(mock.statusText, 'Created')
    assert.equal(mock.headers?.['x-custom'], 'yes')
    assert.equal(mock.body(), 'hello')
    assert.equal(mock.res.listenerCount('close'), 0)
  })

  it('cancels a streaming response body when the response closes before completion', async () => {
    let resolveCancelled!: () => void
    let cancelled = new Promise<void>((resolve) => {
      resolveCancelled = resolve
    })
    let resolveFirstWrite!: () => void
    let firstWrite = new Promise<void>((resolve) => {
      resolveFirstWrite = resolve
    })

    let req = createMockRequest()
    let mock = createMockResponse({
      req,
      onWrite() {
        resolveFirstWrite()
      },
    })

    let sending = sendResponse(
      mock.res,
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('first'))
          },
          cancel() {
            resolveCancelled()
          },
        }),
      ),
    )

    await firstWrite
    assert.equal(mock.body(), 'first')

    mock.res.emit('close')
    await Promise.all([sending, cancelled])
    assert.equal(mock.endCalls, 0)
  })
})

async function assertListenerRequestBodyReadRejects(
  t: TestContext,
  readBody: (request: Request) => Promise<unknown>,
  failRequest: (req: http.IncomingMessage) => void,
  assertError: (error: unknown, signalReason: unknown) => void,
): Promise<void> {
  let bodyReadRejected = false
  let bodyError: unknown
  let signalReason: unknown
  let signalAborted = false
  let errorHandler = t.mock.fn()

  let listener = createRequestListener(
    async (request) => {
      try {
        await readBody(request)
        return new Response('ok')
      } catch (error) {
        bodyReadRejected = true
        bodyError = error
        signalReason = request.signal.reason
        signalAborted = request.signal.aborted
        throw error
      }
    },
    { onError: errorHandler },
  )

  let req = createPendingMockRequest()
  let mock = createMockResponse({ req })

  let handled = listener(req, mock.res)
  req.emit('data', Buffer.from('partial'))
  failRequest(req)
  await handled

  assert.equal(bodyReadRejected, true)
  assert.equal(signalAborted, true)
  assertError(bodyError, signalReason)
  assert.equal(errorHandler.mock.calls.length, 0)
  assert.equal(mock.writeHeadCalls, 0)
  assert.equal(mock.writeCalls, 0)
  assert.equal(mock.endCalls, 0)
}

async function captureClientAddress(
  requestInit: Parameters<typeof createMockRequest>[0],
  options?: Parameters<typeof createRequestListener>[1],
): Promise<ClientAddress | undefined> {
  let clientAddress: ClientAddress | undefined
  let listener = createRequestListener(async (_request: Request, client: ClientAddress) => {
    clientAddress = client
    return new Response('ok')
  }, options)

  let req = createMockRequest(requestInit)
  let mock = createMockResponse({ req })
  await listener(req, mock.res)

  return clientAddress
}

function markMockRequestAborted(req: http.IncomingMessage): void {
  Object.defineProperties(req, {
    aborted: { value: true, configurable: true },
    readableAborted: { value: true, configurable: true },
  })
}

function createPendingMockRequest(): http.IncomingMessage {
  let rawHeaders = ['Transfer-Encoding', 'chunked']
  return Object.assign(
    new stream.Readable({
      read() {
        // Keep the request open until the test emits data/end/error events.
      },
    }),
    {
      url: '/',
      method: 'POST',
      httpVersionMajor: 1,
      rawHeaders,
      socket: {},
      headers: { [rawHeaders[0].toLowerCase()]: rawHeaders[1] },
    },
  ) as http.IncomingMessage
}

function createMockRequest({
  url = '/',
  method = 'GET',
  httpVersionMajor = 1,
  headers = {},
  socket = {},
  body,
}: {
  method?: string
  url?: string
  httpVersionMajor?: number
  headers?: Record<string, string>
  socket?: {
    encrypted?: boolean
    remoteAddress?: string
    remoteFamily?: string
    remotePort?: number
  }
  body?: string | Buffer
} = {}): http.IncomingMessage {
  if (body != null) headers = { 'Content-Length': String(Buffer.byteLength(body)), ...headers }
  let rawHeaders = Object.entries(headers).flatMap(([key, value]) => [key, value])

  return Object.assign(
    new stream.Readable({
      read() {
        if (body != null) this.push(Buffer.from(body))
        this.push(null)
      },
    }),
    {
      url,
      method,
      httpVersionMajor,
      rawHeaders,
      socket,
      headers: Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
      ),
    },
  ) as http.IncomingMessage
}

function createMockResponse({
  req = createMockRequest(),
  queuedHeaders,
  onWrite,
  onDestroy,
}: {
  req?: http.IncomingMessage
  queuedHeaders?: Map<string, string>
  onWrite?: (chunk: Uint8Array) => void
  onDestroy?: (error?: Error) => void
} = {}) {
  let state = {
    status: undefined as number | undefined,
    statusText: undefined as string | undefined,
    headers: undefined as Record<string, string | string[]> | undefined,
    chunks: [] as Uint8Array[],
    writeHeadCalls: 0,
    writeCalls: 0,
    endCalls: 0,
    destroyedError: undefined as Error | undefined,
    body() {
      return Buffer.concat(state.chunks).toString()
    },
    res: undefined as unknown as http.ServerResponse,
  }

  let writable = new stream.Writable()
  let res = Object.assign(writable, {
    req,
    writeHead(
      status: number,
      statusTextOrHeaders?: string | Record<string, string | string[]>,
      headers?: Record<string, string | string[]>,
    ) {
      state.writeHeadCalls++
      state.status = status
      if (typeof statusTextOrHeaders === 'string') {
        state.statusText = statusTextOrHeaders
        state.headers = headers
      } else {
        state.headers = statusTextOrHeaders
      }
    },
    write(chunk: Uint8Array) {
      state.writeCalls++
      state.chunks.push(chunk)
      onWrite?.(chunk)
      return true
    },
    end(chunk?: Uint8Array) {
      state.endCalls++
      if (chunk != null) state.chunks.push(chunk)
    },
    destroy(error?: Error) {
      state.destroyedError = error
      Object.defineProperty(res, 'destroyed', { value: true, configurable: true })
      res.emit('close')
      onDestroy?.(error)
      return res
    },
    getHeader(name: string) {
      return queuedHeaders?.get(name.toLowerCase())
    },
    removeHeader(name: string) {
      queuedHeaders?.delete(name.toLowerCase())
    },
  }) as unknown as http.ServerResponse

  Object.defineProperty(res, 'headersSent', {
    get() {
      return state.writeHeadCalls > 0
    },
  })

  state.res = res
  return state
}
