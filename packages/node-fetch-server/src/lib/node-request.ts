import * as http from 'node:http'

import type { NodeServerRequest, RequestLifecycle } from './request-abort.ts'
import {
  createRequestAbortError,
  isRequestAlreadyAborted,
  markRequestAbortReason,
} from './request-abort.ts'

const NativeRequest = globalThis.Request
const NativeResponse = globalThis.Response
const nativeBodyUsedGetter = Object.getOwnPropertyDescriptor(
  NativeRequest.prototype,
  'bodyUsed',
)!.get!
const nativeText = NativeRequest.prototype.text
const nativeJson = NativeRequest.prototype.json
const nativeArrayBuffer = NativeRequest.prototype.arrayBuffer
const nativeBytes = NativeRequest.prototype.bytes
const nativeBlob = NativeRequest.prototype.blob

const kDirectBody = Symbol('directBody')
const absorbError = (): void => {}

const DirectBodyMode = {
  Inactive: 0,
  Text: 1,
  Json: 2,
  ArrayBuffer: 3,
  Bytes: 4,
  Blob: 5,
} as const

type DirectBodyMode = (typeof DirectBodyMode)[keyof typeof DirectBodyMode]

// Single-entry memo for `blob()` MIME type extraction (pure function of Content-Type).
let lastBlobContentType: string | undefined
let lastBlobType = ''

function toBufferChunk(chunk: Buffer | string, encoding: BufferEncoding | null): Buffer {
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding ?? 'utf8')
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

const incomingMessagePush = http.IncomingMessage.prototype.push
const incomingMessageDestroy = http.IncomingMessage.prototype._destroy

interface DirectBodyRead {
  mode: DirectBodyMode
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  lifecycle: RequestLifecycle
  getContentType: (() => string | null) | undefined
  firstChunk: Buffer | null
  chunks: Buffer[] | null
}

