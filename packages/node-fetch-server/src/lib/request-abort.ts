import type * as http from 'node:http'
import type * as http2 from 'node:http2'

const requestAbortReasons = new WeakSet<object>()

export type NodeServerResponse = http.ServerResponse | http2.Http2ServerResponse
export type NodeServerRequest = http.IncomingMessage | http2.Http2ServerRequest

export class RequestLifecycle {
  #controller = new AbortController()
  #finished = false
  #closed = false
  #observing = false
  #onEnd: ((res: NodeServerResponse) => void) | undefined
  #res: NodeServerResponse | undefined
  responseReader: ReadableStreamDefaultReader<Uint8Array> | undefined

  constructor()
  constructor(onEnd: (res: NodeServerResponse) => void, res: NodeServerResponse)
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

  observeResponse(res: NodeServerResponse): void {
    if (this.#observing) return
    this.#observing = true

    // Abort once we can no longer write a response if we have not yet sent a response
    // (`close` without `finish`).
    res.once('finish', () => {
      this.#finished = true
    })
    res.once('close', () => this.close())
    if (res.destroyed) {
      this.close()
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
    this.#notifyEnd()
  }

  complete(): void {
    this.#finished = true
    this.#notifyEnd()
  }

  #notifyEnd(): void {
    if (this.#onEnd !== undefined && this.#res !== undefined) {
      let onEnd = this.#onEnd
      let res = this.#res
      this.#onEnd = undefined
      this.#res = undefined
      onEnd(res)
    }
  }
}

export function isRequestAlreadyAborted(req: NodeServerRequest): boolean {
  if ((req as http.IncomingMessage).aborted === true) return true
  if (req.readableAborted === true) return true
  return req.destroyed && !((req as http.IncomingMessage).complete === true || req.readableEnded)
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
