import * as assert from '@remix-run/assert'
import { brotliDecompress, constants as zlibConstants, gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { describe, it } from '@remix-run/test'
import { createRouter } from '@remix-run/fetch-router'

import { compression } from './compression.ts'
import type { CompressionOptions } from './compression.ts'

const gunzipAsync = promisify(gunzip)
const brotliDecompressAsync = promisify(brotliDecompress)

async function fetchCompressed(
  handler: () => Response,
  options?: CompressionOptions,
  acceptEncoding = 'gzip',
): Promise<Response> {
  let router = createRouter({ middleware: [compression(options)] })
  router.get('/', handler)
  return router.fetch('https://remix.run/', {
    headers: { 'Accept-Encoding': acceptEncoding },
  })
}

describe('compression()', () => {
  it('compresses compressible content types and skips non-compressible ones', async () => {
    let htmlResponse = await fetchCompressed(
      () => new Response('Hello, World!', { headers: { 'Content-Type': 'text/html' } }),
    )

    assert.equal(htmlResponse.status, 200)
    assert.equal(htmlResponse.headers.get('Content-Encoding'), 'gzip')
    assert.match(htmlResponse.headers.get('Vary') ?? '', /(?:^|,)\s*accept-encoding\s*(?:,|$)/i)

    let decompressed = await gunzipAsync(Buffer.from(await htmlResponse.arrayBuffer()))
    assert.equal(decompressed.toString(), 'Hello, World!')

    let imageResponse = await fetchCompressed(
      () => new Response('fake image data', { headers: { 'Content-Type': 'image/png' } }),
    )

    assert.equal(imageResponse.status, 200)
    assert.equal(imageResponse.headers.get('Content-Encoding'), null)
    assert.equal(imageResponse.headers.get('Vary'), null)
    assert.equal(await imageResponse.text(), 'fake image data')
  })

  it('skips responses with missing or empty Content-Type media type', async () => {
    let filterCalls: string[] = []
    let options: CompressionOptions = {
      filterMediaType(mediaType) {
        filterCalls.push(mediaType)
        return true
      },
    }

    let missingHeaderResponse = await fetchCompressed(() => new Response(null), options)
    assert.equal(missingHeaderResponse.headers.get('Content-Encoding'), null)
    assert.equal(missingHeaderResponse.headers.get('Vary'), null)

    let emptyMediaTypeResponse = await fetchCompressed(
      () => new Response('plain body', { headers: { 'Content-Type': '; charset=utf-8' } }),
      options,
    )
    assert.equal(emptyMediaTypeResponse.headers.get('Content-Encoding'), null)
    assert.equal(emptyMediaTypeResponse.headers.get('Vary'), null)
    assert.equal(await emptyMediaTypeResponse.text(), 'plain body')
    assert.deepEqual(filterCalls, [])
  })

  it('marks identity responses as Accept-Encoding variants for eligible types', async () => {
    let router = createRouter({
      middleware: [compression()],
    })

    router.get(
      '/app.js',
      () =>
        new Response('console.log("Hello, World!")', {
          headers: { 'Content-Type': 'text/javascript' },
        }),
    )

    let identityResponse = await router.fetch('https://remix.run/app.js', {
      headers: { 'Accept-Encoding': 'identity' },
    })

    assert.equal(identityResponse.headers.get('Content-Encoding'), null)
    assert.match(identityResponse.headers.get('Vary') ?? '', /(?:^|,)\s*accept-encoding\s*(?:,|$)/i)
    assert.equal(await identityResponse.text(), 'console.log("Hello, World!")')

    let gzipResponse = await router.fetch('https://remix.run/app.js', {
      headers: { 'Accept-Encoding': 'gzip' },
    })

    assert.equal(gzipResponse.headers.get('Content-Encoding'), 'gzip')
    assert.match(gzipResponse.headers.get('Vary') ?? '', /(?:^|,)\s*accept-encoding\s*(?:,|$)/i)
  })

  it('forwards threshold option to compressResponse', async () => {
    let belowThreshold = await fetchCompressed(
      () =>
        new Response('Small', {
          headers: { 'Content-Type': 'text/plain', 'Content-Length': '5' },
        }),
      { threshold: 10 },
    )

    assert.equal(belowThreshold.headers.get('Content-Encoding'), null)
    assert.equal(belowThreshold.headers.get('Vary'), null)
    assert.equal(await belowThreshold.text(), 'Small')

    let atThreshold = await fetchCompressed(
      () =>
        new Response('0123456789', {
          headers: { 'Content-Type': 'text/plain', 'Content-Length': '10' },
        }),
      { threshold: 10 },
    )

    assert.equal(atThreshold.headers.get('Content-Encoding'), 'gzip')

    let withoutContentLength = await fetchCompressed(
      () =>
        new Response('Small', {
          headers: { 'Content-Type': 'text/plain' },
        }),
      { threshold: 1024 },
    )

    assert.equal(withoutContentLength.headers.get('Content-Encoding'), 'gzip')
  })

  it('passes stripped and trimmed media type to custom filterMediaType', async () => {
    let seenMediaTypes: string[] = []
    let options: CompressionOptions = {
      filterMediaType(mediaType) {
        seenMediaTypes.push(mediaType)
        return mediaType === 'application/json'
      },
    }

    let jsonResponse = await fetchCompressed(
      () =>
        new Response('{"data":"value"}', {
          headers: { 'Content-Type': ' application/json ; charset=utf-8' },
        }),
      options,
    )

    assert.equal(jsonResponse.headers.get('Content-Encoding'), 'gzip')

    let htmlResponse = await fetchCompressed(
      () =>
        new Response('<html>test</html>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
      options,
    )

    assert.equal(htmlResponse.headers.get('Content-Encoding'), null)
    assert.equal(await htmlResponse.text(), '<html>test</html>')
    assert.deepEqual(seenMediaTypes, ['application/json', 'text/html'])
  })

  it('supports static and dynamic encodings options', async () => {
    let staticResponse = await fetchCompressed(
      () => new Response('hello', { headers: { 'Content-Type': 'text/plain' } }),
      { encodings: ['gzip'] },
      'br, gzip',
    )
    assert.equal(staticResponse.headers.get('Content-Encoding'), 'gzip')

    let router = createRouter({
      middleware: [
        compression({
          encodings(response) {
            if (response.headers.has('X-No-Compress')) {
              return []
            }
            return response.headers.get('Content-Type') === 'text/event-stream'
              ? ['gzip', 'deflate']
              : ['br', 'gzip', 'deflate']
          },
        }),
      ],
    })

    router.get(
      '/events',
      () =>
        new Response('event: message\ndata: hello\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        }),
    )
    router.get(
      '/data.json',
      () =>
        new Response('{"data":"value"}', {
          headers: { 'Content-Type': 'application/json' },
        }),
    )
    router.get(
      '/nocompress',
      () =>
        new Response('not compressed', {
          headers: { 'Content-Type': 'text/plain', 'X-No-Compress': 'true' },
        }),
    )

    let sseResponse = await router.fetch('https://remix.run/events', {
      headers: { 'Accept-Encoding': 'br, gzip' },
    })
    assert.equal(sseResponse.headers.get('Content-Encoding'), 'gzip')

    let jsonResponse = await router.fetch('https://remix.run/data.json', {
      headers: { 'Accept-Encoding': 'br, gzip' },
    })
    assert.equal(jsonResponse.headers.get('Content-Encoding'), 'br')

    let noCompressResponse = await router.fetch('https://remix.run/nocompress', {
      headers: { 'Accept-Encoding': 'br, gzip' },
    })
    assert.equal(noCompressResponse.headers.get('Content-Encoding'), null)
    assert.equal(await noCompressResponse.text(), 'not compressed')
  })

  it('forwards static and dynamic zlib and brotli options', async () => {
    let payload = 'Hello, World! '.repeat(200)
    let makeResponse = () =>
      new Response(payload, {
        headers: { 'Content-Type': 'text/plain', 'X-Source': 'test' },
      })

    let zlibSeenHeaders: Array<string | null> = []
    let gzipBest = await fetchCompressed(makeResponse, { zlib: { level: 9 } }, 'gzip')
    let gzipNone = await fetchCompressed(
      makeResponse,
      {
        zlib(response) {
          zlibSeenHeaders.push(response.headers.get('X-Source'))
          return { level: 0 }
        },
      },
      'gzip',
    )

    let gzipBestBuf = Buffer.from(await gzipBest.arrayBuffer())
    let gzipNoneBuf = Buffer.from(await gzipNone.arrayBuffer())
    assert.deepEqual(zlibSeenHeaders, ['test'])
    assert.equal((await gunzipAsync(gzipBestBuf)).toString(), payload)
    assert.equal((await gunzipAsync(gzipNoneBuf)).toString(), payload)
    assert.ok(gzipNoneBuf.byteLength > gzipBestBuf.byteLength)

    let brotliSeenHeaders: Array<string | null> = []
    let brBest = await fetchCompressed(
      makeResponse,
      { brotli: { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } } },
      'br',
    )
    let brFast = await fetchCompressed(
      makeResponse,
      {
        brotli(response) {
          brotliSeenHeaders.push(response.headers.get('X-Source'))
          return { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 0 } }
        },
      },
      'br',
    )

    let brBestBuf = Buffer.from(await brBest.arrayBuffer())
    let brFastBuf = Buffer.from(await brFast.arrayBuffer())
    assert.deepEqual(brotliSeenHeaders, ['test'])
    assert.equal((await brotliDecompressAsync(brBestBuf)).toString(), payload)
    assert.equal((await brotliDecompressAsync(brFastBuf)).toString(), payload)
    assert.ok(brFastBuf.byteLength > brBestBuf.byteLength)
  })
})
