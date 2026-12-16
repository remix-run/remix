import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as https from 'node:https'
import * as net from 'node:net'
import * as path from 'node:path'
import * as tls from 'node:tls'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { FastResponse } from './fast-response.ts'
import { FastIncomingMessage } from './node-request.ts'
import { createRequestListener } from './request-listener.ts'
import type { ServeOptions } from './serve.ts'
import { serve } from './serve.ts'
import { createTestServer } from './test-server.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const tlsOptions: tls.TlsOptions = {
  key: fs.readFileSync(path.join(__dirname, '../../demos/http2/server.key')),
  cert: fs.readFileSync(path.join(__dirname, '../../demos/http2/server.crt')),
}

function createDeferred<value = void>(): {
  promise: Promise<value>
  resolve: (value: value | PromiseLike<value>) => void
  reject: (reason?: unknown) => void
} {
  let resolve!: (value: value | PromiseLike<value>) => void
  let reject!: (reason?: unknown) => void
  let promise = new Promise<value>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function expectConnectionRefused(port: number, host = '127.0.0.1'): Promise<void> {
  return new Promise((resolve, reject) => {
    let socket = net.connect({ port, host })
    socket.once('connect', () => {
      socket.destroy()
      reject(new Error('Expected connection to be refused'))
    })
    socket.once('error', (error: NodeJS.ErrnoException) => {
      socket.destroy()
      if (error.code === 'ECONNREFUSED') {
        resolve()
      } else {
        reject(error)
      }
    })
  })
}

function httpsGet(
  url: URL,
  agent?: https.Agent,
): Promise<{ status: number | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    let req = https.get(url, { rejectUnauthorized: false, agent: agent ?? false }, (res) => {
      let chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
      res.on('error', reject)
    })
    req.on('error', reject)
  })
}

