import {
  constants,
  createBrotliCompress,
  createDeflate,
  createGzip,
  type BrotliCompress,
  type Gzip,
  type Deflate,
} from 'node:zlib'
import type { BrotliOptions, ZlibOptions } from 'node:zlib'

import { AcceptEncoding } from '@remix-run/headers/accept-encoding'
import { CacheControl } from '@remix-run/headers/cache-control'
import { Vary } from '@remix-run/headers/vary'

/**
 * Encodings supported by {@link compressResponse}.
 */
export type Encoding = 'br' | 'gzip' | 'deflate'
const defaultEncodings: Encoding[] = ['br', 'gzip', 'deflate']

/**
 * Configuration for negotiated response compression in {@link compressResponse}.
 */
export interface CompressResponseOptions {
  /**
   * Minimum size in bytes to compress (only enforced if Content-Length is present).
   * If Content-Length is absent, compression is applied regardless of this threshold.
   *
   * Default: 1024
   */
  threshold?: number

  /**
   * Which encodings the server supports for negotiation in order of preference.
   * Supported encodings: 'br', 'gzip', 'deflate'.
   * Default: ['br', 'gzip', 'deflate']
   */
  encodings?: Encoding[]

  /**
   * node:zlib options for gzip/deflate compression.
   *
   * For HTML and SSE responses (`text/html` and `text/event-stream`),
   * `flush: Z_SYNC_FLUSH` is automatically applied unless you explicitly set a flush value.
   *
   * See: https://nodejs.org/api/zlib.html#class-options
   */
  zlib?: ZlibOptions

  /**
   * node:zlib options for Brotli compression.
   *
   * Quality defaults to 5 rather than Node's 11, which is meant for compressing once ahead of
   * time and can take longer than generating the response. Set `params[BROTLI_PARAM_QUALITY]` to
   * change it.
   *
   * For HTML and SSE responses (`text/html` and `text/event-stream`),
   * `flush: BROTLI_OPERATION_FLUSH` is automatically applied unless you explicitly set a flush
   * value.
   *
   * See: https://nodejs.org/api/zlib.html#class-brotlioptions
   */
  brotli?: BrotliOptions
}

/**
 * Compresses a Response based on the client's Accept-Encoding header.
 *
 * Compression is skipped for:
 * - Requests with no Accept-Encoding header (RFC 7231)
 * - Empty responses
 * - Already compressed responses
 * - Responses with Content-Length below threshold (default: 1024 bytes)
 * - Responses with Cache-Control: no-transform
 * - Responses advertising range support (Accept-Ranges: bytes)
 * - Partial content responses (206 status)
 *
 * Responses eligible for content-coding negotiation include `Accept-Encoding` in
 * the `Vary` header, even when identity is selected or the request does not include
 * `Accept-Encoding`.
 *
 * When compressing, this function:
 * - Sets Content-Encoding header
 * - Removes Content-Length header
 * - Sets Accept-Ranges to 'none'
 * - Converts strong ETags to weak ETags (per RFC 7232)
 *
 * @param response The response to compress
 * @param request The request (needed to check Accept-Encoding header)
 * @param options Optional compression settings
 * @returns A response with the negotiated content coding and cache metadata
 */
