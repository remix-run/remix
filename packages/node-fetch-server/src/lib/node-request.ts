import * as http from 'node:http'

import type { NodeServerRequest, RequestLifecycle } from './request-abort.ts'
import {
  createRequestAbortError,
  isRequestAlreadyAborted,
  markRequestAbortReason,
} from './request-abort.ts'

const NativeRequest = globalThis.Request
const NativeResponse = globalThis.Response
const nativeText = NativeRequest.prototype.text
const nativeJson = NativeRequest.prototype.json
const nativeArrayBuffer = NativeRequest.prototype.arrayBuffer
const nativeBytes = NativeRequest.prototype.bytes
const nativeBlob = NativeRequest.prototype.blob
const nativeClone = NativeRequest.prototype.clone

const kDirectBody = Symbol('directBody')
const kLifecycle = Symbol('lifecycle')
const absorbError = (): void => {}
const zeroHighWaterMark: QueuingStrategy<Uint8Array> = { highWaterMark: 0 }

const DirectBodyMode = {
  Text: 1,
  Json: 2,
  ArrayBuffer: 3,
  Bytes: 4,
  Blob: 5,
} as const

type DirectBodyMode = (typeof DirectBodyMode)[keyof typeof DirectBodyMode]

interface DirectBodyResultMap {
  [DirectBodyMode.Text]: string
  [DirectBodyMode.Json]: unknown
  [DirectBodyMode.ArrayBuffer]: ArrayBuffer
  [DirectBodyMode.Bytes]: Uint8Array<ArrayBuffer>
  [DirectBodyMode.Blob]: Blob
}

// Single-entry memo for `blob()` MIME type extraction (pure function of Content-Type).
let lastBlobContentType: string | undefined
let lastBlobType = ''

function toBufferChunk(
  chunk: unknown,
  req: NodeServerRequest,
  encoding?: BufferEncoding | null,
): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk
  if (chunk instanceof Uint8Array) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  }
  return Buffer.from(chunk as string, encoding ?? req.readableEncoding ?? 'utf8')
}

function decodeUtf8(buf: Buffer | null): string {
  if (buf === null || buf.byteLength === 0) return ''
  // WHATWG Fetch UTF-8 decode strips a leading UTF-8 BOM (U+FEFF).
  if (buf.byteLength >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.toString('utf8', 3)
  }
  return buf.toString('utf8')
}

