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
function absorbError(): void {}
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

function allocBytes(size: number): Uint8Array<ArrayBuffer> {
  return size >= 65_536
    ? new Uint8Array(Buffer.allocUnsafeSlow(size).buffer, 0, size)
    : new Uint8Array(size)
}

function copyBytes(first: Buffer | null, chunks: Buffer[] | null): Uint8Array<ArrayBuffer> {
  if (first === null) return new Uint8Array(0)
  if (chunks === null) {
    let bytes = allocBytes(first.byteLength)
    bytes.set(first, 0)
    return bytes
  }
  let size = 0
  for (let i = 0; i < chunks.length; i++) size += chunks[i].byteLength
  let bytes = allocBytes(size)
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
  if (contentType === null) return new Blob(parts)
  if (contentType === lastBlobContentType) return new Blob(parts, { type: lastBlobType })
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
      resolve(decodeUtf8(chunks !== null ? Buffer.concat(chunks) : first))
    } else if (mode === DirectBodyMode.Json) {
      resolve(JSON.parse(decodeUtf8(chunks !== null ? Buffer.concat(chunks) : first)))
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

function listenToRequestBody(
  req: NodeServerRequest,
  handlers: {
    onData(chunk: unknown): void
    onEnd(): void
    onAbort(error: unknown): void
  },
): () => void {
  let ended = false
  let done = false

  function cleanup(keepErrorListener: boolean): void {
    req.removeListener('data', handlers.onData)
    req.removeListener('end', onEnd)
    req.removeListener('error', onError)
    if (keepErrorListener) req.on('error', absorbError)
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
    finishAbort(error, true)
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

  if (isRequestAlreadyAborted(req)) finishAbort(createRequestAbortError(), true)

  return () => {
    if (done) return
    done = true
    cleanup(!ended)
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
  #directEnded = false
  #absorbLateErrors = false

  canReadDirect(): boolean {
    return (
      this.#directBody === null &&
      !this.#directEnded &&
      !this._dumped &&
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
    if (direct === null) return super.push(chunk, encoding)

    if (chunk === null) {
      this.#directBody = null
      this.#directEnded = true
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

  emit(event: string | symbol, ...args: unknown[]): boolean {
    let direct = this.#directBody
    if (direct !== null) {
      if (event === 'aborted' || event === 'close') {
        this.#failDirect(direct, null)
      } else if (event === 'error') {
        this.#failDirect(direct, args[0] instanceof Error ? args[0] : null)
        if (this.listenerCount('error') === 0) return false
      }
    } else if (event === 'error' && this.#absorbLateErrors && this.listenerCount('error') === 0) {
      return false
    }
    return super.emit(event, ...args)
  }

  _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    // If the body was already consumed cleanly via the direct path, complete destroy
    // synchronously without letting `IncomingMessage._destroy` treat `!readableEnded` as an abort.
    if (this.#directEnded && error == null && this.complete) {
      callback(null)
      return
    }

    // Call `super._destroy` first so incomplete requests emit `'aborted'` and reject with
    // `DOMException('AbortError')`, matching the `listenToRequestBody` fallback path.
    super._destroy(error, callback)

    let direct = this.#directBody
    if (direct !== null) this.#failDirect(direct, error)
  }

  _dump(): void {
    let direct = this.#directBody
    if (direct !== null) this.#failDirect(direct, null)
    let superDump = (http.IncomingMessage.prototype as { _dump?: () => void })._dump
    if (superDump !== undefined) superDump.call(this)
  }

  #failDirect(direct: DirectBodyRead, error: Error | null): void {
    this.#directBody = null
    this.#absorbLateErrors = true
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
    if (!lifecycle.aborted) lifecycle.abort(error)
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
  #bodyClosed = false

  constructor(req: NodeServerRequest, lifecycle: RequestLifecycle) {
    this.req = req
    this.lifecycle = lifecycle
  }

  get started(): boolean {
    return this.#stopListening !== undefined
  }

  markConsumedDirectly(): void {
    this.usedDirectly = true
    this.cancel()
    // Cancel the stream so WHATWG's `[[disturbed]]` flag is set synchronously, making
    // `request.bodyUsed` true and subsequent `clone()`, `new Request(request)`, and `formData()` fail.
    void this.stream?.cancel().catch(absorbError)
  }

  start(controller: ReadableStreamDefaultController<Uint8Array>): void {
    this.#controller = controller
    if (isRequestAlreadyAborted(this.req)) {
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
    if (this.#stopListening === undefined) {
      let req = this.req
      let pausedDuringSetup = false
      let settingUp = true
      this.#stopListening = listenToRequestBody(req, {
        onData: (chunk) => {
          if (this.#controller == null) return
          let buf = toBufferChunk(chunk, req)
          this.#controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength))
          if (this.#controller.desiredSize != null && this.#controller.desiredSize <= 0) {
            if (settingUp) pausedDuringSetup = true
            req.pause()
          }
        },
        onEnd: () => this.#close(),
        onAbort: (error) => this.#abort(error),
      })
      settingUp = false
      if (!this.#bodyClosed && !pausedDuringSetup) {
        req.resume()
      }
    } else {
      this.req.resume()
    }
  }

  cancel(): void {
    if (this.#bodyClosed) return
    this.#bodyClosed = true
    if (this.#stopListening !== undefined) {
      this.#stopListening()
      this.req.pause()
    }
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
  enumerable: false,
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
  if (source.started || body !== source.stream) return nativeMethod.call(request)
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
  if (
    method === 'GET' ||
    method === 'HEAD' ||
    method.toUpperCase() === 'GET' ||
    method.toUpperCase() === 'HEAD'
  ) {
    return false
  }
  // On HTTP/1.x, a request with no Transfer-Encoding and either no Content-Length or
  // Content-Length: 0 carries no body per RFC 9112.
  if (req.httpVersionMajor === 1 && req.headers['transfer-encoding'] === undefined) {
    let contentLength = req.headers['content-length']
    if (contentLength === undefined || contentLength === '0') return false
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
  let init: RequestInit = { method, headers }
  let source: RequestBodySource | undefined
  let stream: ReadableStream<Uint8Array> | undefined

  if (hasRequestBody(req, method)) {
    source = new RequestBodySource(req, lifecycle)
    stream = new ReadableStream(source, zeroHighWaterMark)
    init.body = stream
    // `duplex: 'half'` is required by Node/Fetch when body is a ReadableStream.
    ;(init as { duplex: 'half' }).duplex = 'half'
  }

  let request = new NativeRequest(url, init)
  attachLazySignal(request, lifecycle)
  if (source !== undefined && stream !== undefined) {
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
