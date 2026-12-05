const NativeResponse = globalThis.Response

const DEFAULT_TEXT_CONTENT_TYPE = 'text/plain;charset=UTF-8'
const DEFAULT_JSON_HEADERS: Record<string, string> = { 'Content-Type': 'application/json' }
const DEFAULT_TEXT_HEADERS: Record<string, string> = { 'Content-Type': DEFAULT_TEXT_CONTENT_TYPE }

// RFC 9110 reason-phrase characters accepted by WHATWG Fetch `ResponseInit.statusText`.
const validStatusTextRE = /^[\t\x20-\x7e\x80-\xff]*$/

// Fast path for already-normalized http(s) redirect URLs (RFC 3986 allowed chars + `%`).
const validRedirectUrlRE = /^https?:\/\/[!#-;=?-[\]_a-z~A-Z]+$/

const validRedirectStatuses = new Set([301, 302, 303, 307, 308])

/**
 * Well-known symbol identifying a {@link FastResponse} payload for direct Node.js serialization.
 */
export const fastResponseSymbol = Symbol.for('remix.fastResponse')

export type FastResponseBody =
  | string
  | Uint8Array<ArrayBuffer>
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
  headersInit: HeadersInit | undefined
}

function isNullBodyStatus(status: number): boolean {
  return status === 204 || status === 205 || status === 304
}

function isSupportedFastBody(body: BodyInit | null | undefined): body is FastResponseBody {
  return (
    body == null ||
    typeof body === 'string' ||
    body instanceof Uint8Array ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    body instanceof ReadableStream ||
    body instanceof Blob
  )
}

function parseRedirectUrl(url: string | URL): string {
  if (url instanceof URL) return url.href
  if (validRedirectUrlRE.test(url)) return url
  return new URL(url).href
}

function buildHeadersWithDefaultContentType(
  headersInit: HeadersInit | undefined,
  body: FastResponseBody,
): Headers {
  let headers = new Headers(headersInit)
  if (!headers.has('Content-Type')) {
    if (typeof body === 'string') {
      headers.set('Content-Type', DEFAULT_TEXT_CONTENT_TYPE)
    } else if (body instanceof Blob && body.type !== '') {
      headers.set('Content-Type', body.type)
    }
  }
  return headers
}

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
  #body: BodyInit | null | undefined
  #headers: Headers | undefined
  #headersInit: HeadersInit | undefined
  #nativeResponse: Response | undefined
  #isFast: boolean

  /**
   * Creates a new `FastResponse`.
   *
   * @param body The response body
   * @param init Status, status text, and headers for the response
   */
  constructor(body?: BodyInit | null, init?: ResponseInit) {
    let status = init?.status === undefined ? 200 : init.status
    if (!Number.isInteger(status) || status < 200 || status > 599) {
      throw new RangeError(`The status provided (${status}) is outside the range [200, 599].`)
    }

    let statusText = init?.statusText === undefined ? '' : String(init.statusText)
    if (statusText.length > 0 && !validStatusTextRE.test(statusText)) {
      throw new TypeError(`Invalid statusText: "${statusText}"`)
    }

    if (body != null && isNullBodyStatus(status)) {
      throw new TypeError('Response with null body status cannot have body')
    }

    this.#status = status
    this.#statusText = statusText
    this.#body = body ?? null

    let initHeaders = init?.headers
    if (initHeaders instanceof Headers) {
      // Snapshot caller-owned Headers instances so later mutations do not leak into this response.
      this.#headers = new Headers(initHeaders)
    } else {
      this.#headersInit = initHeaders
    }

    this.#isFast = isSupportedFastBody(body)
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

    let initHeaders = init?.headers
    if (initHeaders == null) {
      return new FastResponse(
        body,
        init !== undefined
          ? { status: init.status, statusText: init.statusText, headers: DEFAULT_JSON_HEADERS }
          : { headers: DEFAULT_JSON_HEADERS },
      )
    }

    let headers: HeadersInit
    if (!(initHeaders instanceof Headers) && !Array.isArray(initHeaders)) {
      let hasContentType = false
      for (let key in initHeaders) {
        if (key.length === 12 && key.toLowerCase() === 'content-type') {
          hasContentType = true
          break
        }
      }
      headers = hasContentType
        ? initHeaders
        : { ...initHeaders, 'Content-Type': 'application/json' }
    } else {
      let merged = new Headers(initHeaders)
      if (!merged.has('Content-Type')) {
        merged.set('Content-Type', 'application/json')
      }
      headers = merged
    }

    return new FastResponse(body, {
      status: init?.status,
      statusText: init?.statusText,
      headers,
    })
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

    return new FastResponse(null, {
      status,
      headers: { Location: parseRedirectUrl(url) },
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
    if (!this.#isFast) {
      return this.#materialize().headers
    }
    if (this.#headers === undefined) {
      this.#headers = buildHeadersWithDefaultContentType(
        this.#headersInit,
        this.#body as FastResponseBody,
      )
      this.#headersInit = undefined
    }
    return this.#headers
  }

  /**
   * The response type (`'default'` for constructed responses).
   */
  get type(): ResponseType {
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
    if (this.#nativeResponse === undefined && this.#body === null) {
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

  [fastResponseSymbol](): FastResponsePayload | undefined {
    if (this.#nativeResponse !== undefined || !this.#isFast) {
      return undefined
    }
    return {
      status: this.#status,
      statusText: this.#statusText,
      body: this.#body as FastResponseBody,
      headers: this.#headers,
      headersInit: this.#headersInit,
    }
  }

  #materialize(): Response {
    if (this.#nativeResponse === undefined) {
      this.#nativeResponse = new NativeResponse(this.#body, {
        status: this.#status,
        statusText: this.#statusText,
        headers: this.#headers ?? this.#headersInit,
      })
      this.#body = undefined
      this.#headers = undefined
      this.#headersInit = undefined
    }
    return this.#nativeResponse
  }
}

Object.setPrototypeOf(FastResponse.prototype, NativeResponse.prototype)
Object.setPrototypeOf(FastResponse, NativeResponse)

export function getFastResponsePayload(response: Response): FastResponsePayload | undefined {
  let getPayload = (
    response as unknown as { [fastResponseSymbol]?: () => FastResponsePayload | undefined }
  )[fastResponseSymbol]
  return getPayload !== undefined ? getPayload.call(response) : undefined
}

export { DEFAULT_TEXT_CONTENT_TYPE, DEFAULT_TEXT_HEADERS }