function copyBytes(first: Buffer | null, chunks: Buffer[] | null): Uint8Array<ArrayBuffer> {
  if (first === null) return new Uint8Array(0)
  if (chunks === null) {
    let size = first.byteLength
    let bytes =
      size >= 65_536
        ? new Uint8Array(Buffer.allocUnsafeSlow(size).buffer, 0, size)
        : new Uint8Array(size)
    bytes.set(first, 0)
    return bytes
  }

  let size = 0
  for (let i = 0; i < chunks.length; i++) {
    size += chunks[i].byteLength
  }
  let bytes =
    size >= 65_536
      ? new Uint8Array(Buffer.allocUnsafeSlow(size).buffer, 0, size)
      : new Uint8Array(size)
  let offset = 0
  for (let i = 0; i < chunks.length; i++) {
    let chunk = chunks[i]
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

function createBlobFromChunks(
  first: Buffer | null,
  chunks: Buffer[] | null,
  contentType: string | null,
): Blob | Promise<Blob> {
  let parts: BlobPart[] =
    chunks !== null
      ? (chunks as unknown as BlobPart[])
      : first !== null
        ? [first as unknown as BlobPart]
        : []
  if (contentType === null) {
    return new Blob(parts)
  }
  if (contentType === lastBlobContentType) {
    return new Blob(parts, { type: lastBlobType })
  }
  return new NativeResponse(null, { headers: { 'Content-Type': contentType } })
    .blob()
    .then(({ type }) => {
      lastBlobContentType = contentType
      lastBlobType = type
      return new Blob(parts, { type })
    })
}

function resolveDirectBody(
  mode: DirectBodyMode,
  first: Buffer | null,
  chunks: Buffer[] | null,
  resolve: (value: unknown) => void,
  reject: (error: unknown) => void,
  getContentType?: () => string | null,
): void {
  try {
    if (mode === DirectBodyMode.Text) {
      let buf = chunks !== null ? Buffer.concat(chunks) : first
      resolve(decodeUtf8(buf))
    } else if (mode === DirectBodyMode.Json) {
      let buf = chunks !== null ? Buffer.concat(chunks) : first
      resolve(JSON.parse(decodeUtf8(buf)))
    } else if (mode === DirectBodyMode.Bytes) {
      resolve(copyBytes(first, chunks))
    } else if (mode === DirectBodyMode.ArrayBuffer) {
      resolve(copyBytes(first, chunks).buffer)
    } else {
      resolve(createBlobFromChunks(first, chunks, getContentType ? getContentType() : null))
    }
  } catch (error) {
    reject(error)
  }
}

interface RequestBodyHandlers {
  onData(chunk: unknown): void
  onEnd(): void
  onAbort(error: unknown): void
}

function listenToRequestBody(req: NodeServerRequest, handlers: RequestBodyHandlers): () => void {
  let ended = false
  let done = false

  function cleanup(keepErrorListener: boolean): void {
    req.removeListener('data', handlers.onData)
    req.removeListener('end', onEnd)
    if (!keepErrorListener) req.removeListener('error', onError)
    req.removeListener('aborted', onAborted)
    req.removeListener('close', onClose)
  }

  function finishAbort(error: unknown, keepErrorListener: boolean): void {
    if (done) return
    done = true
    cleanup(keepErrorListener)
    handlers.onAbort(error)
  }

  function onEnd(): void {
    if (done) return
    ended = true
    done = true
    cleanup(false)
    handlers.onEnd()
  }

  function onError(error: Error): void {
    if (done) return
    markRequestAbortReason(error)
    finishAbort(error, false)
  }

  function onAborted(): void {
    finishAbort(createRequestAbortError(), true)
  }

  function onClose(): void {
    if (!ended) finishAbort(createRequestAbortError(), true)
  }

  // Keep using `on` (not `once`) so late errors after an abort are absorbed instead of crashing.
  req.on('error', onError)
  req.on('data', handlers.onData)
  req.on('end', onEnd)
  req.on('aborted', onAborted)
  req.on('close', onClose)

  if (isRequestAlreadyAborted(req)) {
    finishAbort(createRequestAbortError(), true)
  }

  return () => {
    if (done) return
    done = true
    cleanup(false)
  }
}

interface DirectBodyRead {
  mode: DirectBodyMode
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  lifecycle: RequestLifecycle
  getContentType: (() => string | null) | undefined
  firstChunk: Buffer | null
  chunks: Buffer[] | null
}

// `http.IncomingMessage` subclass that intercepts `llhttp`'s `push()` calls directly for buffered
// body reads (`text()`, `json()`, `arrayBuffer()`, `bytes()`, `blob()`), bypassing
// `stream.Readable` buffering, EventEmitter dispatch, and `nextTick` EOF overhead.
export class FastIncomingMessage extends http.IncomingMessage {
  declare _isFastIncoming: true
  declare _dumped: boolean
  #directBody: DirectBodyRead | null = null

  canReadDirect(): boolean {
    return (
      this.#directBody === null &&
      !this.complete &&
      !this.readableEnded &&
      !this.destroyed &&
      !this.readableDidRead &&
      this.readableLength === 0
    )
  }

  readDirect<mode extends DirectBodyMode>(
    mode: mode,
    lifecycle: RequestLifecycle,
    getContentType?: () => string | null,
  ): Promise<DirectBodyResultMap[mode]> {
    return new Promise<DirectBodyResultMap[mode]>((resolve, reject) => {
      this.#directBody = {
        mode,
        resolve: resolve as (value: unknown) => void,
        reject,
        lifecycle,
        getContentType,
        firstChunk: null,
        chunks: null,
      }
    })
  }

  push(chunk: unknown, encoding?: BufferEncoding): boolean {
    let direct = this.#directBody
    if (direct !== null) {
      return this.#handleDirectPush(direct, chunk, encoding)
    }
    return super.push(chunk, encoding)
  }

  emit(event: string | symbol, ...args: unknown[]): boolean {
    let direct = this.#directBody
    if (direct !== null) {
      if (event === 'aborted') {
        this.#failDirect(direct, null)
      } else if (event === 'error') {
        this.#failDirect(direct, args[0] instanceof Error ? args[0] : null)
        if (this.listenerCount('error') === 0) return false
      }
    }
    return super.emit(event, ...args)
  }

  _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    let direct = this.#directBody
    if (direct !== null) {
      this.#failDirect(direct, error)
    }

    super._destroy(error, callback)
  }

  #handleDirectPush(direct: DirectBodyRead, chunk: unknown, encoding?: BufferEncoding): boolean {
    if (chunk === null) {
      this.#directBody = null
      // Mark dumped so Node's `resOnFinish` skips `read(0)` / `resume()` cleanup.
      this._dumped = true
      resolveDirectBody(
        direct.mode,
        direct.firstChunk,
        direct.chunks,
        direct.resolve,
        direct.reject,
        direct.getContentType,
      )
      return false
    }

    let buf = toBufferChunk(chunk, this, encoding)
    if (direct.firstChunk === null) {
      direct.firstChunk = buf
    } else if (direct.chunks === null) {
      direct.chunks = [direct.firstChunk, buf]
    } else {
      direct.chunks.push(buf)
    }
    return true
  }

  #failDirect(direct: DirectBodyRead, error: Error | null): void {
    this.#directBody = null
    let abortError: unknown
    if (error != null) {
      markRequestAbortReason(error)
      abortError = error
    } else {
      abortError = createRequestAbortError()
    }
    direct.lifecycle.abort(abortError)
    direct.reject(abortError)
  }
}