export async function compressResponse(
  response: Response,
  request: Request,
  options?: CompressResponseOptions,
): Promise<Response> {
  let compressOptions = options ?? {}
  let supportedEncodings = compressOptions.encodings ?? defaultEncodings
  let threshold = compressOptions.threshold ?? 1024
  let acceptEncodingHeader = request.headers.get('Accept-Encoding')
  let responseHeaders = new Headers(response.headers)

  let contentEncodingHeader = responseHeaders.get('Content-Encoding')
  let contentLengthHeader = responseHeaders.get('Content-Length')
  let contentLength = contentLengthHeader != null ? parseInt(contentLengthHeader, 10) : null
  let acceptRangesHeader = responseHeaders.get('Accept-Ranges')
  let cacheControl = CacheControl.from(responseHeaders.get('Cache-Control'))

  if (
    supportedEncodings.length === 0 ||
    // Empty response
    (request.method !== 'HEAD' && !response.body) ||
    // Already compressed
    contentEncodingHeader != null ||
    // Content-Length below threshold
    (contentLength != null && contentLength < threshold) ||
    // Cache-Control: no-transform
    cacheControl.noTransform ||
    // Response advertising range support
    acceptRangesHeader === 'bytes' ||
    // Partial content responses
    response.status === 206
  ) {
    return response
  }

  addVaryAcceptEncoding(responseHeaders)

  let selectedEncoding = acceptEncodingHeader
    ? negotiateEncoding(AcceptEncoding.from(acceptEncodingHeader), supportedEncodings)
    : 'identity'
  if (selectedEncoding === null) {
    // Client has explicitly rejected all supported encodings, including 'identity'
    return new Response(
      `Only ${[...supportedEncodings, 'identity'].map((encoding) => `'${encoding}'`).join(', ')} encodings are supported`,
      {
        status: 406,
        statusText: 'Not Acceptable',
        headers: { Vary: responseHeaders.get('Vary') ?? 'Accept-Encoding' },
      },
    )
  }

  if (selectedEncoding === 'identity') {
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    })
  }

  // For HEAD requests, set compression headers without actually compressing
  if (request.method === 'HEAD') {
    setCompressionHeaders(responseHeaders, selectedEncoding)

    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    })
  }

  return applyCompression(response, responseHeaders, selectedEncoding, compressOptions)
}

function negotiateEncoding(
  acceptEncoding: AcceptEncoding,
  supportedEncodings: readonly Encoding[],
): Encoding | 'identity' | null {
  if (acceptEncoding.encodings.length === 0) {
    return 'identity'
  }

  let preferred = acceptEncoding.getPreferred(supportedEncodings)

  if (!preferred) {
    // Clients can refuse 'identity' with `identity;q=0` or `*;q=0`, otherwise it is an acceptable
    // fallback.
    return acceptEncoding.accepts('identity') ? 'identity' : null
  }

  return preferred
}

function addVaryAcceptEncoding(headers: Headers): void {
  let vary = Vary.from(headers.get('Vary'))
  vary.add('Accept-Encoding')
  headers.set('Vary', vary.toString())
}

function setCompressionHeaders(headers: Headers, encoding: string): void {
  headers.set('Content-Encoding', encoding)
  headers.set('Accept-Ranges', 'none')
  headers.delete('Content-Length')

  // Convert strong ETags to weak since compressed representation is byte-different
  let etagHeader = headers.get('ETag')
  if (etagHeader && !etagHeader.startsWith('W/')) {
    headers.set('ETag', `W/${etagHeader}`)
  }
}

const zlibFlushOptions = {
  flush: constants.Z_SYNC_FLUSH,
}

const brotliFlushOptions = {
  flush: constants.BROTLI_OPERATION_FLUSH,
}

function applyCompression(
  response: Response,
  responseHeaders: Headers,
  encoding: Encoding,
  options: CompressResponseOptions,
): Response {
  if (!response.body) {
    return response
  }

  let compressor = createCompressor(encoding, createCompressionOptions(response.headers, options))

  setCompressionHeaders(responseHeaders, encoding)

  return new Response(compressStream(response.body, compressor), {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  })
}

export function createCompressionOptions(
  responseHeaders: Headers,
  options: CompressResponseOptions,
): CompressResponseOptions {
  let contentTypeHeader = responseHeaders.get('Content-Type')
  let mediaType = contentTypeHeader?.split(';')[0].trim().toLowerCase()
  let shouldFlush = mediaType === 'text/event-stream' || mediaType === 'text/html'

  return {
    ...options,
    brotli: {
      ...options.brotli,
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 5,
        ...options.brotli?.params,
      },
      ...(shouldFlush && options.brotli?.flush === undefined ? brotliFlushOptions : null),
    },
    zlib: {
      ...options.zlib,
      ...(shouldFlush && options.zlib?.flush === undefined ? zlibFlushOptions : null),
    },
  }
}

/**
 * Compresses a response stream that bridges node:zlib to Web Streams.
 * Reads from the input stream, compresses chunks through the compressor,
 * and returns a new ReadableStream with the compressed data.
 *
 * @param input The input stream to compress
 * @param compressor The zlib compressor instance to use
 * @returns A new ReadableStream with the compressed data
 */