function handleDirectPush(
  req: FastIncomingMessage,
  direct: DirectBodyRead,
  chunk: unknown,
  encoding?: BufferEncoding,
): boolean {
  if (chunk === null) {
    req._directBody = null
    // Mark dumped so Node's `resOnFinish` skips `read(0)` / `resume()` cleanup.
    ;(req as unknown as { _dumped: boolean })._dumped = true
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

  let buf = toBufferChunk(chunk as Buffer | string, encoding ?? req.readableEncoding)
  if (direct.firstChunk === null) {
    direct.firstChunk = buf
  } else if (direct.chunks === null) {
    direct.chunks = [direct.firstChunk, buf]
  } else {
    direct.chunks.push(buf)
  }
  return true
}

/**
 * An `http.IncomingMessage` subclass that intercepts `llhttp`'s `push()` calls directly
 * for buffered body reads (`text()`, `json()`, `arrayBuffer()`, `bytes()`, `blob()`),
 * bypassing `stream.Readable` buffering, EventEmitter dispatch, and `nextTick` EOF overhead.
 */
export class FastIncomingMessage extends http.IncomingMessage {
  declare _isFastIncoming: true
  _directBody: DirectBodyRead | null = null

  canReadDirect(): boolean {
    return (
      this._directBody === null &&
      !this.readableEnded &&
      !this.destroyed &&
      !this.readableDidRead &&
      this.readableLength === 0
    )
  }

  readDirect<result>(
    mode: DirectBodyMode,
    lifecycle: RequestLifecycle,
    getContentType?: () => string | null,
  ): Promise<result> {
    return new Promise<result>((resolve, reject) => {
      this._directBody = {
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
    let direct = this._directBody
    if (direct !== null) {
      return handleDirectPush(this, direct, chunk, encoding)
    }
    return incomingMessagePush.call(this, chunk, encoding)
  }

  _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    let direct = this._directBody
    if (direct !== null) {
      this._directBody = null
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

    incomingMessageDestroy.call(this, error, callback)
  }
}

FastIncomingMessage.prototype._isFastIncoming = true

export function isFastIncomingMessage(req: NodeServerRequest): req is FastIncomingMessage {
  return (req as FastIncomingMessage)._isFastIncoming === true
}

function readIncomingBodyDirect<result>(
  req: NodeServerRequest,
  mode: DirectBodyMode,
  lifecycle: RequestLifecycle,
  getContentType?: () => string | null,
): Promise<result> {
  if (isRequestAlreadyAborted(req)) {
    req.on('error', absorbError)
    let error = lifecycle.signal.aborted ? lifecycle.signal.reason : createRequestAbortError()
    if (!lifecycle.signal.aborted) {
      lifecycle.abort(error)
    }
    return Promise.reject(error)
  }

  if (isFastIncomingMessage(req) && req.canReadDirect()) {
    return req.readDirect<result>(mode, lifecycle, getContentType)
  }

  return new Promise<result>((resolve, reject) => {
    let first: Buffer | null = null
    let chunks: Buffer[] | null = null
    let ended = false
    let settled = false

    function cleanup(keepErrorListener: boolean): void {
      req.removeListener('data', onData)
      req.removeListener('end', onEnd)
      if (!keepErrorListener) req.removeListener('error', onError)
      req.removeListener('aborted', onAborted)
      req.removeListener('close', onClose)
    }

    function abort(error: unknown, keepErrorListener: boolean): void {
      if (settled) return
      settled = true
      cleanup(keepErrorListener)
      lifecycle.abort(error)
      reject(error)
    }

    function onData(chunk: Buffer | string): void {
      let buf = toBufferChunk(chunk, req.readableEncoding)
      if (first === null) {
        first = buf
      } else if (chunks === null) {
        chunks = [first, buf]
      } else {
        chunks.push(buf)
      }
    }

    function onEnd(): void {
      if (settled) return
      ended = true
      settled = true
      cleanup(false)
      resolveDirectBody(
        mode,
        first,
        chunks,
        resolve as (value: unknown) => void,
        reject,
        getContentType,
      )
    }

    function onError(error: Error): void {
      if (settled) return
      markRequestAbortReason(error)
      abort(error, false)
    }

    function onAborted(): void {
      abort(createRequestAbortError(), true)
    }

    function onClose(): void {
      if (!ended) abort(createRequestAbortError(), true)
    }

    // Keep using `on` (not `once`) so late errors after an abort are absorbed instead of crashing.
    req.on('error', onError)

    if (isRequestAlreadyAborted(req)) {
      abort(createRequestAbortError(), true)
      return
    }

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('aborted', onAborted)
    req.on('close', onClose)

    if (isRequestAlreadyAborted(req)) {
      abort(createRequestAbortError(), true)
    }
  })
}

export class RequestBodySource implements UnderlyingDefaultSource<Uint8Array> {
  req: NodeServerRequest
  lifecycle: RequestLifecycle
  stream: ReadableStream<Uint8Array> | undefined
  usedDirectly = false
  #controller: ReadableStreamDefaultController<Uint8Array> | undefined
  #cleanupListeners: ((keepErrorListener: boolean) => void) | undefined
  #listening = false
  #requestEnded = false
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
      this.#cleanupListeners?.(false)
      this.#controller?.close()
    }
  }

  start(controller: ReadableStreamDefaultController<Uint8Array>): void {
    this.#controller = controller

    if (isRequestAlreadyAborted(this.req)) {
      // Keep an error listener attached so late socket errors after an abort are absorbed.
      this.req.on('error', absorbError)
      this.#abort(createRequestAbortError(), true)
    }
  }

  pull(): void {
    if (this.#bodyClosed || this.usedDirectly) return

    if (!this.#listening) {
      this.#listening = true
      let req = this.req

      let onData = (chunk: Buffer): void => {
        if (this.#controller == null) return
        this.#controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))

        // Apply backpressure: once the stream's queue is full, stop pulling data off the socket
        // until the consumer reads (see pull() above).
        if (this.#controller.desiredSize != null && this.#controller.desiredSize <= 0) {
          req.pause()
        }
      }

      let onEnd = (): void => {
        this.#requestEnded = true
        this.#close()
      }

      let onError = (error: Error): void => {
        markRequestAbortReason(error)
        this.#abort(error, false)
      }

      let onAborted = (): void => {
        this.#abort(createRequestAbortError(), true)
      }

      let onClose = (): void => {
        if (!this.#requestEnded) this.#abort(createRequestAbortError(), true)
      }

      this.#cleanupListeners = (keepErrorListener: boolean): void => {
        req.removeListener('data', onData)
        req.removeListener('end', onEnd)
        if (!keepErrorListener) req.removeListener('error', onError)
        req.removeListener('aborted', onAborted)
        req.removeListener('close', onClose)
      }

      // Keep using `on` (not `once`) so late errors after an abort are absorbed by `#bodyClosed`
      // instead of crashing the process as unhandled `'error'` events.
      req.on('error', onError)

      if (isRequestAlreadyAborted(req)) {
        this.#abort(createRequestAbortError(), true)
        return
      }

      req.on('data', onData)
      req.on('end', onEnd)
      req.on('aborted', onAborted)
      req.on('close', onClose)

      if (isRequestAlreadyAborted(req)) {
        this.#abort(createRequestAbortError(), true)
        return
      }
    }

    this.req.resume()
  }

  cancel(): void {
    if (this.#bodyClosed) return
    this.#bodyClosed = true
    this.#cleanupListeners?.(false)
  }

  #close(): void {
    if (this.#bodyClosed) return
    this.#bodyClosed = true
    this.#cleanupListeners?.(false)
    this.#controller?.close()
  }

  #abort(error: unknown, keepErrorListener: boolean): void {
    if (this.#bodyClosed) return
    this.#bodyClosed = true
    this.#cleanupListeners?.(keepErrorListener)
    this.lifecycle.abort(error)
    this.#controller?.error(error)
  }
}

type RequestWithDirectBody = Request & {
  [kDirectBody]: RequestBodySource
}

function createBodyUnusableError(): TypeError {
  return new TypeError('Body is unusable: Body has already been read')
}

function runDirectRead<result>(
  request: RequestWithDirectBody,
  mode: DirectBodyMode,
  nativeMethod: (this: Request) => Promise<result>,
): Promise<result> {
  let source = request[kDirectBody]
  if (source.usedDirectly || source.stream!.locked || nativeBodyUsedGetter.call(request)) {
    return Promise.reject(createBodyUnusableError())
  }
  if (source.started) {
    return nativeMethod.call(request)
  }
  source.markConsumedDirectly()
  return readIncomingBodyDirect<result>(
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

const directBodyUsedDescriptor: PropertyDescriptor = {
  configurable: true,
  enumerable: true,
  get(this: RequestWithDirectBody): boolean {
    return this[kDirectBody].usedDirectly || Boolean(nativeBodyUsedGetter.call(this))
  },
}

// Attaches direct body readers to a native `Request` backed by a lazy `RequestBodySource`,
// preserving `Object.getPrototypeOf(request) === Request.prototype` and full compatibility with
// `new Request(request, init)` and `fetch(request)` without patching any globals.
export function attachDirectBodyReaders(
  request: Request,
  source: RequestBodySource,
  stream: ReadableStream<Uint8Array>,
): void {
  source.stream = stream
  let target = request as RequestWithDirectBody
  target[kDirectBody] = source
  target.text = directText
  target.json = directJson
  target.arrayBuffer = directArrayBuffer
  target.bytes = directBytes
  target.blob = directBlob
  Object.defineProperty(target, 'bodyUsed', directBodyUsedDescriptor)
}

export function hasRequestBody(req: NodeServerRequest, method: string): boolean {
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