FastIncomingMessage.prototype._isFastIncoming = true

export function isFastIncomingMessage(req: NodeServerRequest): req is FastIncomingMessage {
  return (req as FastIncomingMessage)._isFastIncoming === true
}

function readIncomingBodyDirect<mode extends DirectBodyMode>(
  req: NodeServerRequest,
  mode: mode,
  lifecycle: RequestLifecycle,
  getContentType?: () => string | null,
): Promise<DirectBodyResultMap[mode]> {
  if (isRequestAlreadyAborted(req)) {
    req.on('error', absorbError)
    let error = lifecycle.aborted ? lifecycle.signal.reason : createRequestAbortError()
    if (!lifecycle.aborted) {
      lifecycle.abort(error)
    }
    return Promise.reject(error)
  }

  if (req.readableEnded) {
    return new Promise<DirectBodyResultMap[mode]>((resolve, reject) => {
      resolveDirectBody(
        mode,
        null,
        null,
        resolve as (value: unknown) => void,
        reject,
        getContentType,
      )
    })
  }

  if (isFastIncomingMessage(req) && req.canReadDirect()) {
    return req.readDirect(mode, lifecycle, getContentType)
  }

  return new Promise<DirectBodyResultMap[mode]>((resolve, reject) => {
    let first: Buffer | null = null
    let chunks: Buffer[] | null = null

    listenToRequestBody(req, {
      onData(chunk) {
        let buf = toBufferChunk(chunk, req)
        if (first === null) {
          first = buf
        } else if (chunks === null) {
          chunks = [first, buf]
        } else {
          chunks.push(buf)
        }
      },
      onEnd() {
        resolveDirectBody(
          mode,
          first,
          chunks,
          resolve as (value: unknown) => void,
          reject,
          getContentType,
        )
      },
      onAbort(error) {
        lifecycle.abort(error)
        reject(error)
      },
    })
  })
}

class RequestBodySource implements UnderlyingDefaultSource<Uint8Array> {
  req: NodeServerRequest
  lifecycle: RequestLifecycle
  stream: ReadableStream<Uint8Array> | undefined
  usedDirectly = false
  #controller: ReadableStreamDefaultController<Uint8Array> | undefined
  #stopListening: (() => void) | undefined
  #listening = false
  #bodyClosed = false

  constructor(req: NodeServerRequest, lifecycle: RequestLifecycle) {
    this.req = req
    this.lifecycle = lifecycle
  }

  get started(): boolean {
    return this.#listening
  }

  markConsumedDirectly(): void {
    this.usedDirectly = true
    if (!this.#bodyClosed) {
      this.#bodyClosed = true
      this.#stopListening?.()
    }
    // Cancel the stream so WHATWG's `[[disturbed]]` flag is set synchronously, making
    // `request.bodyUsed` true and subsequent `clone()`, `new Request(request)`, and `formData()` fail.
    void this.stream?.cancel().catch(absorbError)
  }

  start(controller: ReadableStreamDefaultController<Uint8Array>): void {
    this.#controller = controller

    if (isRequestAlreadyAborted(this.req)) {
      // Keep an error listener attached so late socket errors after an abort are absorbed.
      this.req.on('error', absorbError)
      this.#abort(createRequestAbortError())
    }
  }

  pull(): void {
    if (this.#bodyClosed || this.usedDirectly) return

    if (this.req.readableEnded) {
      this.#close()
      return
    }

    if (!this.#listening) {
      this.#listening = true
      let req = this.req

      this.#stopListening = listenToRequestBody(req, {
        onData: (chunk) => {
          if (this.#controller == null) return
          let buf = toBufferChunk(chunk, req)
          this.#controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength))

          // Apply backpressure: once the stream's queue is full, stop pulling data off the socket
          // until the consumer reads.
          if (this.#controller.desiredSize != null && this.#controller.desiredSize <= 0) {
            req.pause()
          }
        },
        onEnd: () => {
          this.#close()
        },
        onAbort: (error) => {
          this.#abort(error)
        },
      })
    }

    this.req.resume()
  }

