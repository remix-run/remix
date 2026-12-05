import type * as http from 'node:http'
import type * as http2 from 'node:http2'

const requestAbortReasons = new WeakSet<object>()

export type NodeServerResponse = http.ServerResponse | http2.Http2ServerResponse
export type NodeServerRequest = http.IncomingMessage | http2.Http2ServerRequest

export class RequestLifecycle {
  #controller = new AbortController()
  #finished = false
  #closed = false
  #observingClose = false
  #observingFinish = false
  #onEnd: ((res: NodeServerResponse) => void) | undefined
  #res: NodeServerResponse | undefined
  responseReader: ReadableStreamDefaultReader<Uint8Array> | undefined

  constructor(onEnd?: (res: NodeServerResponse) => void, res?: NodeServerResponse) {
    this.#onEnd = onEnd
    this.#res = res
  }

  get signal(): AbortSignal {
    return this.#controller.signal
  }

  get closed(): boolean {
    return this.#closed
  }

  observeResponse(res: NodeServerResponse, observeFinish = false): void {
    if (!this.#observingClose) {
      this.#observingClose = true
      res.on('close', () => this.close())
      if (res.destroyed) {
        this.close()
      }
    }
    if (observeFinish && !this.#observingFinish) {
      this.#observingFinish = true
      res.on('finish', () => this.finish())
    }
  }

  abort(reason?: unknown): void {
    if (!this.#finished) this.#controller.abort(reason)
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    if (!this.#finished) this.#controller.abort()
    if (this.responseReader !== undefined) {
      void this.responseReader.cancel().catch(() => undefined)
    }
    if (this.#onEnd !== undefined) {
      let onEnd = this.#onEnd
      let res = this.#res!
      this.#onEnd = undefined
      this.#res = undefined
      onEnd(res)
    }
  }

  finish(): void {
    this.#finished = true
  }

  complete(): void {
    this.#finished = true
    if (this.#onEnd !== undefined) {
      let onEnd = this.#onEnd
      let res = this.#res!
      this.#onEnd = undefined
      this.#res = undefined
      onEnd(res)
    }
  }
}

export function observeResponseForRequestLifecycle(
  res: NodeServerResponse,
  lifecycle: RequestLifecycle,
): void {
  // Abort once we can no longer write a response if we have
  // not yet sent a response (i.e., `close` without `finish`)
  // `finish` -> done rendering the response
  // `close` -> response can no longer be written to
  lifecycle.observeResponse(res, true)
}

export function isRequestAlreadyAborted(req: NodeServerRequest): boolean {
  if ('aborted' in req && req.aborted === true) return true
  if ('readableAborted' in req && req.readableAborted === true) return true
  return req.destroyed && !isRequestComplete(req)
}

function isRequestComplete(req: NodeServerRequest): boolean {
  if ('complete' in req && req.complete === true) return true
  return req.readableEnded
}

export function createRequestAbortError(): DOMException {
  let error = new DOMException('The request was aborted.', 'AbortError')
  markRequestAbortReason(error)
  return error
}

export function markRequestAbortReason(error: unknown): void {
  if (error != null && (typeof error === 'object' || typeof error === 'function')) {
    requestAbortReasons.add(error)
  }
}

export function isRequestAbortReason(error: unknown): boolean {
  return (
    error != null &&
    (typeof error === 'object' || typeof error === 'function') &&
    requestAbortReasons.has(error)
  )
}
