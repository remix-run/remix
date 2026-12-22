const NativeResponse = globalThis.Response

// RFC 9110 reason-phrase characters accepted by WHATWG Fetch `ResponseInit.statusText`.
const validStatusTextRE = /^[\t\x20-\x7e\x80-\xff]*$/
const validRedirectStatuses = new Set([301, 302, 303, 307, 308])

type ResponseBodyInit = ConstructorParameters<typeof Response>[0]
type ResponseHeadersInit = ResponseInit['headers']

export type FastResponseBody =
  | string
  | Uint8Array<ArrayBuffer>
  | Blob
  | ReadableStream<Uint8Array>
  | null

export interface FastResponsePayload {
  status: number
  statusText: string
  body: FastResponseBody
  headers: Headers | undefined
  headersInit: ResponseHeadersInit | undefined
}

export function isPlainHeadersRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !(value instanceof Headers) &&
    typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] !== 'function'
  )
}

export function getFastDefaultContentType(body: FastResponseBody): string | undefined {
  if (typeof body === 'string') return 'text/plain;charset=UTF-8'
  if (body instanceof Blob && body.type !== '') return body.type
  return undefined
}

let readFastResponsePayload: (response: FastResponse) => FastResponsePayload | undefined
let markFastBodyUsed: (response: FastResponse) => void

/**
 * A drop-in `Response` implementation optimized for Node.js fetch servers.
 *
 * Avoids allocating undici's native `Response`, `Headers`, `TextEncoder` buffer, and
 * `ReadableStream` on the hot path when returned to `serve()`, `createRequestListener()`, or
 * `sendResponse()`, while lazily materializing a native `Response` whenever streaming or body
 * inspection methods (`body`, `text()`, `json()`, `clone()`, etc.) are accessed.
 *
 * Inherits from `Response.prototype` so `instanceof Response` is `true` and
 * `new Response(response.body, response)` works without modifying `globalThis.Response`.
 */
export class FastResponse implements Response {
  #status: number
  #statusText: string
  #body: FastResponseBody
  #headers: Headers | undefined
  #headersInit: ResponseHeadersInit | undefined
  #nativeResponse: Response | undefined
  #bodyUsed = false
  #redirectLocation: string | undefined

