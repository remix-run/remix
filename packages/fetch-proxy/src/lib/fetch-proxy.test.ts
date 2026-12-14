import type { IncomingHttpHeaders } from 'node:http'
import { createServer } from 'node:http'

import * as assert from '@remix-run/assert'
import { createRequestListener } from '@remix-run/node-fetch-server'
import { compressResponse } from '@remix-run/response/compress'
import { describe, it } from '@remix-run/test'
import { fetch as undiciFetch } from 'undici'

import { type FetchProxyOptions, createFetchProxy } from './fetch-proxy.ts'

const isBun = 'Bun' in globalThis

async function testProxy(
  request: Request,
  target: string | URL,
  options?: FetchProxyOptions,
): Promise<{ request: Request; response: Response }> {
  let capturedRequest: Request
  let proxy = createFetchProxy(target, {
    ...options,
    fetch(input, init) {
      capturedRequest = new Request(input, init)
      return options?.fetch?.(input, init) ?? Promise.resolve(new Response())
    },
  })

  let response = await proxy(request)

  assert.ok(capturedRequest!)

  return { request: capturedRequest, response }
}

async function listenOnLoopback(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })

  let address = server.address()
  if (address == null || typeof address === 'string') {
    throw new Error('Expected test server to listen on a TCP port')
  }
  return address.port
}

