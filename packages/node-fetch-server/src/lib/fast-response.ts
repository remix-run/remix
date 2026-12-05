const NativeResponse = globalThis.Response

export const DEFAULT_TEXT_CONTENT_TYPE = 'text/plain;charset=UTF-8'
export const DEFAULT_JSON_HEADERS: Record<string, string> = { 'Content-Type': 'application/json' }
const DEFAULT_JSON_INIT: ResponseInit = { headers: DEFAULT_JSON_HEADERS }

// RFC 9110 reason-phrase characters accepted by WHATWG Fetch `ResponseInit.statusText`.
const validStatusTextRE = /^[\t\x20-\x7e\x80-\xff]*$/
const validRedirectStatuses = new Set([301, 302, 303, 307, 308])

type ResponseBodyInit = ConstructorParameters<typeof Response>[0]
type ResponseHeadersInit = ResponseInit['headers']

export type FastResponseBody =
  | string
  | ArrayBuffer
  | ArrayBufferView<ArrayBuffer>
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
  if (typeof body === 'string') return DEFAULT_TEXT_CONTENT_TYPE
  if (body instanceof Blob && body.type !== '') return body.type
  return undefined
}

let readFastResponsePayload: (response: FastResponse) => FastResponsePayload | undefined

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
  #fallbackBody: ResponseBodyInit | undefined
  #headers: Headers | undefined
  #headersInit: ResponseHeadersInit | undefined
  #nativeResponse: Response | undefined

  /**
   * Creates a new `FastResponse`.
   *
   * @param body The response body
   * @param init Status, status text, and headers for the response
   */
  constructor(body?: ResponseBodyInit | null, init?: ResponseInit) {
    let status = init?.status === undefined ? 200 : init.status
    if (!Number.isInteger(status) || status < 200 || status > 599) {
      throw new RangeError(`The status provided (${status}) is outside the range [200, 599].`)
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

    if (
      body == null ||
      typeof body === 'string' ||
      body instanceof ArrayBuffer ||
      ArrayBuffer.isView(body) ||
      body instanceof ReadableStream ||
      body instanceof Blob
    ) {
      this.#body = body ?? null
    } else {
      this.#body = null
      this.#fallbackBody = body
    }

    let initHeaders = init?.headers
    if (initHeaders !== undefined) {
      if (initHeaders === null || typeof initHeaders !== 'object') {
        // Delegate invalid header init values to native `Headers` for spec-compliant TypeError.
        new Headers(initHeaders as ResponseHeadersInit)
      }
      if (initHeaders instanceof Headers) {
        // Snapshot caller-owned Headers instances so later mutations do not leak into this response.
        let headers = new Headers(initHeaders)
        if (this.#fallbackBody === undefined) {
          let defaultContentType = getFastDefaultContentType(this.#body)
          if (defaultContentType !== undefined && !headers.has('Content-Type')) {
            headers.set('Content-Type', defaultContentType)
          }
        }
        this.#headers = headers
      } else {
        this.#headersInit = initHeaders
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
      return new FastResponse(body, DEFAULT_JSON_INIT)
    }

    let initHeaders = init.headers
    if (initHeaders === undefined) {
      return new FastResponse(body, {
        status: init.status,
        statusText: init.statusText,
        headers: DEFAULT_JSON_HEADERS,
      })
    }

    if (isPlainHeadersRecord(initHeaders)) {
      let hasContentType = false
      for (let key in initHeaders) {
        if (!Object.hasOwn(initHeaders, key)) continue
        if (
          key === 'content-type' ||
          key === 'Content-Type' ||
          (key.length === 12 && key.toLowerCase() === 'content-type')
        ) {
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
    if (!merged.has('Content-Type')) {
      merged.set('Content-Type', 'application/json')
    }
    let response = new FastResponse(body, {
      status: init.status,
      statusText: init.statusText,
    })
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
    if (!validRedirectStatuses.has(status)) {
      throw new RangeError(`Invalid redirect status code: ${status}`)
    }

    let location = url instanceof URL ? url.href : new URL(url).href
    return new FastResponse(null, {
      status,
      headers: { Location: location },
    })
  }

  /**
   * Creates a network error `Response`.
   *
   * @returns A native network error `Response`
   */
  static error(): Response {
    return NativeResponse.error()
  }

  /**
   * The HTTP status code of the response.
   */
  get status(): number {
    return this.#nativeResponse !== undefined ? this.#nativeResponse.status : this.#status
  }

  /**
   * The HTTP status message corresponding to the status code.
   */
  get statusText(): string {
    return this.#nativeResponse !== undefined ? this.#nativeResponse.statusText : this.#statusText
  }

  /**
   * Whether the response status is in the 200–299 range.
   */
  get ok(): boolean {
    let status = this.status
    return status >= 200 && status < 300
  }

  /**
   * The headers associated with the response.
   */
  get headers(): Headers {
    if (this.#nativeResponse !== undefined) {
      return this.#nativeResponse.headers
    }
    if (this.#fallbackBody !== undefined) {
      return this.#materialize().headers
    }
    if (this.#headers === undefined) {
      let headers = new Headers(this.#headersInit)
      let defaultContentType = getFastDefaultContentType(this.#body)
      if (defaultContentType !== undefined && !headers.has('Content-Type')) {
        headers.set('Content-Type', defaultContentType)
      }
      this.#headers = headers
      this.#headersInit = undefined
    }
    return this.#headers
  }

  /**
   * The response type (`'default'` for constructed responses).
   */
  get type(): Response['type'] {
    return this.#nativeResponse !== undefined ? this.#nativeResponse.type : 'default'
  }

  /**
   * The response URL (`''` for constructed responses).
   */
  get url(): string {
    return this.#nativeResponse !== undefined ? this.#nativeResponse.url : ''
  }

  /**
   * Whether the response is the result of a redirect.
   */
  get redirected(): boolean {
    return this.#nativeResponse !== undefined ? this.#nativeResponse.redirected : false
  }

  /**
   * The response body as a `ReadableStream`, or `null` when bodyless.
   */
  get body(): ReadableStream<Uint8Array<ArrayBuffer>> | null {
    if (
      this.#nativeResponse === undefined &&
      this.#fallbackBody === undefined &&
      this.#body === null
    ) {
      return null
    }
    return this.#materialize().body
  }

  /**
   * Whether the response body has been consumed.
   */
  get bodyUsed(): boolean {
    return this.#nativeResponse !== undefined ? this.#nativeResponse.bodyUsed : false
  }

  /**
   * Reads the response body as an `ArrayBuffer`.
   *
   * @returns A promise resolving to the response body bytes
   */
  arrayBuffer(): Promise<ArrayBuffer> {
    return this.#materialize().arrayBuffer()
  }

  /**
   * Reads the response body as a `Blob`.
   *
   * @returns A promise resolving to a `Blob` containing the response body
   */
  blob(): Promise<Blob> {
    return this.#materialize().blob()
  }

  /**
   * Reads the response body as a `Uint8Array`.
   *
   * @returns A promise resolving to the response body bytes
   */
  bytes(): Promise<Uint8Array<ArrayBuffer>> {
    return this.#materialize().bytes()
  }

  /**
   * Creates a clone of this response.
   *
   * @returns A cloned `Response` instance
   */
  clone(): Response {
    return this.#materialize().clone()
  }

  /**
   * Reads the response body as `FormData`.
   *
   * @returns A promise resolving to the parsed `FormData`
   */
  formData(): Promise<FormData> {
    return this.#materialize().formData()
  }

  /**
   * Reads and parses the response body as JSON.
   *
   * @returns A promise resolving to the parsed JSON value
   */
  json(): Promise<unknown> {
    return this.#materialize().json()
  }

  /**
   * Reads the response body as UTF-8 text.
   *
   * @returns A promise resolving to the decoded text
   */
  text(): Promise<string> {
    return this.#materialize().text()
  }

  #materialize(): Response {
    if (this.#nativeResponse === undefined) {
      let deletedContentType = this.#headers !== undefined && !this.#headers.has('Content-Type')
      let nativeResponse = new NativeResponse(this.#fallbackBody ?? this.#body, {
        status: this.#status,
        statusText: this.#statusText,
        headers: this.#headers ?? this.#headersInit,
      })
      if (deletedContentType) {
        nativeResponse.headers.delete('Content-Type')
      }
      this.#nativeResponse = nativeResponse
      this.#body = null
      this.#fallbackBody = undefined
      this.#headers = undefined
      this.#headersInit = undefined
    }
    return this.#nativeResponse
  }

  static #readPayload(response: FastResponse): FastResponsePayload | undefined {
    if (response.#nativeResponse !== undefined || response.#fallbackBody !== undefined) {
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

  static {
    readFastResponsePayload = FastResponse.#readPayload
  }
}

Object.setPrototypeOf(FastResponse.prototype, NativeResponse.prototype)
Object.setPrototypeOf(FastResponse, NativeResponse)

export function getFastResponsePayload(response: Response): FastResponsePayload | undefined {
  if (response == null || response.constructor === NativeResponse) {
    return undefined
  }
  return response instanceof FastResponse ? readFastResponsePayload(response) : undefined
}