  /**
   * Creates a new `FastResponse`.
   *
   * @param body The response body
   * @param init Status, status text, and headers for the response
   */
  constructor(body?: ResponseBodyInit | null, init?: ResponseInit) {
    if (init !== undefined && (init === null || typeof init !== 'object')) {
      throw new TypeError(
        "Failed to construct 'Response': The provided value is not of type 'ResponseInit'.",
      )
    }

    let status = init?.status === undefined ? 200 : init.status
    if (!Number.isInteger(status) || status < 200 || status > 599) {
      throw new RangeError(
        `The status provided (${String(status)}) is outside the range [200, 599].`,
      )
    }

    let statusText = init?.statusText === undefined ? '' : String(init.statusText)
    if (statusText.length > 0 && !validStatusTextRE.test(statusText)) {
      throw new TypeError(`Invalid statusText: "${statusText}"`)
    }

    if (body != null && (status === 204 || status === 205 || status === 304)) {
      throw new TypeError('Response with null body status cannot have body')
    }

    this.#status = status
    this.#statusText = statusText

    if (body == null) {
      this.#body = null
    } else if (typeof body === 'string' || body instanceof Blob) {
      this.#body = body
    } else if (body instanceof ReadableStream) {
      if (body.locked) {
        throw new TypeError('Response body object should not be disturbed or locked')
      }
      this.#body = body
    } else if (body instanceof ArrayBuffer) {
      // Copy caller-owned buffers per WHATWG Fetch "extract a body" so later mutations/detaches
      // cannot corrupt the response body.
      this.#body = new Uint8Array(body).slice()
    } else if (ArrayBuffer.isView(body) && !(body.buffer instanceof SharedArrayBuffer)) {
      this.#body = new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice()
    } else {
      // Fallback body types (`FormData`, `URLSearchParams`, SharedArrayBuffer views) always
      // materialize a native `Response`, so construct it eagerly to preserve generated headers
      // (such as multipart boundaries) and `[SameObject]` header identity.
      this.#body = null
      this.#nativeResponse = new NativeResponse(body, {
        status,
        statusText,
        headers: init?.headers,
      })
      this.#headers = this.#nativeResponse.headers
      return
    }

    let initHeaders = init?.headers
    if (initHeaders !== undefined) {
      if (initHeaders === null || typeof initHeaders !== 'object') {
        new Headers(initHeaders as ResponseHeadersInit)
      }
      if (initHeaders instanceof Headers) {
        // Snapshot caller-owned Headers instances so later mutations do not leak into this response.
        let headers = new Headers(initHeaders)
        let defaultContentType = getFastDefaultContentType(this.#body)
        if (defaultContentType !== undefined && !headers.has('Content-Type')) {
          headers.set('Content-Type', defaultContentType)
        }
        this.#headers = headers
      } else if (isPlainHeadersRecord(initHeaders)) {
        // Snapshot caller-owned plain objects so later mutations do not leak into this response.
        this.#headersInit = { ...initHeaders }
      } else {
        // Validate and snapshot iterables (tuple arrays, Maps, generators) eagerly.
        let headers = new Headers(initHeaders)
        let defaultContentType = getFastDefaultContentType(this.#body)
        if (defaultContentType !== undefined && !headers.has('Content-Type')) {
          headers.set('Content-Type', defaultContentType)
        }
        this.#headers = headers
      }
    }
  }

  /**
   * Creates a `FastResponse` with a JSON-serialized body and `Content-Type: application/json`.
   *
   * @param data The JSON-serializable value to include in the response body
   * @param init Optional response status, status text, and headers
   * @returns A `FastResponse` containing the serialized JSON payload
   */
  static json(data: unknown, init?: ResponseInit): FastResponse {
    let body = JSON.stringify(data)
    if (body === undefined) {
      throw new TypeError('The data is not JSON serializable')
    }

    if (init === undefined) {
      return new FastResponse(body, { headers: { 'Content-Type': 'application/json' } })
    }

    let initHeaders = init.headers
    if (initHeaders === undefined) {
      return new FastResponse(body, {
        status: init.status,
        statusText: init.statusText,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    if (isPlainHeadersRecord(initHeaders)) {
      let hasContentType = false
      for (let key in initHeaders) {
        if (Object.hasOwn(initHeaders, key) && key.toLowerCase() === 'content-type') {
          hasContentType = true
          break
        }
      }
      return new FastResponse(body, {
        status: init.status,
        statusText: init.statusText,
        headers: hasContentType
          ? initHeaders
          : { ...initHeaders, 'Content-Type': 'application/json' },
      })
    }

    let merged = new Headers(initHeaders)
    if (!merged.has('Content-Type')) merged.set('Content-Type', 'application/json')
    let response = new FastResponse(body, { status: init.status, statusText: init.statusText })
    response.#headers = merged
    return response
  }

  /**
   * Creates a redirect `FastResponse` pointing to `url`.
   *
   * @param url The redirect target URL
   * @param status The HTTP redirect status code (302)
   * @returns A `FastResponse` with the `Location` header set
   */
  static redirect(url: string | URL, status = 302): FastResponse {
    // Parse URL before validating status per WHATWG Fetch Response.redirect().
    let location = url instanceof URL ? url.href : new URL(url).href
    if (!validRedirectStatuses.has(status)) {
      throw new RangeError(`Invalid redirect status code: ${String(status)}`)
    }
    let response = new FastResponse(null, { status, headers: { Location: location } })
    response.#redirectLocation = location
    return response
  }

  /**
   * Creates a network error `Response`.
   *
   * @returns A native network error `Response`
   */
  static error(): Response {
    return NativeResponse.error()
  }

  get status(): number {
    return this.#nativeResponse !== undefined ? this.#nativeResponse.status : this.#status
  }

  get statusText(): string {
    return this.#nativeResponse !== undefined ? this.#nativeResponse.statusText : this.#statusText
  }

  get ok(): boolean {
    let status = this.status
    return status >= 200 && status < 300
  }

  get headers(): Headers {
    if (this.#headers !== undefined) return this.#headers
    if (this.#nativeResponse !== undefined) return this.#nativeResponse.headers
    if (this.#redirectLocation !== undefined) {
      return this.#materialize().headers
    }
    let headers = new Headers(this.#headersInit)
    let defaultContentType = getFastDefaultContentType(this.#body)
    if (defaultContentType !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', defaultContentType)
    }
    this.#headers = headers
    this.#headersInit = undefined
    return this.#headers
  }

  get type(): Response['type'] {
    return this.#nativeResponse !== undefined ? this.#nativeResponse.type : 'default'
  }

  get url(): string {
    return this.#nativeResponse !== undefined ? this.#nativeResponse.url : ''
  }

  get redirected(): boolean {
    return this.#nativeResponse !== undefined ? this.#nativeResponse.redirected : false
  }

  get body(): ReadableStream<Uint8Array<ArrayBuffer>> | null {
    if (this.#nativeResponse === undefined && this.#body === null) {
      return null
    }
    if (
      this.#bodyUsed &&
      this.#nativeResponse === undefined &&
      this.#body instanceof ReadableStream
    ) {
      return this.#body as ReadableStream<Uint8Array<ArrayBuffer>>
    }
    return this.#materialize().body
  }

  get bodyUsed(): boolean {
    return this.#bodyUsed || (this.#nativeResponse !== undefined && this.#nativeResponse.bodyUsed)
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    if (this.#bodyUsed && this.#nativeResponse === undefined) return rejectBodyUsed()
    return this.#materialize().arrayBuffer()
  }

  blob(): Promise<Blob> {
    if (this.#bodyUsed && this.#nativeResponse === undefined) return rejectBodyUsed()
    return this.#syncNativeHeaders().blob()
  }

  bytes(): Promise<Uint8Array<ArrayBuffer>> {
    if (this.#bodyUsed && this.#nativeResponse === undefined) return rejectBodyUsed()
    return this.#materialize().bytes()
  }

  clone(): Response {
    if (this.#bodyUsed && this.#nativeResponse === undefined) {
      throw new TypeError('Body is unusable: Body has already been read')
    }
    return this.#syncNativeHeaders().clone()
  }

  formData(): Promise<FormData> {
    if (this.#bodyUsed && this.#nativeResponse === undefined) return rejectBodyUsed()
    return this.#syncNativeHeaders().formData()
  }

  json(): Promise<unknown> {
    if (this.#bodyUsed && this.#nativeResponse === undefined) return rejectBodyUsed()
    return this.#materialize().json()
  }

  text(): Promise<string> {
    if (this.#bodyUsed && this.#nativeResponse === undefined) return rejectBodyUsed()
    return this.#materialize().text()
  }

  /**
   * Decodes the response body as UTF-8 without buffering the entire body.
   *
   * @returns A stream of text chunks, or an empty stream for a null body
   */
  textStream(): ReadableStream<string> {
    if (this.bodyUsed) throw new TypeError('Body is unusable: Body has already been read')
    let body = this.body
    if (body === null) {
      return new ReadableStream({
        start(controller) {
          controller.close()
        },
      })
    }
    return body.pipeThrough(new TextDecoderStream())
  }

  #syncNativeHeaders(): Response {
    let native = this.#materialize()
    if (this.#headers !== undefined && this.#headers !== native.headers) {
      for (let key of [...native.headers.keys()]) native.headers.delete(key)
      for (let [key, value] of this.#headers) native.headers.append(key, value)
    }
    return native
  }

  #materialize(): Response {
    if (this.#nativeResponse === undefined) {
      let nativeResponse: Response
      if (this.#redirectLocation !== undefined) {
        nativeResponse = NativeResponse.redirect(this.#redirectLocation, this.#status)
      } else {
        let deletedContentType = this.#headers !== undefined && !this.#headers.has('Content-Type')
        nativeResponse = new NativeResponse(this.#body, {
          status: this.#status,
          statusText: this.#statusText,
          headers: this.#headers ?? this.#headersInit,
        })
        if (deletedContentType) nativeResponse.headers.delete('Content-Type')
      }
      if (this.#headers === undefined) {
        this.#headers = nativeResponse.headers
      }
      this.#nativeResponse = nativeResponse
      this.#body = null
      this.#headersInit = undefined
    }
    return this.#nativeResponse
  }

  static #readPayload(response: FastResponse): FastResponsePayload | undefined {
    if (response.#nativeResponse !== undefined || response.#bodyUsed) {
      return undefined
    }
    return {
      status: response.#status,
      statusText: response.#statusText,
      body: response.#body,
      headers: response.#headers,
      headersInit: response.#headersInit,
    }
  }

  static #markBodyUsed(response: FastResponse): void {
    response.#bodyUsed = true
  }

  static {
    readFastResponsePayload = FastResponse.#readPayload
    markFastBodyUsed = FastResponse.#markBodyUsed
  }
}

Object.setPrototypeOf(FastResponse.prototype, NativeResponse.prototype)
Object.setPrototypeOf(FastResponse, NativeResponse)

function rejectBodyUsed(): Promise<never> {
  return Promise.reject(new TypeError('Body is unusable: Body has already been read'))
}

export function getFastResponsePayload(response: Response): FastResponsePayload | undefined {
  if (response == null || response.constructor === NativeResponse) return undefined
  return response instanceof FastResponse ? readFastResponsePayload(response) : undefined
}

export function markFastResponseBodyUsed(response: Response): void {
  if (response instanceof FastResponse) markFastBodyUsed(response)
}