async function closeServer(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

async function readBodyWithUndici(response: Response): Promise<string> {
  let clientResponse = await readResponseWithUndici(response)
  return clientResponse.body
}

async function readResponseWithUndici(
  response: Response,
  method = 'GET',
): Promise<{ body: string; headers: Headers; status: number }> {
  let body = response.body == null ? undefined : new Uint8Array(await response.arrayBuffer())
  let headers = Object.fromEntries(response.headers)
  let server = createServer((_, serverResponse) => {
    serverResponse.writeHead(response.status, headers)
    serverResponse.end(body)
  })

  let port = await listenOnLoopback(server)

  try {
    let clientResponse = await undiciFetch(`http://127.0.0.1:${port}/`, { method })
    let clientHeaders = new Headers()
    for (let [name, value] of clientResponse.headers) {
      clientHeaders.append(name, value)
    }

    return {
      body: await clientResponse.text(),
      headers: clientHeaders,
      status: clientResponse.status,
    }
  } finally {
    await closeServer(server)
  }
}

describe('fetch proxy', () => {
  it('appends the request URL pathname + search to the target URL', async () => {
    let { request: request1 } = await testProxy(
      new Request('http://shopify.com'),
      'https://remix.run:3000/dest',
    )

    assert.equal(request1.url, 'https://remix.run:3000/dest')

    let { request: request2 } = await testProxy(
      new Request('http://shopify.com/?q=remix'),
      'https://remix.run:3000/dest',
    )

    assert.equal(request2.url, 'https://remix.run:3000/dest?q=remix')

    let { request: request3 } = await testProxy(
      new Request('http://shopify.com/search?q=remix'),
      'https://remix.run:3000/',
    )

    assert.equal(request3.url, 'https://remix.run:3000/search?q=remix')

    let { request: request4 } = await testProxy(
      new Request('http://shopify.com/search?q=remix'),
      'https://remix.run:3000/dest',
    )

    assert.equal(request4.url, 'https://remix.run:3000/dest/search?q=remix')
  })

  it('forwards request method, headers, and body', async () => {
    let { request } = await testProxy(
      new Request('http://shopify.com/search?q=remix', {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain',
        },
        body: 'hello',
      }),
      'https://remix.run:3000/dest',
    )

    assert.equal(request.method, 'POST')
    assert.equal(request.headers.get('Content-Type'), 'text/plain')
    assert.equal(await request.text(), 'hello')
  })

  it('forwards an empty request body', async () => {
    let { request } = await testProxy(
      new Request('http://shopify.com/search?q=remix', {
        method: 'POST',
      }),
      'https://remix.run:3000/dest',
    )

    assert.equal(request.method, 'POST')
    assert.equal(request.headers.get('Content-Type'), null)
    assert.equal(await request.text(), '')
  })

  it('forwards various HTTP methods correctly', async () => {
    let methods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']

    for (let method of methods) {
      let { request } = await testProxy(
        new Request('http://shopify.com/api/resource', {
          method,
        }),
        'https://remix.run:3000/backend',
      )

      assert.equal(request.method, method, `Method ${method} should be forwarded correctly`)
    }
  })

  it('does not append X-Forwarded headers by default', async () => {
    let { request } = await testProxy(
      new Request('http://shopify.com:8080/search?q=remix'),
      'https://remix.run:3000/dest',
    )

    assert.equal(request.headers.get('X-Forwarded-Proto'), null)
    assert.equal(request.headers.get('X-Forwarded-Host'), null)
    assert.equal(request.headers.get('X-Forwarded-Port'), null)
  })

  it('does not forward the incoming Host header', async () => {
    let { request } = await testProxy(
      new Request('http://shopify.com/search?q=remix', {
        headers: {
          Host: 'shopify.com',
        },
      }),
      'https://remix.run:3000/dest',
    )

    assert.equal(request.headers.get('Host'), null)
  })

  it('does not forward the incoming Accept-Encoding header', async () => {
    let { request } = await testProxy(
      new Request('http://shopify.com/search?q=remix', {
        headers: {
          'Accept-Encoding': 'gzip, br',
        },
      }),
      'https://remix.run:3000/dest',
    )

    assert.equal(request.headers.get('Accept-Encoding'), null)
  })

  it('sets X-Forwarded headers when desired', async () => {
    let { request } = await testProxy(
      new Request('http://shopify.com:8080/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        xForwardedHeaders: true,
      },
    )

    assert.equal(request.headers.get('X-Forwarded-Proto'), 'http')
    assert.equal(request.headers.get('X-Forwarded-Host'), 'shopify.com:8080')
    assert.equal(request.headers.get('X-Forwarded-Port'), '8080')
  })

  it('does not forward connection-specific request headers', async () => {
    let { request } = await testProxy(
      new Request('http://shopify.com/', {
        headers: {
          Connection: 'keep-alive',
          'Keep-Alive': 'timeout=5',
          'Proxy-Connection': 'keep-alive',
          'Proxy-Authenticate': 'Basic',
          'Proxy-Authorization': 'Basic example',
          TE: 'trailers',
          Trailer: 'X-Checksum',
          'Transfer-Encoding': 'chunked',
          Upgrade: 'websocket',
          Authorization: 'Bearer example',
          Cookie: 'session=example',
          Accept: 'application/json',
        },
      }),
      'https://remix.run/',
    )

    assert.deepEqual(Object.fromEntries(request.headers), {
      accept: 'application/json',
      authorization: 'Bearer example',
      cookie: 'session=example',
    })
  })

  it('removes nominated request headers case-insensitively and ignores malformed options', async () => {
    let headers = new Headers({
      Connection: 'keep-alive, X-First-Hop, ,',
      'X-First-Hop': 'first',
      'X-Second-Hop': 'second',
      'X-End-To-End': 'preserved',
    })
    headers.append('Connection', 'x-second-hop, invalid name, CONNECTION')
    let originalRequest = new Request('http://shopify.com/', { headers })
    let { request } = await testProxy(originalRequest, 'https://remix.run/')

    assert.deepEqual(Object.fromEntries(request.headers), { 'x-end-to-end': 'preserved' })
    assert.equal(originalRequest.headers.get('X-First-Hop'), 'first')
    assert.equal(originalRequest.headers.get('Connection'), headers.get('Connection'))
  })

  it('leaves streamed request framing to fetch', async () => {
    let { request } = await testProxy(
      new Request('http://shopify.com/', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'Content-Length': '999' },
        body: 'hello',
      }),
      'https://remix.run/',
    )

    assert.equal(request.headers.get('Content-Length'), null)
    assert.equal(request.headers.get('Content-Type'), 'text/plain')
    assert.equal(await request.text(), 'hello')
  })

  it('removes caller-supplied framing headers from bodyless requests', async () => {
    let { request } = await testProxy(
      new Request('http://shopify.com/', {
        headers: { 'Content-Length': '42' },
      }),
      'https://remix.run/',
    )

    assert.equal(request.headers.get('Content-Length'), null)
    assert.equal(request.body, null)
  })

  it('sets forwarding metadata after removing Connection-nominated headers from init', async () => {
    let proxy = createFetchProxy('https://remix.run/', {
      xForwardedHeaders: true,
      async fetch(input, init) {
        let request = new Request(input, init)
        assert.equal(request.headers.get('Connection'), null)
        assert.equal(request.headers.get('X-First-Hop'), null)
        assert.equal(request.headers.get('X-Forwarded-Host'), 'shopify.com:8080')
        assert.equal(request.headers.get('X-Forwarded-Proto'), 'http')
        assert.equal(request.headers.get('X-Forwarded-Port'), '8080')
        return new Response('ok')
      },
    })

    let response = await proxy('http://shopify.com:8080/', {
      headers: {
        Connection: 'X-First-Hop, X-Forwarded-Host, X-Forwarded-Proto, X-Forwarded-Port',
        'X-First-Hop': 'local-only',
        'X-Forwarded-Host': 'example.com',
      },
    })

    assert.equal(await response.text(), 'ok')
  })

  it('forwards a streamed body through default fetch with fresh framing', async (t) => {
    let receivedHeaders: IncomingHttpHeaders | undefined
    let server = createServer(async (request, response) => {
      let body = ''
      for await (let chunk of request) body += chunk
      receivedHeaders = request.headers
      response.end(body)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        // Bun's closeAllConnections() also stops the server, so call close() first.
        server.closeAllConnections()
      })
    })
    let address = server.address()
    assert.ok(address && typeof address !== 'string')

    let proxy = createFetchProxy(`http://127.0.0.1:${address.port}`)
    let response = await proxy('http://shopify.com/', {
      method: 'POST',
      headers: {
        Connection: 'keep-alive, X-First-Hop',
        'X-First-Hop': 'local-only',
        'Proxy-Authorization': 'Basic example',
        'Content-Length': '999',
        'Transfer-Encoding': 'chunked',
        Upgrade: 'websocket',
        'Content-Type': 'text/plain',
        Authorization: 'Bearer example',
      },
      body: 'hello',
    })
    assert.equal(await response.text(), 'hello')
    assert.ok(receivedHeaders)
    assert.equal(receivedHeaders['x-first-hop'], undefined)
    assert.equal(receivedHeaders['proxy-authorization'], undefined)
    assert.equal(receivedHeaders.upgrade, undefined)
    assert.notEqual(receivedHeaders['content-length'], '999')
    assert.equal(receivedHeaders['content-type'], 'text/plain')
    assert.equal(receivedHeaders.authorization, 'Bearer example')
  })

  it('replaces incoming forwarding metadata when X-Forwarded headers are enabled', async () => {
    let { request } = await testProxy(
      new Request('http://shopify.com:8080/search?q=remix', {
        headers: {
          Forwarded: 'for=203.0.113.43; proto=https; host=example.com',
          'X-Forwarded-For': '203.0.113.43',
          'X-Forwarded-Host': 'example.com',
          'X-Forwarded-Port': '443',
          'X-Forwarded-Proto': 'https',
        },
      }),
      'https://remix.run:3000/dest',
      {
        xForwardedHeaders: true,
      },
    )

    assert.equal(request.headers.get('Forwarded'), null)
    assert.equal(request.headers.get('X-Forwarded-For'), null)
    assert.equal(request.headers.get('X-Forwarded-Proto'), 'http')
    assert.equal(request.headers.get('X-Forwarded-Host'), 'shopify.com:8080')
    assert.equal(request.headers.get('X-Forwarded-Port'), '8080')
  })

  it('sets default X-Forwarded-Port values when request URLs omit ports', async () => {
    let { request: httpRequest } = await testProxy(
      new Request('http://shopify.com/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        xForwardedHeaders: true,
      },
    )
    let { request: httpsRequest } = await testProxy(
      new Request('https://shopify.com/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        xForwardedHeaders: true,
      },
    )

    assert.equal(httpRequest.headers.get('X-Forwarded-Port'), '80')
    assert.equal(httpsRequest.headers.get('X-Forwarded-Port'), '443')
  })

  it('preserves forwarding metadata when X-Forwarded headers are disabled', async () => {
    let headers = {
      Forwarded: 'for=203.0.113.43; proto=https; host=example.com',
      'X-Forwarded-For': '203.0.113.43, 198.51.100.7',
      'X-Forwarded-Host': 'example.com',
      'X-Forwarded-Port': '443',
      'X-Forwarded-Proto': 'https',
    }
    let { request } = await testProxy(
      new Request('http://shopify.com:8080/search?q=remix', { headers }),
      'https://remix.run:3000/dest',
    )

    assert.deepEqual(Object.fromEntries(request.headers), Object.fromEntries(new Headers(headers)))
  })

  it('forwards additional request init options', async () => {
    let { request } = await testProxy(
      new Request('http://shopify.com/search?q=remix', {
        method: 'DELETE',
        cache: 'no-cache',
        credentials: 'include',
        redirect: 'manual',
      }),
      'https://remix.run:3000/dest',
    )

    assert.equal(request.method, 'DELETE')
    // Bun uses its own default Request values for several fields instead of preserving these inputs.
    if (!isBun) {
      assert.equal(request.cache, 'no-cache')
    }
    assert.equal(request.credentials, 'include')
    assert.equal(request.redirect, 'manual')
  })

  it('returns redirects to the client by default and follows them when configured', async () => {
    let targetServer = createServer((request, response) => {
      if (request.url === '/login') {
        response.writeHead(303, {
          Location: '/account',
          'Set-Cookie': 'session=abc; Path=/; HttpOnly',
        })
        response.end()
      } else {
        response.end('account page')
      }
    })
    let targetPort = await listenOnLoopback(targetServer)
    let target = `http://127.0.0.1:${targetPort}`

    try {
      let response = await createFetchProxy(target)(new Request('http://shopify.com/login'))

      assert.equal(response.status, 303)
      assert.equal(response.headers.get('Location'), '/account')
      assert.deepEqual(response.headers.getSetCookie(), ['session=abc; HttpOnly; Path=/'])
      await response.text()

      let followedResponse = await createFetchProxy(target, { redirect: 'follow' })(
        new Request('http://shopify.com/login'),
      )

      assert.equal(followedResponse.status, 200)
      assert.equal(await followedResponse.text(), 'account page')
    } finally {
      await closeServer(targetServer)
    }
  })

  it('preserves browser origins and auth redirects through a trusted development proxy', async () => {
    let appServer = createServer(
      createRequestListener(
        (request) => {
          let url = new URL(request.url)
          if (url.pathname === '/account') return new Response('account page')

          let origin = request.headers.get('Origin')
          if (origin == null || url.origin !== origin) {
            return new Response('Forbidden', { status: 403 })
          }

          return new Response(null, {
            status: 303,
            headers: {
              Location: '/account',
              'Set-Cookie': 'session=abc; Path=/; HttpOnly',
            },
          })
        },
        { trustProxy: true },
      ),
    )

    let appPort = await listenOnLoopback(appServer)
    let proxyServer: ReturnType<typeof createServer> | undefined
    try {
      let proxy = createFetchProxy(`http://127.0.0.1:${appPort}`, {
        xForwardedHeaders: true,
      })
      let activeProxyServer = createServer(createRequestListener((request) => proxy(request)))
      proxyServer = activeProxyServer

      let proxyPort = await listenOnLoopback(activeProxyServer)
      let publicOrigin = `http://127.0.0.1:${proxyPort}`
      let response = await fetch(`${publicOrigin}/signup`, {
        method: 'POST',
        headers: { Origin: publicOrigin },
        redirect: 'manual',
      })

      assert.equal(response.status, 303)
      assert.equal(response.headers.get('Location'), '/account')
      assert.deepEqual(response.headers.getSetCookie(), ['session=abc; HttpOnly; Path=/'])
      await response.text()
    } finally {
      if (proxyServer) await closeServer(proxyServer)
      await closeServer(appServer)
    }
  })

  it('strips upstream connection-specific response headers', async () => {
    let { response } = await testProxy(
      new Request('https://proxy.example/'),
      'https://upstream.example',
      {
        async fetch() {
          return new Response(null, {
            headers: [
              ['Connection', 'x-Hop, , invalid name'],
              ['Connection', 'X-Other-Hop'],
              ['Keep-Alive', 'timeout=5'],
              ['Proxy-Connection', 'keep-alive'],
              ['X-Hop', 'a'],
              ['X-Other-Hop', 'b'],
              ['X-End-To-End', 'retained'],
            ],
          })
        },
      },
    )

    assert.deepEqual(Object.fromEntries(response.headers), { 'x-end-to-end': 'retained' })
  })

  it('rewrites cookie domain and path', async () => {
    let { response } = await testProxy(
      new Request('http://shopify.com/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(null, {
            headers: [
              ['Set-Cookie', 'name=value; Domain=remix.run:3000; Path=/dest/search'],
              ['Set-Cookie', 'name2=value2; Domain=remix.run:3000; Path=/dest'],
            ],
          })
        },
      },
    )

    let setCookie = response.headers.getSetCookie()
    assert.ok(setCookie)
    assert.equal(setCookie.length, 2)
    assert.equal(setCookie[0], 'name=value; Domain=shopify.com; Path=/search')
    assert.equal(setCookie[1], 'name2=value2; Domain=shopify.com; Path=/')
  })

  it('strips gzip response headers when fetch returns a decoded body', async () => {
    let decodedBody = 'decoded response body'
    let compressedResponse = await compressResponse(
      new Response(decodedBody),
      new Request('https://remix.run', {
        headers: { 'Accept-Encoding': 'gzip' },
      }),
      { encodings: ['gzip'] },
    )
    let contentEncoding = compressedResponse.headers.get('Content-Encoding')
    let compressedBody = await compressedResponse.arrayBuffer()
    let decodedBodyLength = new TextEncoder().encode(decodedBody).byteLength

    assert.equal(contentEncoding, 'gzip')
    if (contentEncoding == null) {
      throw new Error('Expected compressed response to include Content-Encoding')
    }
    assert.notEqual(compressedBody.byteLength, decodedBodyLength)
    assert.equal(
      await readBodyWithUndici(
        new Response(compressedBody, {
          headers: {
            'Content-Encoding': contentEncoding,
          },
        }),
      ),
      decodedBody,
    )

    let staleEncodedBodyHeaders = {
      'Content-Encoding': contentEncoding,
      'Content-Length': String(compressedBody.byteLength),
      'Content-Type': 'text/plain',
    }
    await assert.rejects(async () => {
      await readBodyWithUndici(
        new Response(decodedBody, {
          headers: staleEncodedBodyHeaders,
        }),
      )
    })

    let { response } = await testProxy(
      new Request('http://shopify.com/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(decodedBody, {
            headers: staleEncodedBodyHeaders,
          })
        },
      },
    )

    assert.equal(response.headers.get('Content-Encoding'), null)
    assert.equal(response.headers.get('Content-Length'), null)
    assert.equal(response.headers.get('Transfer-Encoding'), null)
    assert.equal(response.headers.get('Content-Type'), 'text/plain')
    assert.equal(await readBodyWithUndici(response), decodedBody)
  })

  it('preserves content length for unencoded responses', async () => {
    let body = 'unencoded response body'
    let contentLength = String(new TextEncoder().encode(body).byteLength)
    let { response } = await testProxy(
      new Request('http://shopify.com/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(body, {
            headers: {
              'Content-Length': contentLength,
              'Content-Type': 'text/plain',
            },
          })
        },
      },
    )

    assert.equal(response.headers.get('Content-Encoding'), null)
    assert.equal(response.headers.get('Content-Length'), contentLength)
    assert.equal(response.headers.get('Transfer-Encoding'), null)
    assert.equal(response.headers.get('Content-Type'), 'text/plain')
    assert.equal(await readBodyWithUndici(response), body)
  })

  it('preserves content encoding metadata for HEAD responses', async () => {
    let decodedBody = 'head response body'
    let compressedResponse = await compressResponse(
      new Response(decodedBody),
      new Request('https://remix.run', {
        headers: { 'Accept-Encoding': 'gzip' },
      }),
      { encodings: ['gzip'] },
    )
    let contentEncoding = compressedResponse.headers.get('Content-Encoding')
    let contentLength = String((await compressedResponse.arrayBuffer()).byteLength)

    assert.equal(contentEncoding, 'gzip')
    if (contentEncoding == null) {
      throw new Error('Expected compressed response to include Content-Encoding')
    }

    let { response } = await testProxy(
      new Request('http://shopify.com/search?q=remix', {
        method: 'HEAD',
      }),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(null, {
            headers: {
              'Content-Encoding': contentEncoding,
              'Content-Length': contentLength,
              'Content-Type': 'text/plain',
            },
          })
        },
      },
    )
    let clientResponse = await readResponseWithUndici(response, 'HEAD')

    assert.equal(response.headers.get('Content-Encoding'), contentEncoding)
    assert.equal(response.headers.get('Content-Length'), contentLength)
    assert.equal(response.headers.get('Transfer-Encoding'), null)
    assert.equal(clientResponse.status, 200)
    assert.equal(clientResponse.headers.get('Content-Encoding'), contentEncoding)
    assert.equal(clientResponse.headers.get('Content-Length'), contentLength)
    assert.equal(clientResponse.body, '')
  })

  it('preserves content encoding metadata for 304 responses', async () => {
    let decodedBody = 'not modified response body'
    let compressedResponse = await compressResponse(
      new Response(decodedBody),
      new Request('https://remix.run', {
        headers: { 'Accept-Encoding': 'gzip' },
      }),
      { encodings: ['gzip'] },
    )
    let contentEncoding = compressedResponse.headers.get('Content-Encoding')
    let contentLength = String((await compressedResponse.arrayBuffer()).byteLength)

    assert.equal(contentEncoding, 'gzip')
    if (contentEncoding == null) {
      throw new Error('Expected compressed response to include Content-Encoding')
    }

    let { response } = await testProxy(
      new Request('http://shopify.com/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(null, {
            status: 304,
            headers: {
              'Content-Encoding': contentEncoding,
              'Content-Length': contentLength,
              ETag: '"compressed-response"',
            },
          })
        },
      },
    )
    let clientResponse = await readResponseWithUndici(response)

    assert.equal(response.headers.get('Content-Encoding'), contentEncoding)
    assert.equal(response.headers.get('Content-Length'), contentLength)
    assert.equal(response.headers.get('Transfer-Encoding'), null)
    assert.equal(clientResponse.status, 304)
    assert.equal(clientResponse.headers.get('Content-Encoding'), contentEncoding)
    assert.equal(clientResponse.headers.get('Content-Length'), contentLength)
    assert.equal(clientResponse.body, '')
  })

  it('strips ambiguous content encoding headers for unsupported content encodings', async () => {
    let body = 'unsupported encoded response body'
    let contentLength = String(new TextEncoder().encode(body).byteLength)
    let unsupportedContentEncoding = 'foobar'

    assert.equal(
      await readBodyWithUndici(
        new Response(body, {
          headers: {
            'Content-Encoding': unsupportedContentEncoding,
            'Content-Length': contentLength,
          },
        }),
      ),
      body,
    )

    let { response } = await testProxy(
      new Request('http://shopify.com/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(body, {
            headers: {
              'Content-Encoding': unsupportedContentEncoding,
              'Content-Length': contentLength,
              'Content-Type': 'text/plain',
            },
          })
        },
      },
    )

    assert.equal(response.headers.get('Content-Encoding'), null)
    assert.equal(response.headers.get('Content-Length'), null)
    assert.equal(response.headers.get('Transfer-Encoding'), null)
    assert.equal(response.headers.get('Content-Type'), 'text/plain')
    assert.equal(await readBodyWithUndici(response), body)
  })

  it('strips transfer framing headers from unencoded responses', async () => {
    let body = 'chunked response body'
    let staleTransferHeaders = {
      'Content-Length': '999',
      'Content-Type': 'text/plain',
      'Transfer-Encoding': 'chunked',
    }

    await assert.rejects(async () => {
      await readBodyWithUndici(
        new Response(body, {
          headers: staleTransferHeaders,
        }),
      )
    })

    let { response } = await testProxy(
      new Request('http://shopify.com/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(body, {
            headers: staleTransferHeaders,
          })
        },
      },
    )

    assert.equal(response.headers.get('Content-Encoding'), null)
    assert.equal(response.headers.get('Content-Length'), null)
    assert.equal(response.headers.get('Transfer-Encoding'), null)
    assert.equal(response.headers.get('Content-Type'), 'text/plain')
    assert.equal(await readBodyWithUndici(response), body)
  })

  it('omits cookie domain for localhost requests with a port and rewrites path', async () => {
    let { response } = await testProxy(
      new Request('http://localhost:5173/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(null, {
            headers: [['Set-Cookie', 'name=value; Domain=remix.run; Path=/dest/search']],
          })
        },
      },
    )

    let setCookie = response.headers.getSetCookie()
    assert.ok(setCookie)
    assert.equal(setCookie.length, 1)
    assert.equal(setCookie[0], 'name=value; Path=/search')
  })

  it('rewrites cookie domain to hostname for DNS requests with a port and rewrites path', async () => {
    let { response } = await testProxy(
      new Request('https://preview.example.com:8443/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(null, {
            headers: [['Set-Cookie', 'name=value; Domain=remix.run; Path=/dest/search']],
          })
        },
      },
    )

    let setCookie = response.headers.getSetCookie()
    assert.ok(setCookie)
    assert.equal(setCookie.length, 1)
    assert.equal(setCookie[0], 'name=value; Domain=preview.example.com; Path=/search')
  })

  it('omits cookie domains for IPv4 request hosts with ports', async () => {
    let { response } = await testProxy(
      new Request('http://127.0.0.1:5173/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(null, {
            headers: [
              ['Set-Cookie', 'name=value; Domain=remix.run; Path=/dest/search'],
              ['Set-Cookie', 'name2=value2; Domain=remix.run:3000; Path=/dest'],
            ],
          })
        },
      },
    )

    let setCookie = response.headers.getSetCookie()
    assert.ok(setCookie)
    assert.equal(setCookie.length, 2)
    assert.equal(setCookie[0], 'name=value; Path=/search')
    assert.equal(setCookie[1], 'name2=value2; Path=/')
  })

  it('omits cookie domains for IPv6 request hosts with ports', async () => {
    let { response } = await testProxy(
      new Request('http://[2001:db8::1]:5173/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(null, {
            headers: [['Set-Cookie', 'name=value; Domain=remix.run; Path=/dest/search']],
          })
        },
      },
    )

    let setCookie = response.headers.getSetCookie()
    assert.ok(setCookie)
    assert.equal(setCookie.length, 1)
    assert.equal(setCookie[0], 'name=value; Path=/search')
  })

  it('rewrites cookie domains to punycode hostnames without ports', async () => {
    let { response } = await testProxy(
      new Request('https://xn--mnich-kva.example:8443/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(null, {
            headers: [['Set-Cookie', 'name=value; Domain=remix.run:3000; Path=/dest/search']],
          })
        },
      },
    )

    let setCookie = response.headers.getSetCookie()
    assert.ok(setCookie)
    assert.equal(setCookie.length, 1)
    assert.equal(setCookie[0], 'name=value; Domain=xn--mnich-kva.example; Path=/search')
  })

  it('preserves host-only upstream cookies while rewriting paths', async () => {
    let { response } = await testProxy(
      new Request('https://preview.example.com:8443/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        async fetch() {
          return new Response(null, {
            headers: [['Set-Cookie', 'name=value; Path=/dest/search; HttpOnly']],
          })
        },
      },
    )

    let setCookie = response.headers.getSetCookie()
    assert.ok(setCookie)
    assert.equal(setCookie.length, 1)
    assert.equal(setCookie[0], 'name=value; HttpOnly; Path=/search')
  })

  it('preserves cookie domains when only domain rewriting is disabled', async () => {
    let { response } = await testProxy(
      new Request('https://preview.example.com:8443/search?q=remix'),
      'https://remix.run:3000/dest',
      {
        rewriteCookieDomain: false,
        async fetch() {
          return new Response(null, {
            headers: [['Set-Cookie', 'name=value; Domain=remix.run:3000; Path=/dest/search']],
          })
        },
      },
    )

    let setCookie = response.headers.getSetCookie()
    assert.ok(setCookie)
    assert.equal(setCookie.length, 1)
    assert.equal(setCookie[0], 'name=value; Domain=remix.run:3000; Path=/search')
  })

  it('does not rewrite cookie domain and path when opting-out', async () => {
    let { response } = await testProxy(
      new Request('http://shopify.com/?q=remix'),
      'https://remix.run:3000/dest',
      {
        rewriteCookieDomain: false,
        rewriteCookiePath: false,
        async fetch() {
          return new Response(null, {
            headers: [
              ['Set-Cookie', 'name=value; Domain=remix.run:3000; Path=/dest/search'],
              ['Set-Cookie', 'name2=value2; Domain=remix.run:3000; Path=/dest'],
            ],
          })
        },
      },
    )

    let setCookie = response.headers.getSetCookie()
    assert.ok(setCookie)
    assert.equal(setCookie.length, 2)
    assert.equal(setCookie[0], 'name=value; Domain=remix.run:3000; Path=/dest/search')
    assert.equal(setCookie[1], 'name2=value2; Domain=remix.run:3000; Path=/dest')
  })

  it('preserves all request properties when using proxy(request)', async () => {
    let capturedRequest: Request
    let proxy = createFetchProxy('https://remix.run:3000/dest', {
      fetch(input, init) {
        capturedRequest = new Request(input, init)
        return Promise.resolve(new Response())
      },
    })

    let originalRequest = new Request('http://shopify.com/api/resource', {
      method: 'PUT',
      cache: 'no-store',
      credentials: 'omit',
      integrity: 'sha256-BpfBw7ivV8q2jLiT13fxDYAe2tJllusRSZ273h2nFSE=',
      keepalive: true,
      mode: 'cors',
      redirect: 'error',
      referrer: 'http://example.com',
      referrerPolicy: 'no-referrer',
    })

    await proxy(originalRequest)

    assert.ok(capturedRequest!)
    assert.equal(capturedRequest.method, 'PUT')
    // Bun uses its own default Request values for several fields instead of preserving these inputs.
    if (!isBun) {
      assert.equal(capturedRequest.cache, 'no-store')
      assert.equal(capturedRequest.credentials, 'omit')
      assert.equal(capturedRequest.integrity, 'sha256-BpfBw7ivV8q2jLiT13fxDYAe2tJllusRSZ273h2nFSE=')
      assert.equal(capturedRequest.keepalive, true)
      assert.equal(capturedRequest.mode, 'cors')
    }
    assert.equal(capturedRequest.redirect, 'error')
    // Note: The actual referrer value depends on platform-specific behavior in the Request API.
    // On some platforms, cross-origin referrers may be rejected and fall back to "about:client",
    // so we can't reliably test these values.
    // assert.equal(capturedRequest.referrer, 'http://example.com/')
    // assert.equal(capturedRequest.referrerPolicy, 'no-referrer')
  })

  it('allows init to override request properties', async () => {
    let capturedRequest: Request
    let proxy = createFetchProxy('https://remix.run:3000/dest', {
      redirect: 'error',
      fetch(input, init) {
        capturedRequest = new Request(input, init)
        return Promise.resolve(new Response())
      },
    })

    let originalRequest = new Request('http://shopify.com/api/resource', {
      method: 'PUT',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'manual',
    })

    await proxy(originalRequest, {
      method: 'POST',
      cache: 'default',
      credentials: 'include',
      redirect: 'follow',
    })

    assert.ok(capturedRequest!)
    assert.equal(capturedRequest.method, 'POST')
    assert.equal(capturedRequest.cache, 'default')
    assert.equal(capturedRequest.credentials, 'include')
    assert.equal(capturedRequest.redirect, 'follow')
  })
})

