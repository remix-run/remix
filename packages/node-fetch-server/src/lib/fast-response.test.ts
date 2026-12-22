import * as assert from 'node:assert/strict'
import * as http from 'node:http'
import * as http2 from 'node:http2'
import * as net from 'node:net'
import { describe, it } from 'node:test'

import { FastResponse } from './fast-response.ts'
import { createRequestListener, sendResponse } from './request-listener.ts'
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
    assert.throws(() => FastResponse.redirect('not-a-url', 200), TypeError)
    assert.throws(() => FastResponse.redirect('https://example.com:99999/a'), TypeError)
    assert.throws(() => FastResponse.redirect('https://[invalid]/a'), TypeError)
    assert.throws(() => FastResponse.redirect('/relative'), TypeError)
    assert.throws(() => new FastResponse('hi', 'invalid' as unknown as ResponseInit), TypeError)
    assert.throws(
      () => new FastResponse('hi', { headers: null as unknown as HeadersInit }),
      TypeError,
    )
    assert.throws(
      () => FastResponse.json({}, { headers: null as unknown as HeadersInit }),
      TypeError,
    )
    let lockedStream = new ReadableStream<Uint8Array>()
    lockedStream.getReader()
    assert.throws(() => new FastResponse(lockedStream), TypeError)
  })

  it('snapshots caller-owned Headers instances and applies default Content-Type', () => {
    let headers = new Headers({ 'X-One': '1' })
    let response = new FastResponse('ok', { headers })
    headers.set('X-One', 'mutated')

    assert.equal(response.headers.get('X-One'), '1')
    assert.equal(response.headers.get('Content-Type'), 'text/plain;charset=UTF-8')

    let source = new Response(null, { status: 201, headers: { 'X-From': 'response' } })
    let clonedInit = new FastResponse('copied', source)
    assert.equal(clonedInit.status, 201)
    assert.equal(clonedInit.headers.get('X-From'), 'response')
    assert.equal(clonedInit.headers.get('Content-Type'), 'text/plain;charset=UTF-8')

    let blobRes = new FastResponse(new Blob(['abc'], { type: 'text/csv' }), {
      headers: new Headers({ 'X-Blob': '1' }),
    })
    assert.equal(blobRes.headers.get('Content-Type'), 'text/csv')
  })

  it('accepts non-array iterable headers and respects deleted Content-Type', async () => {
    let fromMap = new FastResponse('hello', {
      headers: new Map([['X-Map', 'yes']]) as unknown as HeadersInit,
    })
    assert.equal(fromMap.headers.get('X-Map'), 'yes')
    assert.equal(fromMap.headers.get('Content-Type'), 'text/plain;charset=UTF-8')

    let jsonFromMap = FastResponse.json(
      { ok: true },
      { headers: new Map([['X-Map', 'json']]) as unknown as HeadersInit },
    )
    assert.equal(jsonFromMap.headers.get('X-Map'), 'json')
    assert.equal(jsonFromMap.headers.get('Content-Type'), 'application/json')

    let jsonFromHeaders = FastResponse.json(
      { ok: true },
      { headers: new Headers({ 'Content-Type': 'application/vnd.api+json', 'X-Keep': '1' }) },
    )
    assert.equal(jsonFromHeaders.headers.get('Content-Type'), 'application/vnd.api+json')
    assert.equal(jsonFromHeaders.headers.get('X-Keep'), '1')

    let withoutContentType = new FastResponse('plain')
    withoutContentType.headers.delete('Content-Type')
    assert.equal(withoutContentType.headers.get('Content-Type'), null)
    assert.equal(await withoutContentType.text(), 'plain')
    assert.equal(withoutContentType.headers.get('Content-Type'), null)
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

  it('streams JSON as text and rejects a second read', async () => {
    let response = FastResponse.json({ ok: true })
    let reader = response.textStream().getReader()
    assert.deepEqual(await reader.read(), { done: false, value: '{"ok":true}' })
    assert.equal((await reader.read()).done, true)
    assert.equal(response.bodyUsed, true)
    assert.throws(() => response.textStream(), TypeError)
  })

  it('returns an empty text stream for a null body without consuming it', async () => {
    let response = new FastResponse(null)
    assert.equal((await response.textStream().getReader().read()).done, true)
    assert.equal(response.bodyUsed, false)
  })

  it('creates redirect and error responses matching native Response', () => {
    let redirect = FastResponse.redirect('https://EXAMPLE.COM:443/a/../next', 301)
    assert.equal(redirect.status, 301)
    assert.equal(redirect.ok, false)
    assert.equal(redirect.body, null)
    assert.equal(redirect.headers.get('Location'), 'https://example.com/next')
    assert.throws(() => redirect.headers.set('X-Mutable', '1'), TypeError)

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

        if (pathname === '/deleted-ct') {
          let res = new FastResponse('no-ct')
          res.headers.delete('Content-Type')
          return res
        }

        if (pathname === '/map-headers') {
          return new FastResponse('from-map', {
            headers: new Map([['X-Map', '1']]) as unknown as HeadersInit,
          })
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

    let deletedCtRes = await fetch(new URL('/deleted-ct', server.url))
    assert.equal(deletedCtRes.headers.get('Content-Type'), null)
    assert.equal(await deletedCtRes.text(), 'no-ct')

    let mapRes = await fetch(new URL('/map-headers', server.url))
    assert.equal(mapRes.headers.get('X-Map'), '1')
    assert.equal(mapRes.headers.get('Content-Type'), 'text/plain;charset=UTF-8')
    assert.equal(await mapRes.text(), 'from-map')
  })

  it('preserves FormData/URLSearchParams Content-Type, headers SameObject identity, and buffer snapshots', async () => {
    let fd = new FormData()
    fd.set('name', 'remix')
    let fdRes = new FastResponse(fd, { headers: new Headers({ 'X-Custom': '1' }) })
    assert.match(fdRes.headers.get('Content-Type') ?? '', /^multipart\/form-data; boundary=/)
    assert.equal((await fdRes.formData()).get('name'), 'remix')

    let paramsRes = new FastResponse(new URLSearchParams({ a: '1' }), {
      headers: new Headers({ 'X-Custom': '1' }),
    })
    assert.equal(
      paramsRes.headers.get('Content-Type'),
      'application/x-www-form-urlencoded;charset=UTF-8',
    )

    // `[SameObject]` on `headers` across `#materialize()` and post-materialization mutations.
    let sameObjRes = new FastResponse('hello')
    let headersRef = sameObjRes.headers
    assert.equal(await sameObjRes.text(), 'hello')
    assert.equal(sameObjRes.headers, headersRef)
    headersRef.set('X-After', 'yes')
    assert.equal(sameObjRes.headers.get('X-After'), 'yes')

    let cloneCheck = new FastResponse('clone-body')
    let cloneHeadersRef = cloneCheck.headers
    let firstClone = cloneCheck.clone()
    cloneHeadersRef.set('X-Later', '2')
    assert.equal(firstClone.headers.get('X-Later'), null)
    assert.equal(cloneCheck.clone().headers.get('X-Later'), '2')

    // Snapshots caller-owned plain objects and BufferSources at construction time.
    let plainHeaders = { 'X-Role': 'user' }
    let snapshotRes = new FastResponse('ok', { headers: plainHeaders })
    plainHeaders['X-Role'] = 'admin'
    assert.equal(snapshotRes.headers.get('X-Role'), 'user')

    let bytes = new Uint8Array([65, 66, 67])
    let bufRes = new FastResponse(bytes)
    bytes[0] = 90
    assert.equal(await bufRes.text(), 'ABC')

    let sab = new SharedArrayBuffer(3)
    new Uint8Array(sab).set([65, 66, 67])
    let sabRes = new FastResponse(new Uint8Array(sab) as unknown as BodyInit)
    let nativeSabRes = new Response(new Uint8Array(sab) as unknown as BodyInit)
    assert.equal(await sabRes.text(), await nativeSabRes.text())
    assert.equal(sabRes.headers.get('Content-Type'), nativeSabRes.headers.get('Content-Type'))
  })

  it('does not emit Content-Length alongside Transfer-Encoding or Trailer (RFC 9112)', async (t) => {
    let sendErrors: unknown[] = []
    let server = http.createServer((req, res) => {
      let pending: Promise<void>
      if (req.url === '/preset-te') {
        res.setHeader('Transfer-Encoding', 'chunked')
        pending = sendResponse(res, new FastResponse('chunked-body'))
      } else if (req.url === '/plain-te') {
        pending = sendResponse(
          res,
          new FastResponse('chunked-plain', {
            headers: { 'Transfer-Encoding': 'chunked' },
          }),
        )
      } else {
        pending = sendResponse(
          res,
          new FastResponse('trailer-body', {
            headers: { Trailer: 'X-Checksum' },
          }),
        )
      }
      pending.catch((error) => sendErrors.push(error))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(
      () =>
        new Promise<void>((resolve, reject) => {
          server.closeAllConnections()
          server.close((error) => (error ? reject(error) : resolve()))
        }),
    )

    let address = server.address()
    assert.ok(address && typeof address !== 'string')
    let { port } = address

    function readRawResponse(path: string): Promise<{ head: string; body: string }> {
      return new Promise((resolve, reject) => {
        let socket = net.connect({ host: '127.0.0.1', port })
        t.after(() => socket.destroy())
        let data = ''
        socket.on('connect', () => {
          socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`)
        })
        socket.on('data', (chunk) => {
          data += chunk.toString('latin1')
        })
        socket.on('end', () => {
          let sep = data.indexOf('\r\n\r\n')
          resolve({ head: data.slice(0, sep).toLowerCase(), body: data.slice(sep + 4) })
        })
        socket.on('error', reject)
      })
    }

    let cases = [
      {
        path: '/preset-te',
        expectedHeader: 'transfer-encoding: chunked',
        bodyText: 'chunked-body',
      },
      {
        path: '/plain-te',
        expectedHeader: 'transfer-encoding: chunked',
        bodyText: 'chunked-plain',
      },
      { path: '/trailer', expectedHeader: 'trailer: x-checksum', bodyText: 'trailer-body' },
    ]
    for (let { path, expectedHeader, bodyText } of cases) {
      let { head, body } = await readRawResponse(path)
      assert.ok(head.startsWith('http/1.1 200 '), `Expected 200 for ${path}, got:\n${head}`)
      assert.ok(
        head.includes(expectedHeader),
        `Expected ${expectedHeader} for ${path}, got:\n${head}`,
      )
      assert.ok(body.includes(bodyText), `Expected body ${bodyText} for ${path}`)
      assert.equal(
        head.includes('content-length:'),
        false,
        `Expected no Content-Length for ${path}, got:\n${head}`,
      )
    }
    assert.deepEqual(sendErrors, [])
  })

  it('deduplicates plain-object headers, normalizes values, preserves Latin-1 obs-text, and prevents shared-header poisoning', async (t) => {
    let server = http.createServer((req, res) => {
      if (req.url === '/dup-cl') {
        let lowerContentLength = 'Content-Length'.toLowerCase()
        void sendResponse(
          res,
          new FastResponse('hello', {
            headers: { [lowerContentLength]: '5', 'Content-Length': '10' },
          }),
        )
        return
      }
      if (req.url === '/untrimmed') {
        void sendResponse(
          res,
          new FastResponse('ok', {
            headers: {
              'X-Trim': '  abc  ',
              'X-Undef': undefined as unknown as string,
            },
          }),
        )
        return
      }
      if (req.url === '/latin1') {
        void sendResponse(
          res,
          new FastResponse('ok', {
            statusText: 'caf\u00e9',
            headers: { 'X-Latin1': 'caf\u00e9' },
          }),
        )
        return
      }
      if (req.url === '/poison-1') {
        res.setHeader('Transfer-Encoding', 'chunked')
        let origWriteHead = res.writeHead.bind(res)
        res.writeHead = ((
          statusCode: number,
          statusMessage?: string | http.OutgoingHttpHeaders,
          headers?: http.OutgoingHttpHeaders,
        ) => {
          let hdrs = (typeof statusMessage === 'object' ? statusMessage : headers) as
            | Record<string, string>
            | undefined
          if (hdrs) hdrs['X-Leaked'] = 'secret'
          return origWriteHead(statusCode, statusMessage as string, headers)
        }) as typeof res.writeHead
        void sendResponse(res, FastResponse.json({ first: true }))
        return
      }
      if (req.url === '/poison-2') {
        void sendResponse(res, FastResponse.json({ second: true }))
        return
      }
      if (req.url === '/materialized') {
        let fr = new FastResponse('mat-body', { headers: { 'X-Mat': '1' } })
        fr.clone()
        void sendResponse(res, fr)
        return
      }
      if (req.url === '/params') {
        void sendResponse(res, new FastResponse(new URLSearchParams({ k: 'v' })))
        return
      }
      if (req.url === '/empty-str') {
        void sendResponse(res, new FastResponse(''))
        return
      }
      if (req.url === '/not-modified') {
        void sendResponse(res, new FastResponse(null, { status: 304 }))
        return
      }
      void sendResponse(res, new FastResponse('explicit', { headers: { 'Content-Length': '8' } }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(
      () =>
        new Promise<void>((resolve, reject) => {
          server.closeAllConnections()
          server.close((error) => (error ? reject(error) : resolve()))
        }),
    )

    let address = server.address()
    assert.ok(address && typeof address !== 'string')
    let { port } = address

    function readRaw(path: string): Promise<Buffer> {
      return new Promise((resolve, reject) => {
        let socket = net.connect({ host: '127.0.0.1', port })
        t.after(() => socket.destroy())
        let chunks: Buffer[] = []
        socket.on('connect', () => {
          socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`)
        })
        socket.on('data', (chunk) => chunks.push(chunk))
        socket.on('end', () => resolve(Buffer.concat(chunks)))
        socket.on('error', reject)
      })
    }

    // Conflicting Content-Length keys fall back to Headers normalization (only 1 Content-Length header).
    let dupHead = (await readRaw('/dup-cl')).toString('latin1').split('\r\n\r\n')[0].toLowerCase()
    assert.equal(dupHead.match(/^content-length:/gm)?.length, 1)

    let untrimmedRes = await fetch(`http://127.0.0.1:${port}/untrimmed`)
    assert.equal(untrimmedRes.headers.get('X-Trim'), 'abc')
    assert.equal(untrimmedRes.headers.get('X-Undef'), 'undefined')

    // Latin-1 obs-text (0xe9) stays single-byte 0xe9 in HTTP/1 headers and statusText (not UTF-8 0xc3 0xa9).
    let latin1Raw = await readRaw('/latin1')
    let latin1Head = latin1Raw.subarray(0, latin1Raw.indexOf('\r\n\r\n'))
    assert.ok(latin1Head.includes(Buffer.from([0x63, 0x61, 0x66, 0xe9])))
    assert.equal(latin1Head.includes(Buffer.from([0x63, 0x61, 0x66, 0xc3, 0xa9])), false)

    // Mutating headers in a writeHead wrapper does not poison subsequent FastResponse.json() calls.
    let p1 = await fetch(`http://127.0.0.1:${port}/poison-1`)
    assert.equal(p1.headers.get('X-Leaked'), 'secret')
    let p2 = await fetch(`http://127.0.0.1:${port}/poison-2`)
    assert.equal(p2.headers.get('X-Leaked'), null)
    assert.deepEqual(await p2.json(), { second: true })

    let matRes = await fetch(`http://127.0.0.1:${port}/materialized`)
    assert.equal(matRes.headers.get('X-Mat'), '1')
    assert.equal(await matRes.text(), 'mat-body')

    let paramsRes = await fetch(`http://127.0.0.1:${port}/params`)
    assert.equal(
      paramsRes.headers.get('Content-Type'),
      'application/x-www-form-urlencoded;charset=UTF-8',
    )
    assert.equal(await paramsRes.text(), 'k=v')

    let emptyStrRes = await fetch(`http://127.0.0.1:${port}/empty-str`)
    assert.equal(emptyStrRes.headers.get('Content-Length'), '0')
    assert.equal(await emptyStrRes.text(), '')

    let notModHead = (await readRaw('/not-modified'))
      .toString('latin1')
      .split('\r\n\r\n')[0]
      .toLowerCase()
    assert.ok(notModHead.startsWith('http/1.1 304 '))
    assert.equal(notModHead.includes('content-length:'), false)

    let explicitHead = (await readRaw('/explicit'))
      .toString('latin1')
      .split('\r\n\r\n')[0]
      .toLowerCase()
    assert.equal(explicitHead.match(/^content-length:/gm)?.length, 1)
  })

  it('marks FastResponse bodyUsed after sendResponse() without breaking .body access', async (t) => {
    let sentResponses: FastResponse[] = []
    let server = http.createServer((req, res) => {
      if (req.url === '/stream') {
        let stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('stream-ok'))
            controller.close()
          },
        })
        let fr = new FastResponse(stream)
        sentResponses.push(fr)
        void sendResponse(res, fr)
        return
      }
      let fr = new FastResponse('text-ok')
      sentResponses.push(fr)
      void sendResponse(res, fr)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(
      () =>
        new Promise<void>((resolve, reject) => {
          server.closeAllConnections()
          server.close((error) => (error ? reject(error) : resolve()))
        }),
    )

    let address = server.address()
    assert.ok(address && typeof address !== 'string')

    let r1 = await fetch(`http://127.0.0.1:${address.port}/stream`)
    assert.equal(await r1.text(), 'stream-ok')
    assert.equal(sentResponses[0].bodyUsed, true)
    assert.doesNotThrow(() => sentResponses[0].body)
    await assert.rejects(() => sentResponses[0].text(), TypeError)

    let r2 = await fetch(`http://127.0.0.1:${address.port}/text`)
    assert.equal(await r2.text(), 'text-ok')
    assert.equal(sentResponses[1].bodyUsed, true)
    assert.throws(() => sentResponses[1].clone(), TypeError)
    assert.throws(() => sentResponses[1].textStream(), TypeError)
  })

  it('cancels ReadableStream bodies on HEAD requests via sendResponse()', async (t) => {
    let cancelled = false
    let server = http.createServer((_req, res) => {
      let stream = new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true
        },
      })
      void sendResponse(
        res,
        new FastResponse(stream, { headers: { 'Content-Type': 'text/plain' } }),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(
      () =>
        new Promise<void>((resolve, reject) => {
          server.closeAllConnections()
          server.close((error) => (error ? reject(error) : resolve()))
        }),
    )

    let address = server.address()
    assert.ok(address && typeof address !== 'string')

    let res = await fetch(`http://127.0.0.1:${address.port}/`, { method: 'HEAD' })
    assert.equal(res.status, 200)
    assert.equal(await res.text(), '')
    assert.equal(cancelled, true)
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
    let client: http2.ClientHttp2Session | undefined
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(async () => {
      client?.destroy()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    })
    let address = server.address()
    assert.ok(address && typeof address !== 'string')

    client = http2.connect(`http://127.0.0.1:${address.port}`)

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