export function compressStream(
  input: ReadableStream<Uint8Array>,
  compressor: Gzip | Deflate | BrotliCompress,
): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let cancelled = false
  let errored = false
  let compressorPaused = false
  let pullWaiter: (() => void) | null = null
  let dataWaiter: (() => void) | null = null
  let writeWaiter: (() => void) | null = null

  function releaseReader(): void {
    if (reader !== null) {
      let current = reader
      reader = null
      current.releaseLock()
    }
  }

  function wakeWaiters(): void {
    if (pullWaiter !== null) {
      let resolve = pullWaiter
      pullWaiter = null
      resolve()
    }
    if (dataWaiter !== null) {
      let resolve = dataWaiter
      dataWaiter = null
      resolve()
    }
    if (writeWaiter !== null) {
      let resolve = writeWaiter
      writeWaiter = null
      resolve()
    }
  }

  function waitForPull(): Promise<void> {
    return new Promise<void>((resolve) => {
      pullWaiter = resolve
    })
  }

  function waitForCompressorData(): Promise<void> {
    return new Promise<void>((resolve) => {
      dataWaiter = resolve
    })
  }

  function writeToCompressor(
    chunk: Uint8Array,
    onAsyncError: (error: Error) => void,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false
      let settle = (error?: Error | null) => {
        if (settled) return
        settled = true
        if (writeWaiter === onUnblock) {
          writeWaiter = null
        }
        if (error) {
          reject(error)
        } else {
          resolve()
        }
      }
      let onUnblock = () => {
        settle()
      }
      writeWaiter = onUnblock

      let buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      let canContinue = compressor.write(buffer, (error) => {
        if (error) {
          if (settled) {
            onAsyncError(error)
          } else {
            settle(error)
          }
        } else {
          settle()
        }
      })

      if (canContinue) {
        settle()
      }
    })
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      reader = input.getReader()

      function fail(error: unknown, destroyCompressor = false): void {
        if (errored) return
        errored = true
        wakeWaiters()
        releaseReader()
        if (destroyCompressor) {
          compressor.destroy(error as Error)
        }
        if (!cancelled) {
          controller.error(error)
        }
      }

      compressor.on('data', (chunk: Buffer) => {
        if (cancelled || errored) return
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
        if (controller.desiredSize != null && controller.desiredSize <= 0) {
          compressorPaused = true
          compressor.pause?.()
        }
        if (dataWaiter !== null) {
          let resolve = dataWaiter
          dataWaiter = null
          resolve()
        }
      })

      compressor.on('end', () => {
        if (dataWaiter !== null) {
          let resolve = dataWaiter
          dataWaiter = null
          resolve()
        }
        if (!cancelled && !errored) {
          controller.close()
        }
      })

      compressor.on('error', (error) => {
        fail(error)
      })

      void (async () => {
        try {
          while (!cancelled && !errored) {
            if (controller.desiredSize != null && controller.desiredSize <= 0) {
              await waitForPull()
              if (cancelled || errored) break
            }

            if (compressor.readableLength > 0) {
              if (compressorPaused) {
                compressorPaused = false
                compressor.resume?.()
              }
              await waitForCompressorData()
              if (cancelled || errored) break
              continue
            }

            let currentReader = reader
            if (currentReader === null) break

            let { done, value } = await currentReader.read()

            if (cancelled || errored) break

            if (done) {
              releaseReader()
              compressor.end()
              break
            }

            if (!value) continue

            await writeToCompressor(value, (error) => {
              fail(error, true)
            })
          }
        } catch (error) {
          fail(error, true)
        }
      })()
    },

    pull() {
      if (cancelled || errored) return
      if (compressorPaused) {
        compressorPaused = false
        compressor.resume?.()
      }
      if (pullWaiter !== null) {
        let resolve = pullWaiter
        pullWaiter = null
        resolve()
      }
    },

    async cancel(reason) {
      cancelled = true
      wakeWaiters()
      // Destroy compressor first to unblock any pending write operations
      compressor.destroy()
      if (reader !== null) {
        let current = reader
        reader = null
        try {
          await current.cancel(reason)
        } finally {
          current.releaseLock()
        }
      }
    },
  })
}

function createCompressor(
  encoding: Encoding,
  options: CompressResponseOptions,
): Gzip | Deflate | BrotliCompress {
  switch (encoding) {
    case 'br':
      return createBrotliCompress(options.brotli)
    case 'gzip':
      return createGzip(options.zlib)
    case 'deflate':
      return createDeflate(options.zlib)
    default:
      throw new Error(`Unsupported encoding: ${encoding}`)
  }
}