describe('fetch proxy (double-arg style)', () => {
  it('works with proxy(url, init) style', async () => {
    let capturedRequest: Request
    let proxy = createFetchProxy('https://remix.run:3000/dest', {
      fetch(input, init) {
        capturedRequest = new Request(input, init)
        return Promise.resolve(new Response())
      },
    })

    await proxy('http://shopify.com/api/resource', {
      method: 'PATCH',
      cache: 'reload',
      credentials: 'same-origin',
      headers: {
        'X-Custom': 'value',
      },
    })

    assert.ok(capturedRequest!)
    assert.equal(capturedRequest.method, 'PATCH')
    // Bun uses its own default Request values for several fields instead of preserving these inputs.
    if (!isBun) {
      assert.equal(capturedRequest.cache, 'reload')
      assert.equal(capturedRequest.credentials, 'same-origin')
    }
    assert.equal(capturedRequest.headers.get('X-Custom'), 'value')
    assert.equal(capturedRequest.url, 'https://remix.run:3000/dest/api/resource')
  })

  it('keeps X-Forwarded headers when proxy(url, init) provides custom headers', async () => {
    let capturedRequest: Request
    let proxy = createFetchProxy('https://upstream.example/base', {
      xForwardedHeaders: true,
      fetch(input, init) {
        capturedRequest = new Request(input, init)
        return Promise.resolve(new Response())
      },
    })

    await proxy('http://shop.example:8080/orders', {
      method: 'PATCH',
      cache: 'reload',
      credentials: 'same-origin',
      headers: {
        'X-Custom': 'present',
        Forwarded: 'for=198.51.100.7',
        'X-Forwarded-For': '203.0.113.43, 198.51.100.7',
      },
    })

    assert.ok(capturedRequest!)
    assert.equal(capturedRequest.method, 'PATCH')
    // Bun uses its own default Request values for several fields instead of preserving these inputs.
    if (!isBun) {
      assert.equal(capturedRequest.cache, 'reload')
      assert.equal(capturedRequest.credentials, 'same-origin')
    }
    assert.equal(capturedRequest.headers.get('X-Custom'), 'present')
    assert.equal(capturedRequest.headers.get('Forwarded'), null)
    assert.equal(capturedRequest.headers.get('X-Forwarded-For'), null)
    assert.equal(capturedRequest.headers.get('X-Forwarded-Proto'), 'http')
    assert.equal(capturedRequest.headers.get('X-Forwarded-Host'), 'shop.example:8080')
    assert.equal(capturedRequest.headers.get('X-Forwarded-Port'), '8080')
  })

  it('handles proxy(url) with defaults', async () => {
    let capturedRequest: Request
    let proxy = createFetchProxy('https://remix.run:3000/dest', {
      fetch(input, init) {
        capturedRequest = new Request(input, init)
        return Promise.resolve(new Response())
      },
    })

    await proxy('http://shopify.com/api/resource')

    assert.ok(capturedRequest!)
    assert.equal(capturedRequest.method, 'GET')
    assert.equal(capturedRequest.url, 'https://remix.run:3000/dest/api/resource')
  })

  it('forwards headers correctly with proxy(url, init)', async () => {
    let capturedRequest: Request
    let proxy = createFetchProxy('https://remix.run:3000/dest', {
      fetch(input, init) {
        capturedRequest = new Request(input, init)
        return Promise.resolve(new Response())
      },
    })

    await proxy('http://shopify.com/api/resource', {
      headers: {
        Authorization: 'Bearer token123',
        'Content-Type': 'application/json',
      },
    })

    assert.ok(capturedRequest!)
    assert.equal(capturedRequest.headers.get('Authorization'), 'Bearer token123')
    assert.equal(capturedRequest.headers.get('Content-Type'), 'application/json')
  })

  it('handles body with proxy(url, init)', async () => {
    let capturedRequest: Request
    let proxy = createFetchProxy('https://remix.run:3000/dest', {
      fetch(input, init) {
        capturedRequest = new Request(input, init)
        return Promise.resolve(new Response())
      },
    })

    let body = JSON.stringify({ name: 'test', value: 123 })
    await proxy('http://shopify.com/api/resource', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body,
    })

    assert.ok(capturedRequest!)
    assert.equal(capturedRequest.method, 'POST')
    assert.equal(await capturedRequest.text(), body)
  })
})