describe('serve()', () => {
  it('starts an HTTP server and handles requests', async (t) => {
    let observedPendingDuringFetch = 0
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        observedPendingDuringFetch = server.pendingRequests
        let url = new URL(request.url)
        return new Response(`Hello ${url.pathname}`)
      },
    })
    t.after(() => server.stop(true))

    assert.equal(server.protocol, 'http')
    assert.equal(server.hostname, '127.0.0.1')
    assert.ok(server.port > 0)
    assert.equal(server.url.href, `http://127.0.0.1:${server.port}/`)
    assert.equal(server.pendingRequests, 0)
    assert.ok(server.server instanceof http.Server)

    let response = await fetch(new URL('/world', server.url))
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Hello /world')
    assert.equal(observedPendingDuringFetch, 1)
    assert.equal(server.pendingRequests, 0)
  })

  it('defaults hostname to localhost when omitted or empty', async (t) => {
    let omitted = await serve({
      port: 0,
      fetch() {
        return new Response('ok')
      },
    })
    t.after(() => omitted.stop(true))

    assert.equal(omitted.hostname, 'localhost')
    assert.equal(omitted.url.href, `http://localhost:${omitted.port}/`)

    let empty = await serve({
      port: 0,
      hostname: '',
      fetch() {
        return new Response('ok')
      },
    })
    t.after(() => empty.stop(true))

    assert.equal(empty.hostname, 'localhost')
    assert.equal(empty.url.href, `http://localhost:${empty.port}/`)
  })

  it('preserves explicit wildcard hostnames', async (t) => {
    let server = await serve({
      port: 0,
      hostname: '0.0.0.0',
      fetch() {
        return new Response('wildcard')
      },
    })
    t.after(() => server.stop(true))

    assert.equal(server.hostname, '0.0.0.0')
    assert.equal(server.url.href, `http://0.0.0.0:${server.port}/`)
  })

  it('formats IPv6 hostnames with brackets in url and accepts bracketed IPv6 input', async (t) => {
    let plain = await serve({
      port: 0,
      hostname: '::1',
      fetch() {
        return new Response('ipv6')
      },
    })
    t.after(() => plain.stop(true))

    assert.equal(plain.hostname, '::1')
    assert.equal(plain.url.href, `http://[::1]:${plain.port}/`)

    let plainResponse = await fetch(plain.url)
    assert.equal(await plainResponse.text(), 'ipv6')

    let bracketed = await serve({
      port: 0,
      hostname: '[::1]',
      fetch() {
        return new Response('bracketed-ipv6')
      },
    })
    t.after(() => bracketed.stop(true))

    assert.equal(bracketed.hostname, '::1')
    assert.equal(bracketed.url.href, `http://[::1]:${bracketed.port}/`)

    let bracketedResponse = await fetch(bracketed.url)
    assert.equal(await bracketedResponse.text(), 'bracketed-ipv6')
  })

  it('passes client address to two-argument fetch handlers and forwards listener options', async (t) => {
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      trustProxy: true,
      onError(error) {
        return new Response(`Custom: ${error instanceof Error ? error.message : String(error)}`, {
          status: 502,
        })
      },
      fetch(request, client) {
        if (new URL(request.url).pathname === '/boom') {
          throw new Error('kaboom')
        }
        return Response.json({
          url: request.url,
          address: client.address,
        })
      },
    })
    t.after(() => server.stop(true))

    let okResponse = await fetch(new URL('/info', server.url), {
      headers: {
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'app.example.com',
        'X-Forwarded-For': '203.0.113.10',
      },
    })
    assert.deepEqual(await okResponse.json(), {
      url: 'https://app.example.com/info',
      address: '203.0.113.10',
    })

    let errorResponse = await fetch(new URL('/boom', server.url))
    assert.equal(errorResponse.status, 502)
    assert.equal(await errorResponse.text(), 'Custom: kaboom')
    assert.equal(server.pendingRequests, 0)
  })

  it('normalizes protocol option with or without a trailing colon', async (t) => {
    let withoutColon = await serve({
      port: 0,
      hostname: '127.0.0.1',
      protocol: 'https',
      fetch(request) {
        return new Response(request.url)
      },
    })
    t.after(() => withoutColon.stop(true))

    let res1 = await fetch(new URL('/a', withoutColon.url))
    assert.equal(await res1.text(), `https://127.0.0.1:${withoutColon.port}/a`)

    let withColon = await serve({
      port: 0,
      hostname: '127.0.0.1',
      protocol: 'https:',
      fetch(request) {
        return new Response(request.url)
      },
    })
    t.after(() => withColon.stop(true))

    let res2 = await fetch(new URL('/b', withColon.url))
    assert.equal(await res2.text(), `https://127.0.0.1:${withColon.port}/b`)
  })

  it('accepts router-style fetch methods and dynamic tls options with contextual typing', async (t) => {
    let router = {
      async fetch(input: string | URL | Request, _init?: RequestInit): Promise<Response> {
        let request = input instanceof Request ? input : new Request(input)
        return new Response(new URL(request.url).pathname)
      },
    }

    let maybeTls: tls.TlsOptions | undefined = undefined

    let routerServer = await serve({
      port: 0,
      hostname: '127.0.0.1',
      tls: maybeTls,
      fetch: router.fetch,
    })
    t.after(() => routerServer.stop(true))

    let response = await fetch(new URL('/albums', routerServer.url))
    assert.equal(await response.text(), '/albums')

    let clientServer = await serve({
      port: 0,
      hostname: '127.0.0.1',
      tls: maybeTls,
      fetch(request, client) {
        return Response.json({ pathname: new URL(request.url).pathname, address: client.address })
      },
    })
    t.after(() => clientServer.stop(true))

    let clientResponse = await fetch(new URL('/client', clientServer.url))
    assert.deepEqual(await clientResponse.json(), { pathname: '/client', address: '127.0.0.1' })

    let typedOptions: ServeOptions = {
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => new Response('typed'),
    }
    let typedServer = await serve(typedOptions)
    t.after(() => typedServer.stop(true))

    let typedResponse = await fetch(typedServer.url)
    assert.equal(await typedResponse.text(), 'typed')
  })

  it('rejects when the port is already in use', async (t) => {
    let first = await serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch() {
        return new Response('first')
      },
    })
    t.after(() => first.stop(true))

    await assert.rejects(
      serve({
        port: first.port,
        hostname: '127.0.0.1',
        fetch() {
          return new Response('second')
        },
      }),
      (error: unknown) =>
        error instanceof Error && (error as NodeJS.ErrnoException).code === 'EADDRINUSE',
    )
  })

  it('decrements pendingRequests when a client aborts mid-request', async (t) => {
    let requestStarted = createDeferred()
    let requestAborted = createDeferred()
    let responseClosed = createDeferred()

    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        requestStarted.resolve()
        request.signal.addEventListener('abort', () => requestAborted.resolve(), { once: true })
        return new Promise<Response>(() => {})
      },
    })
    t.after(() => server.stop(true))

    server.server.once('request', (_req, res) => {
      res.once('close', () => responseClosed.resolve())
    })

    let req = http.get({ host: '127.0.0.1', port: server.port, agent: false })
    req.on('error', () => {})
    t.after(() => req.destroy())

    await requestStarted.promise
    assert.equal(server.pendingRequests, 1)

    req.destroy()
    await Promise.all([requestAborted.promise, responseClosed.promise])
    assert.equal(server.pendingRequests, 0)
  })

  it('closes speculative zero-byte TCP connections during graceful stop()', async (t) => {
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch() {
        return new Response('ok')
      },
    })
    t.after(() => server.stop(true))

    let serverAccepted = createDeferred()
    server.server.once('connection', () => serverAccepted.resolve())

    let clientSocket = net.connect({ port: server.port, host: '127.0.0.1' })
    t.after(() => clientSocket.destroy())

    let clientConnected = createDeferred()
    let clientClosed = createDeferred()
    clientSocket.once('connect', () => clientConnected.resolve())
    clientSocket.once('close', () => clientClosed.resolve())

    await Promise.all([clientConnected.promise, serverAccepted.promise])

    await server.stop()
    await clientClosed.promise
  })

  it('closes idle keep-alive sockets immediately while waiting for active requests during stop()', async (t) => {
    let activeStarted = createDeferred()
    let releaseResponse = createDeferred()

    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        if (new URL(request.url).pathname === '/idle') {
          return new Response('idle-ok')
        }
        activeStarted.resolve()
        let stream = new ReadableStream({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode('part1-'))
            await releaseResponse.promise
            controller.enqueue(new TextEncoder().encode('part2'))
            controller.close()
          },
        })
        return new Response(stream, {
          headers: { 'Content-Type': 'text/plain' },
        })
      },
    })
    t.after(() => server.stop(true))

    // Establish an idle keep-alive socket first.
    let idleSocketClosed = createDeferred()
    let idleResponseClosed = createDeferred()
    server.server.once('connection', (socket) => {
      socket.once('close', () => idleSocketClosed.resolve())
    })
    server.server.once('request', (_req, res) => {
      res.once('close', () => idleResponseClosed.resolve())
    })

    let idleAgent = new http.Agent({ keepAlive: true })
    t.after(() => idleAgent.destroy())

    await new Promise<void>((resolve, reject) => {
      let req = http.get(
        { host: '127.0.0.1', port: server.port, path: '/idle', agent: idleAgent },
        (res) => {
          res.resume()
          res.once('end', resolve)
          res.once('error', reject)
        },
      )
      req.on('error', reject)
    })
    await idleResponseClosed.promise

    // Now start an active streaming request on a second keep-alive socket.
    let activeAgent = new http.Agent({ keepAlive: true })
    t.after(() => activeAgent.destroy())

    let firstChunkReceived = createDeferred()
    let responseDone = new Promise<string>((resolve, reject) => {
      let req = http.get(
        { host: '127.0.0.1', port: server.port, path: '/stream', agent: activeAgent },
        (res) => {
          let chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => {
            chunks.push(chunk)
            firstChunkReceived.resolve()
          })
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
          res.on('error', reject)
        },
      )
      req.on('error', reject)
    })

    await Promise.all([activeStarted.promise, firstChunkReceived.promise])
    assert.equal(server.pendingRequests, 1)

    let stopped = false
    let stopPromise = server.stop().then(() => {
      stopped = true
    })

    // The idle keep-alive socket closes immediately and new connections are refused,
    // while stop() continues waiting on the active streaming request.
    await Promise.all([idleSocketClosed.promise, expectConnectionRefused(server.port)])
    assert.equal(stopped, false)
    assert.equal(server.pendingRequests, 1)

    releaseResponse.resolve()
    assert.equal(await responseDone, 'part1-part2')
    await stopPromise
    assert.equal(stopped, true)
    assert.equal(server.pendingRequests, 0)
  })

  it('escalates an in-progress graceful stop() when stop(true) is called', async (t) => {
    let requestStarted = createDeferred()
    let neverResolves = new Promise<Response>(() => {})

    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch() {
        requestStarted.resolve()
        return neverResolves
      },
    })
    t.after(() => server.stop(true))

    let reqError = createDeferred()
    let req = http.get({ host: '127.0.0.1', port: server.port, agent: false })
    req.on('error', () => reqError.resolve())
    t.after(() => req.destroy())

    await requestStarted.promise

    let gracefulStop = server.stop()
    let forceStop = server.stop(true)
    assert.equal(gracefulStop, forceStop)

    await Promise.all([gracefulStop, reqError.promise])
    assert.equal(server.pendingRequests, 0)
  })

  it('is idempotent when stop() is called repeatedly', async (t) => {
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch() {
        return new Response('ok')
      },
    })
    t.after(() => server.stop(true))

    let first = server.stop()
    let second = server.stop()
    assert.equal(first, second)
    await first
    await server.stop()
    await server.stop(true)
  })

  it('preserves sockets that have already sent partial request bytes during graceful stop()', async (t) => {
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        return new Response(`completed ${new URL(request.url).pathname}`)
      },
    })
    t.after(() => server.stop(true))

    let firstChunkRead = createDeferred()
    server.server.once('connection', (socket) => {
      socket.once('data', () => firstChunkRead.resolve())
    })

    let clientSocket = net.connect({ port: server.port, host: '127.0.0.1' })
    t.after(() => clientSocket.destroy())

    let connected = createDeferred()
    clientSocket.once('connect', () => connected.resolve())
    await connected.promise

    // Send only the request line so bytesRead > 0 before graceful shutdown begins.
    clientSocket.write('GET /partial HTTP/1.1\r\n')
    await firstChunkRead.promise

    let stopped = false
    let stopPromise = server.stop().then(() => {
      stopped = true
    })

    await expectConnectionRefused(server.port)
    assert.equal(stopped, false)

    let responseBody = new Promise<string>((resolve, reject) => {
      let chunks: Buffer[] = []
      clientSocket.on('data', (chunk: Buffer) => chunks.push(chunk))
      clientSocket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      clientSocket.on('error', reject)
    })

    clientSocket.write('Host: 127.0.0.1\r\n\r\n')

    let rawResponse = await responseBody
    assert.match(rawResponse, /^HTTP\/1\.1 200 [^\r\n]*\r\n/)
    assert.equal(
      rawResponse.slice(rawResponse.indexOf('\r\n\r\n') + 4),
      '12\r\ncompleted /partial\r\n0\r\n\r\n',
    )
    await stopPromise
    assert.equal(stopped, true)
  })

  it('forwards serverOptions and exposes closeIdleConnections(), ref(), and unref()', async (t) => {
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      serverOptions: { keepAliveTimeout: 12_345 },
      fetch() {
        return new Response('ok')
      },
    })
    t.after(() => server.stop(true))

    assert.equal(server.server.keepAliveTimeout, 12_345)
    let unrefSpy = t.mock.method(server.server, 'unref')
    let refSpy = t.mock.method(server.server, 'ref')
    server.unref()
    server.ref()
    assert.equal(unrefSpy.mock.callCount(), 1)
    assert.equal(refSpy.mock.callCount(), 1)

    let socketClosed = createDeferred()
    let responseClosed = createDeferred()
    server.server.once('connection', (socket) => {
      socket.once('close', () => socketClosed.resolve())
    })
    server.server.once('request', (_req, res) => {
      res.once('close', () => responseClosed.resolve())
    })

    let agent = new http.Agent({ keepAlive: true })
    t.after(() => agent.destroy())

    await new Promise<void>((resolve, reject) => {
      let req = http.get({ host: '127.0.0.1', port: server.port, agent }, (res) => {
        res.resume()
        res.once('end', resolve)
        res.once('error', reject)
      })
      req.on('error', reject)
    })
    await responseClosed.promise

    server.closeIdleConnections()
    await socketClosed.promise
  })

  it('supports async disposal via Symbol.asyncDispose', async () => {
    let port: number
    {
      await using server = await serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch() {
          return new Response('disposable')
        },
      })
      port = server.port

      let response = await fetch(server.url)
      assert.equal(await response.text(), 'disposable')
    }

    await expectConnectionRefused(port)
  })

  it('supports HTTPS via tls options, forwards serverOptions, and closes speculative TLS connections during stop()', async (t) => {
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      serverOptions: { keepAliveTimeout: 23_456 },
      tls: { ...tlsOptions, keepAlive: undefined },
      fetch(request) {
        return new Response(request.url)
      },
    })
    t.after(() => server.stop(true))

    assert.equal(server.protocol, 'https')
    assert.equal(server.url.href, `https://127.0.0.1:${server.port}/`)
    assert.ok(server.server instanceof https.Server)
    assert.equal(server.server.keepAliveTimeout, 23_456)

    let response = await httpsGet(new URL('/secure', server.url))
    assert.equal(response.status, 200)
    assert.equal(response.body, `https://127.0.0.1:${server.port}/secure`)

    // Open a speculative TLS connection (handshake completed, zero HTTP bytes sent)
    // and a raw pre-handshake TCP connection (zero TCP bytes sent).
    let tlsAccepted = createDeferred()
    server.server.once('secureConnection', () => tlsAccepted.resolve())

    let tlsClient = tls.connect({
      port: server.port,
      host: '127.0.0.1',
      rejectUnauthorized: false,
    })
    t.after(() => tlsClient.destroy())

    let tlsConnected = createDeferred()
    let tlsClosed = createDeferred()
    tlsClient.once('secureConnect', () => tlsConnected.resolve())
    tlsClient.once('close', () => tlsClosed.resolve())

    await Promise.all([tlsConnected.promise, tlsAccepted.promise])

    let rawAccepted = createDeferred()
    server.server.once('connection', () => rawAccepted.resolve())

    let rawClient = net.connect({ port: server.port, host: '127.0.0.1' })
    t.after(() => rawClient.destroy())

    let rawConnected = createDeferred()
    let rawClosed = createDeferred()
    rawClient.once('connect', () => rawConnected.resolve())
    rawClient.once('close', () => rawClosed.resolve())

    await Promise.all([rawConnected.promise, rawAccepted.promise])

    await server.stop()
    await Promise.all([tlsClosed.promise, rawClosed.promise])
  })

  it('waits for active HTTPS requests to finish during graceful stop()', async (t) => {
    let requestStarted = createDeferred()
    let releaseResponse = createDeferred()

    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      tls: tlsOptions,
      async fetch() {
        requestStarted.resolve()
        await releaseResponse.promise
        return new Response('secure-done')
      },
    })
    t.after(() => server.stop(true))

    let agent = new https.Agent({ keepAlive: true, rejectUnauthorized: false })
    t.after(() => agent.destroy())

    let responsePromise = httpsGet(server.url, agent)
    await requestStarted.promise

    let stopped = false
    let stopPromise = server.stop().then(() => {
      stopped = true
    })

    await expectConnectionRefused(server.port)
    assert.equal(stopped, false)

    releaseResponse.resolve()
    let response = await responsePromise
    assert.equal(response.body, 'secure-done')
    await stopPromise
    assert.equal(stopped, true)
  })

  it('force-closes active HTTPS connections when stop(true) is called', async (t) => {
    let requestStarted = createDeferred()
    let neverResolves = new Promise<Response>(() => {})

    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      tls: tlsOptions,
      fetch() {
        requestStarted.resolve()
        return neverResolves
      },
    })
    t.after(() => server.stop(true))

    let reqError = createDeferred()
    let req = https.get(server.url, { rejectUnauthorized: false, agent: false })
    req.on('error', () => reqError.resolve())
    t.after(() => req.destroy())

    await requestStarted.promise

    await Promise.all([server.stop(true), reqError.promise])
    assert.equal(server.pendingRequests, 0)
  })

  it('reads request bodies directly across text, json, arrayBuffer, bytes, blob, and formData', async (t) => {
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        assert.equal(Object.getPrototypeOf(request), Request.prototype)
        let pathname = new URL(request.url).pathname

        if (pathname === '/text') {
          assert.equal(request.bodyUsed, false)
          let text = await request.text()
          assert.equal(request.bodyUsed, true)
          await assert.rejects(request.text(), TypeError)
          return new Response(text)
        }

        if (pathname === '/json') {
          let data = await request.json()
          return Response.json(data)
        }

        if (pathname === '/bytes') {
          let bytes = await request.bytes()
          assert.equal(bytes.constructor, Uint8Array)
          assert.equal(bytes.byteOffset, 0)
          assert.equal(bytes.buffer.byteLength, bytes.byteLength)
          return new Response(bytes)
        }

        if (pathname === '/arrayBuffer') {
          let buffer = await request.arrayBuffer()
          assert.ok(buffer instanceof ArrayBuffer)
          return new Response(new Uint8Array(buffer))
        }

        if (pathname === '/blob') {
          let blob = await request.blob()
          return Response.json({ type: blob.type, text: await blob.text() })
        }

        if (pathname === '/formData') {
          let formData = await request.formData()
          return Response.json({ name: formData.get('name') })
        }

        if (pathname === '/locked') {
          let reader = request.body!.getReader()
          await assert.rejects(request.text(), TypeError)
          await reader.cancel()
          return new Response('locked-ok')
        }

        if (pathname === '/forward') {
          let forwarded = new Request(request, { headers: { 'X-Forwarded': 'yes' } })
          return Response.json({
            header: forwarded.headers.get('X-Forwarded'),
            body: await forwarded.text(),
          })
        }

        return new Response('not found', { status: 404 })
      },
    })
    t.after(() => server.stop(true))

    // UTF-8 BOM stripping in text()
    let bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from('hello-bom')])
    let textRes = await fetch(new URL('/text', server.url), { method: 'POST', body: bomBytes })
    assert.equal(await textRes.text(), 'hello-bom')

    // JSON round-trip
    let jsonRes = await fetch(new URL('/json', server.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hello: 'world', count: 42 }),
    })
    assert.deepEqual(await jsonRes.json(), { hello: 'world', count: 42 })

    // Large (>64 KiB) multi-chunk payload for bytes() and arrayBuffer()
    let largePayload = new Uint8Array(96 * 1024)
    for (let i = 0; i < largePayload.length; i++) largePayload[i] = i & 0xff
    let bytesRes = await fetch(new URL('/bytes', server.url), {
      method: 'POST',
      body: largePayload,
    })
    assert.deepEqual(new Uint8Array(await bytesRes.arrayBuffer()), largePayload)

    let abRes = await fetch(new URL('/arrayBuffer', server.url), {
      method: 'POST',
      body: largePayload,
    })
    assert.deepEqual(new Uint8Array(await abRes.arrayBuffer()), largePayload)

    // Blob MIME type normalization
    let blobRes = await fetch(new URL('/blob', server.url), {
      method: 'POST',
      headers: { 'Content-Type': 'Text/Plain; Charset=UTF-8' },
      body: 'blob-body',
    })
    assert.deepEqual(await blobRes.json(), {
      type: 'text/plain;charset=utf-8',
      text: 'blob-body',
    })

    // FormData via native fallback
    let form = new FormData()
    form.set('name', 'remix')
    let formRes = await fetch(new URL('/formData', server.url), { method: 'POST', body: form })
    assert.deepEqual(await formRes.json(), { name: 'remix' })

    // Locked body stream rejects direct read
    let lockedRes = await fetch(new URL('/locked', server.url), { method: 'POST', body: 'data' })
    assert.equal(await lockedRes.text(), 'locked-ok')

    // Native Request forwarding (`new Request(request, init)`) preserves body
    let forwardRes = await fetch(new URL('/forward', server.url), {
      method: 'POST',
      body: 'forwarded-payload',
    })
    assert.deepEqual(await forwardRes.json(), { header: 'yes', body: 'forwarded-payload' })
  })

  it('reads request bodies after an async boundary and across keep-alive requests', async (t) => {
    let handlerEntered = createDeferred()
    let releaseRead = createDeferred()
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        if (new URL(request.url).pathname === '/delayed') {
          handlerEntered.resolve()
          await releaseRead.promise
        }
        return new Response(await request.text())
      },
    })
    t.after(() => server.stop(true))

    let agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    t.after(() => agent.destroy())

    function postKeepAlive(path: string, payload: string): Promise<string> {
      return new Promise((resolve, reject) => {
        let req = http.request(
          {
            host: '127.0.0.1',
            port: server.port,
            path,
            method: 'POST',
            agent,
            headers: { 'Content-Length': Buffer.byteLength(payload) },
          },
          (res) => {
            let chunks: Buffer[] = []
            res.on('data', (chunk: Buffer) => chunks.push(chunk))
            res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
            res.on('error', reject)
          },
        )
        req.on('error', reject)
        req.end(payload)
      })
    }

    let delayed = postKeepAlive('/delayed', 'buffered-before-read')
    await handlerEntered.promise
    releaseRead.resolve()
    assert.equal(await delayed, 'buffered-before-read')
    assert.equal(
      await postKeepAlive('/immediate', 'second-on-same-socket'),
      'second-on-same-socket',
    )
    assert.equal(await postKeepAlive('/immediate', 'third-on-same-socket'), 'third-on-same-socket')
    assert.equal(server.pendingRequests, 0)
  })

  it('aborts request.signal and rejects direct body reads when the client disconnects mid-body', async (t) => {
    let readingStarted = createDeferred()
    let bodyRejected = createDeferred()
    let signalAborted = false

    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        let pending = request.text()
        readingStarted.resolve()
        try {
          await pending
          return new Response('unexpected')
        } catch (error) {
          signalAborted = request.signal.aborted
          bodyRejected.resolve()
          throw error
        }
      },
    })
    t.after(() => server.stop(true))

    let socket = net.connect({ host: '127.0.0.1', port: server.port })
    t.after(() => socket.destroy())

    let connected = createDeferred()
    socket.once('connect', () => connected.resolve())
    await connected.promise

    socket.write('POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 1000\r\n\r\npartial')
    await readingStarted.promise
    socket.destroy()

    await bodyRejected.promise
    assert.equal(signalAborted, true)
    await server.stop()
    assert.equal(server.pendingRequests, 0)
  })

  it('supports request.clone() before direct reads and marks body disturbed after direct reads', async (t) => {
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        let pathname = new URL(request.url).pathname

        if (pathname === '/clone-before') {
          let cloned = request.clone()
          let [a, b] = await Promise.all([request.text(), cloned.text()])
          return FastResponse.json({ a, b })
        }

        let bodyPromise = request.text()
        let syncBodyUsed = request.bodyUsed
        let text = await bodyPromise

        let cloneThrew = false
        try {
          request.clone()
        } catch (error) {
          cloneThrew = error instanceof TypeError
        }

        let newRequestThrew = false
        try {
          new Request(request)
        } catch (error) {
          newRequestThrew = error instanceof TypeError
        }

        let formDataRejected = false
        try {
          await request.formData()
        } catch (error) {
          formDataRejected = error instanceof TypeError
        }

        return FastResponse.json({
          text,
          syncBodyUsed,
          bodyUsed: request.bodyUsed,
          cloneThrew,
          newRequestThrew,
          formDataRejected,
        })
      },
    })
    t.after(() => server.stop(true))

    let cloneBeforeRes = await fetch(new URL('/clone-before', server.url), {
      method: 'POST',
      body: 'clone-me',
    })
    assert.deepEqual(await cloneBeforeRes.json(), { a: 'clone-me', b: 'clone-me' })

    let afterReadRes = await fetch(new URL('/after-read', server.url), {
      method: 'POST',
      body: 'consumed-once',
    })
    assert.deepEqual(await afterReadRes.json(), {
      text: 'consumed-once',
      syncBodyUsed: true,
      bodyUsed: true,
      cloneThrew: true,
      newRequestThrew: true,
      formDataRejected: true,
    })
  })

  it('routes non-Response handler return values to onError without leaking pendingRequests', async (t) => {
    let onError = t.mock.fn(() => new FastResponse('Invalid response', { status: 500 }))
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      onError,
      fetch() {
        return undefined as unknown as Response
      },
    })
    t.after(() => server.stop(true))

    let res = await fetch(server.url)
    assert.equal(res.status, 500)
    assert.equal(await res.text(), 'Invalid response')
    assert.equal(onError.mock.callCount(), 1)
    assert.equal(server.pendingRequests, 0)
  })

  it('flushes large buffered FastResponse bodies completely during graceful stop()', async (t) => {
    let payload = 'x'.repeat(2 * 1024 * 1024)
    let requestReceived = createDeferred()
    let allowRespond = createDeferred()

    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch() {
        requestReceived.resolve()
        await allowRespond.promise
        return new FastResponse(payload)
      },
    })
    t.after(() => server.stop(true))

    let responsePromise = fetch(server.url)
    await requestReceived.promise

    let stopPromise = server.stop()
    allowRespond.resolve()

    let response = await responsePromise
    assert.equal(response.status, 200)
    assert.equal((await response.text()).length, payload.length)
    await stopPromise
    assert.equal(server.pendingRequests, 0)
  })

  it('resolves empty chunked POST bodies even when async middleware runs before createRequestListener', async (t) => {
    let listener = createRequestListener(async (request) => {
      let text = await request.text()
      return new FastResponse(`len:${text.length}`)
    })
    let server = http.createServer({ IncomingMessage: FastIncomingMessage }, (req, res) => {
      // Wait until the empty chunked body completes before handing off to the fetch listener.
      req.once('end', () => {
        listener(req, res)
      })
      req.resume()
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

    let result = await new Promise<string>((resolve, reject) => {
      let req = http.request(
        {
          host: '127.0.0.1',
          port: address.port,
          method: 'POST',
          path: '/',
          headers: { 'Transfer-Encoding': 'chunked' },
        },
        (res) => {
          let chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
          res.on('error', reject)
        },
      )
      req.on('error', reject)
      req.end()
    })

    assert.equal(result, 'len:0')
  })

  it('rejects FastIncomingMessage direct reads when aborted or error is emitted without destroy', async (t) => {
    let socket1 = new net.Socket()
    t.after(() => socket1.destroy())
    let req1 = new FastIncomingMessage(socket1)
    let res1 = new http.ServerResponse(req1)
    let error1: unknown
    let completed1 = false
    let listener1 = createRequestListener(
      async (request) => {
        let pending = request.text()
        req1.emit('aborted')
        await assert.rejects(pending, { name: 'AbortError' })
        assert.equal(request.signal.aborted, true)
        // Late error after abort must be absorbed without crashing the process.
        assert.doesNotThrow(() => req1.emit('error', new Error('late-after-aborted')))
        completed1 = true
        return new FastResponse('ok')
      },
      {
        onError(error) {
          error1 = error
        },
      },
    )
    req1.method = 'POST'
    req1.url = '/'
    req1.headers = { host: 'localhost', 'content-length': '10' }
    await listener1(req1, res1)
    assert.equal(error1, undefined)
    assert.equal(completed1, true)

    let socket2 = new net.Socket()
    t.after(() => socket2.destroy())
    let req2 = new FastIncomingMessage(socket2)
    let res2 = new http.ServerResponse(req2)
    let boom = new Error('boom')
    let error2: unknown
    let completed2 = false
    let listener2 = createRequestListener(
      async (request) => {
        let pending = request.text()
        req2.emit('error', boom)
        await assert.rejects(pending, (error) => error === boom)
        assert.equal(request.signal.aborted, true)
        assert.equal(request.signal.reason, boom)
        completed2 = true
        return new FastResponse('ok')
      },
      {
        onError(error) {
          error2 = error
        },
      },
    )
    req2.method = 'POST'
    req2.url = '/'
    req2.headers = { host: 'localhost', 'content-length': '10' }
    await listener2(req2, res2)
    assert.equal(error2, undefined)
    assert.equal(completed2, true)
  })

  it('rejects FastIncomingMessage mid-body TCP disconnect with DOMException AbortError', async (t) => {
    let readingStarted = createDeferred()
    let rejectedError: unknown
    let bodyRejected = createDeferred()

    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        let pending = request.text()
        readingStarted.resolve()
        try {
          await pending
          return new FastResponse('unexpected')
        } catch (error) {
          rejectedError = error
          bodyRejected.resolve()
          throw error
        }
      },
    })
    t.after(() => server.stop(true))

    let socket = net.connect({ host: '127.0.0.1', port: server.port })
    t.after(() => socket.destroy())
    await new Promise<void>((resolve) => socket.once('connect', resolve))
    socket.write('POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 1000\r\n\r\npartial')
    await readingStarted.promise
    socket.resetAndDestroy()

    await bodyRejected.promise
    assert.ok(rejectedError instanceof DOMException)
    assert.equal(rejectedError.name, 'AbortError')
  })

  it('preserves keep-alive sockets when req.destroy() runs after direct body consumption', async (t) => {
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        return new FastResponse(`echo:${await request.text()}`)
      },
    })
    t.after(() => server.stop(true))

    server.server.prependListener('request', (req, res) => {
      res.on('finish', () => req.destroy())
    })

    let agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    t.after(() => agent.destroy())

    function post(body: string): Promise<{ text: string; reused: boolean }> {
      return new Promise((resolve, reject) => {
        let req = http.request(
          {
            host: '127.0.0.1',
            port: server.port,
            method: 'POST',
            agent,
            headers: { 'Content-Length': Buffer.byteLength(body) },
          },
          (res) => {
            let chunks: Buffer[] = []
            res.on('data', (chunk: Buffer) => chunks.push(chunk))
            res.on('end', () =>
              resolve({ text: Buffer.concat(chunks).toString('utf8'), reused: req.reusedSocket }),
            )
            res.on('error', reject)
          },
        )
        req.on('error', reject)
        req.end(body)
      })
    }

    let r1 = await post('one')
    let r2 = await post('two')
    assert.equal(r1.text, 'echo:one')
    assert.equal(r2.text, 'echo:two')
    assert.equal(r2.reused, true)
  })

  it('does not truncate large FastResponse during graceful stop() when another request finishes first', async (t) => {
    let payload = Buffer.alloc(4 * 1024 * 1024, 0x61)
    let largeEntered = createDeferred()
    let smallEntered = createDeferred()
    let releaseLarge = createDeferred()
    let releaseSmall = createDeferred()

    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        if (new URL(request.url).pathname === '/large') {
          largeEntered.resolve()
          await releaseLarge.promise
          return new FastResponse(payload, {
            headers: { 'Content-Type': 'application/octet-stream' },
          })
        }
        smallEntered.resolve()
        await releaseSmall.promise
        return new FastResponse('small')
      },
    })
    t.after(() => server.stop(true))

    // Start `/large` on a paused raw socket so the 4 MiB response hits backpressure.
    let largeSocket = net.connect({ host: '127.0.0.1', port: server.port })
    t.after(() => largeSocket.destroy())
    await new Promise<void>((resolve) => largeSocket.once('connect', resolve))
    largeSocket.pause()
    largeSocket.write('GET /large HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n')

    let smallPromise = fetch(new URL('/small', server.url))
    await Promise.all([largeEntered.promise, smallEntered.promise])

    let stopPromise = server.stop()
    releaseLarge.resolve()
    releaseSmall.resolve()

    let smallRes = await smallPromise
    assert.equal(await smallRes.text(), 'small')

    // Now drain `/large` and verify every single byte arrived without premature socket close.
    let received = await new Promise<Buffer>((resolve, reject) => {
      let chunks: Buffer[] = []
      largeSocket.on('data', (chunk) => chunks.push(chunk))
      largeSocket.on('end', () => resolve(Buffer.concat(chunks)))
      largeSocket.on('error', reject)
      largeSocket.resume()
    })
    let bodyStart = received.indexOf('\r\n\r\n') + 4
    assert.equal(received.subarray(bodyStart).byteLength, payload.byteLength)

    await stopPromise
    assert.equal(server.pendingRequests, 0)
  })

  it('rejects invalid JSON with SyntaxError and handles blob() with missing or repeated Content-Type', async (t) => {
    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        let pathname = new URL(request.url).pathname
        if (pathname === '/bad-json') {
          try {
            await request.json()
            return new FastResponse('unexpected')
          } catch (error) {
            return FastResponse.json({ isSyntaxError: error instanceof SyntaxError })
          }
        }
        let blob = await request.blob()
        return FastResponse.json({ type: blob.type, text: await blob.text() })
      },
    })
    t.after(() => server.stop(true))

    let badJsonRes = await fetch(new URL('/bad-json', server.url), {
      method: 'POST',
      body: '{invalid',
    })
    assert.deepEqual(await badJsonRes.json(), { isSyntaxError: true })

    // No Content-Type header
    let rawNoCt = await new Promise<string>((resolve, reject) => {
      let req = http.request(
        {
          host: '127.0.0.1',
          port: server.port,
          path: '/blob',
          method: 'POST',
          headers: { 'Content-Length': 5 },
        },
        (res) => {
          let chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
          res.on('error', reject)
        },
      )
      req.on('error', reject)
      req.end('hello')
    })
    assert.deepEqual(JSON.parse(rawNoCt), { type: '', text: 'hello' })

    // Repeated Content-Type hits MIME cache
    for (let i = 0; i < 2; i++) {
      let blobRes = await fetch(new URL('/blob', server.url), {
        method: 'POST',
        headers: { 'Content-Type': 'text/csv; Charset=UTF-8' },
        body: `row-${i}`,
      })
      assert.deepEqual(await blobRes.json(), { type: 'text/csv;charset=utf-8', text: `row-${i}` })
    }
  })
})