  cancel(): void {
    if (this.#bodyClosed) return
    this.#bodyClosed = true
    this.#stopListening?.()
  }

  #close(): void {
    if (this.#bodyClosed) return
    this.#bodyClosed = true
    this.#stopListening?.()
    this.#controller?.close()
  }

  #abort(error: unknown): void {
    if (this.#bodyClosed) return
    this.#bodyClosed = true
    this.#stopListening?.()
    this.lifecycle.abort(error)
    this.#controller?.error(error)
  }
}

type RequestWithLifecycle = Request & {
  [kLifecycle]: RequestLifecycle
}

type RequestWithDirectBody = RequestWithLifecycle & {
  [kDirectBody]: RequestBodySource
}

const lazySignalDescriptor: PropertyDescriptor = {
  configurable: true,
  enumerable: true,
  get(this: RequestWithLifecycle): AbortSignal {
    return this[kLifecycle].signal
  },
}

function attachLazySignal(request: Request, lifecycle: RequestLifecycle): void {
  let target = request as RequestWithLifecycle
  target[kLifecycle] = lifecycle
  target.clone = directClone
  Object.defineProperty(target, 'signal', lazySignalDescriptor)
}

function directClone(this: RequestWithLifecycle): Request {
  let cloned = nativeClone.call(this)
  attachLazySignal(cloned, this[kLifecycle])
  return cloned
}

function runDirectRead<mode extends DirectBodyMode>(
  request: RequestWithDirectBody,
  mode: mode,
  nativeMethod: (this: Request) => Promise<DirectBodyResultMap[mode]>,
): Promise<DirectBodyResultMap[mode]> {
  let source = request[kDirectBody]
  let body = request.body
  if (source.usedDirectly || body?.locked || request.bodyUsed) {
    return Promise.reject(new TypeError('Body is unusable: Body has already been read'))
  }
  if (source.started || body !== source.stream) {
    return nativeMethod.call(request)
  }
  source.markConsumedDirectly()
  return readIncomingBodyDirect(
    source.req,
    mode,
    source.lifecycle,
    mode === DirectBodyMode.Blob ? () => request.headers.get('Content-Type') : undefined,
  )
}

function directText(this: RequestWithDirectBody): Promise<string> {
  return runDirectRead(this, DirectBodyMode.Text, nativeText)
}

function directJson(this: RequestWithDirectBody): Promise<unknown> {
  return runDirectRead(this, DirectBodyMode.Json, nativeJson)
}

function directArrayBuffer(this: RequestWithDirectBody): Promise<ArrayBuffer> {
  return runDirectRead(this, DirectBodyMode.ArrayBuffer, nativeArrayBuffer)
}

function directBytes(this: RequestWithDirectBody): Promise<Uint8Array<ArrayBuffer>> {
  return runDirectRead(this, DirectBodyMode.Bytes, nativeBytes)
}

function directBlob(this: RequestWithDirectBody): Promise<Blob> {
  return runDirectRead(this, DirectBodyMode.Blob, nativeBlob)
}

function hasRequestBody(req: NodeServerRequest, method: string): boolean {
  if (method === 'GET' || method === 'HEAD') return false
  // On HTTP/1.x, a request with no Transfer-Encoding and either no Content-Length or
  // Content-Length: 0 carries no body per RFC 9112.
  if (req.httpVersionMajor === 1 && req.headers['transfer-encoding'] === undefined) {
    let contentLength = req.headers['content-length']
    if (contentLength === undefined || contentLength === '0') {
      return false
    }
  }
  return true
}

export function createNodeRequest(
  url: string,
  method: string,
  headers: Record<string, string>,
  req: NodeServerRequest,
  lifecycle: RequestLifecycle,
): Request {
  let init: RequestInit = {
    method,
    headers,
  }

  let source: RequestBodySource | undefined
  let stream: ReadableStream<Uint8Array> | undefined
  if (hasRequestBody(req, method)) {
    source = new RequestBodySource(req, lifecycle)
    stream = new ReadableStream(source, zeroHighWaterMark)
    init.body = stream

    // init.duplex = 'half' must be set when body is a ReadableStream, and Node follows the spec.
    // However, this property is not defined in the TypeScript types for RequestInit, so we have
    // to cast it here in order to set it without a type error.
    // See https://fetch.spec.whatwg.org/#dom-requestinit-duplex
    ;(init as { duplex: 'half' }).duplex = 'half'
  }

  let request = new NativeRequest(url, init)
  attachLazySignal(request, lifecycle)
  if (source !== undefined && stream !== undefined) {
    // Attach direct body readers onto the native `Request` while preserving
    // `Object.getPrototypeOf(request) === Request.prototype` and full compatibility with
    // `new Request(request, init)` and `fetch(request)`.
    source.stream = stream
    let target = request as RequestWithDirectBody
    target[kDirectBody] = source
    target.text = directText
    target.json = directJson
    target.arrayBuffer = directArrayBuffer
    target.bytes = directBytes
    target.blob = directBlob
  }

  return request
}