describe('createTestServer()', () => {
  it('serves requests and tears down active and speculative connections on close()', async (t) => {
    let activeStarted = createDeferred()
    let server = await createTestServer((request) => {
      if (new URL(request.url).pathname === '/hang') {
        activeStarted.resolve()
        return new Promise<Response>(() => {})
      }
      return new Response('test-ok')
    })
    t.after(() => server.close())

    assert.match(server.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/)

    let okResponse = await fetch(server.baseUrl)
    assert.equal(await okResponse.text(), 'test-ok')

    let port = Number(new URL(server.baseUrl).port)
    let speculativeSocket = net.connect({ port, host: '127.0.0.1' })
    t.after(() => speculativeSocket.destroy())

    let speculativeConnected = createDeferred()
    let speculativeClosed = createDeferred()
    speculativeSocket.once('connect', () => speculativeConnected.resolve())
    speculativeSocket.once('close', () => speculativeClosed.resolve())
    await speculativeConnected.promise

    let hangError = createDeferred()
    let hangReq = http.get({ host: '127.0.0.1', port, path: '/hang', agent: false })
    hangReq.on('error', () => hangError.resolve())
    t.after(() => hangReq.destroy())
    await activeStarted.promise

    await server.close()
    await Promise.all([speculativeClosed.promise, hangError.promise])
  })
})
