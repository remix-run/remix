import { type AcceptInit, Accept } from './accept.ts'
import { type AcceptEncodingInit, AcceptEncoding } from './accept-encoding.ts'
import { type AcceptLanguageInit, AcceptLanguage } from './accept-language.ts'
import { type CacheControlInit, CacheControl } from './cache-control.ts'
import { type ContentDispositionInit, ContentDisposition } from './content-disposition.ts'
import { type ContentRangeInit, ContentRange } from './content-range.ts'
import { type ContentTypeInit, ContentType } from './content-type.ts'
import { type CookieInit, Cookie } from './cookie.ts'
import { type HeaderValue, type OnChange, observeHeaderValue } from './header-value.ts'
import { type IfMatchInit, IfMatch } from './if-match.ts'
import { type IfNoneMatchInit, IfNoneMatch } from './if-none-match.ts'
import { IfRange } from './if-range.ts'
import { type RangeInit, Range } from './range.ts'
import { type SetCookieInit, SetCookie } from './set-cookie.ts'
import { type VaryInit, Vary } from './vary.ts'
import { isIterable, quoteEtag } from './utils.ts'

type DateInit = number | Date
type StringInit = string | readonly string[]
type SetCookieValue = string | SetCookieInit
type SetCookieList = SetCookie[] & {
  fill(value: SetCookieValue, start?: number, end?: number): SetCookieList
  push(...items: SetCookieValue[]): number
  splice(start: number, deleteCount?: number, ...items: SetCookieValue[]): SetCookie[]
  unshift(...items: SetCookieValue[]): number
}

/**
 * Property-based initializer for {@link SuperHeaders}.
 */
export interface SuperHeadersPropertyInit {
  accept?: string | AcceptInit | null
  acceptCharset?: StringInit | null
  acceptEncoding?: string | AcceptEncodingInit | null
  acceptLanguage?: string | AcceptLanguageInit | null
  acceptPatch?: StringInit | null
  acceptPost?: StringInit | null
  acceptRanges?: StringInit | null
  accessControlAllowCredentials?: string | null
  accessControlAllowHeaders?: StringInit | null
  accessControlAllowMethods?: StringInit | null
  accessControlAllowOrigin?: string | null
  accessControlExposeHeaders?: StringInit | null
  accessControlMaxAge?: string | number | null
  accessControlRequestHeaders?: StringInit | null
  accessControlRequestMethod?: string | null
  age?: string | number | null
  allow?: StringInit | null
  authorization?: string | null
  cacheControl?: string | CacheControlInit | null
  connection?: StringInit | null
  contentDisposition?: string | ContentDispositionInit | null
  contentEncoding?: StringInit | null
  contentLanguage?: StringInit | null
  contentLength?: string | number | null
  contentLocation?: string | null
  contentRange?: string | ContentRangeInit | null
  contentSecurityPolicy?: string | null
  contentSecurityPolicyReportOnly?: string | null
  contentType?: string | ContentTypeInit | null
  cookie?: string | CookieInit | null
  crossOriginEmbedderPolicy?: string | null
  crossOriginEmbedderPolicyReportOnly?: string | null
  crossOriginOpenerPolicy?: string | null
  crossOriginOpenerPolicyReportOnly?: string | null
  crossOriginResourcePolicy?: string | null
  date?: string | DateInit | null
  etag?: string | null
  expect?: string | null
  expires?: string | DateInit | null
  forwarded?: string | null
  from?: string | null
  host?: string | null
  idempotencyKey?: string | null
  ifMatch?: string | string[] | IfMatchInit | null
  ifModifiedSince?: string | DateInit | null
  ifNoneMatch?: string | string[] | IfNoneMatchInit | null
  ifRange?: string | Date | null
  ifUnmodifiedSince?: string | DateInit | null
  keepAlive?: string | null
  lastModified?: string | DateInit | null
  link?: StringInit | null
  location?: string | null
  maxForwards?: string | number | null
  origin?: string | null
  permissionsPolicy?: StringInit | null
  pragma?: StringInit | null
  prefer?: StringInit | null
  preferenceApplied?: StringInit | null
  range?: string | RangeInit | null
  referer?: string | null
  referrerPolicy?: string | null
  refresh?: string | null
  retryAfter?: string | null
  secFetchDest?: string | null
  secFetchMode?: string | null
  secFetchSite?: string | null
  secFetchUser?: string | null
  server?: string | null
  setCookie?: SetCookieValue | readonly SetCookieValue[] | null
  strictTransportSecurity?: string | null
  traceparent?: string | null
  tracestate?: StringInit | null
  upgradeInsecureRequests?: string | number | null
  userAgent?: string | null
  vary?: string | string[] | VaryInit | null
  via?: StringInit | null
  wwwAuthenticate?: StringInit | null
  xContentTypeOptions?: string | null
  xForwardedFor?: StringInit | null
  xForwardedHost?: string | null
  xForwardedProto?: string | null
  xFrameOptions?: string | null
  xPoweredBy?: string | null
  xRobotsTag?: StringInit | null
}

/**
 * Initializer for {@link SuperHeaders}.
 */
export type SuperHeadersInit =
  | Headers
  | Iterable<[string, string]>
  | (SuperHeadersPropertyInit & Record<string, unknown>)

interface ObjectHeaderDescriptor {
  kind: 'object'
  property: string
  name: string
  key: string
  from(value: unknown): HeaderValue
  observe(value: HeaderValue, onChange: OnChange): HeaderValue
}

interface StringHeaderDescriptor {
  kind: 'string'
  property: string
  name: string
  key: string
  list: boolean
  transform?(value: string): string
}

interface NumberHeaderDescriptor {
  kind: 'number'
  property: string
  name: string
  key: string
}

interface DateHeaderDescriptor {
  kind: 'date'
  property: string
  name: string
  key: string
}

interface SetCookieHeaderDescriptor {
  kind: 'set-cookie'
  property: 'setCookie'
  name: 'Set-Cookie'
  key: 'set-cookie'
}

type HeaderDescriptor =
  | ObjectHeaderDescriptor
  | StringHeaderDescriptor
  | NumberHeaderDescriptor
  | DateHeaderDescriptor
  | SetCookieHeaderDescriptor

interface CachedHeaderValue {
  raw: string | null
  value: HeaderValue
  detach(): void
}

interface CachedSetCookieValue {
  raw: readonly string[]
  value: SetCookieList
  detach(): void
}

const SetCookieKey = 'set-cookie'

const ObjectHeaderDescriptors: readonly ObjectHeaderDescriptor[] = [
  objectHeader<AcceptInit, Accept>(
    'accept',
    'Accept',
    (value) => Accept.from(value),
    observeHeaderValue,
  ),
  objectHeader<AcceptEncodingInit, AcceptEncoding>(
    'acceptEncoding',
    'Accept-Encoding',
    (value) => AcceptEncoding.from(value),
    observeHeaderValue,
  ),
  objectHeader<AcceptLanguageInit, AcceptLanguage>(
    'acceptLanguage',
    'Accept-Language',
    (value) => AcceptLanguage.from(value),
    observeHeaderValue,
  ),
  objectHeader<CacheControlInit, CacheControl>(
    'cacheControl',
    'Cache-Control',
    (value) => CacheControl.from(value),
    (value, onChange) => new ObservedCacheControl(value, onChange),
  ),
  objectHeader<ContentDispositionInit, ContentDisposition>(
    'contentDisposition',
    'Content-Disposition',
    (value) => ContentDisposition.from(value),
    (value, onChange) => new ObservedContentDisposition(value, onChange),
  ),
  objectHeader<ContentRangeInit, ContentRange>(
    'contentRange',
    'Content-Range',
    (value) => ContentRange.from(value),
    (value, onChange) => new ObservedContentRange(value, onChange),
  ),
  objectHeader<ContentTypeInit, ContentType>(
    'contentType',
    'Content-Type',
    (value) => ContentType.from(value),
    (value, onChange) => new ObservedContentType(value, onChange),
  ),
  objectHeader<CookieInit, Cookie>(
    'cookie',
    'Cookie',
    (value) => Cookie.from(value),
    observeHeaderValue,
  ),
  objectHeader<string[] | IfMatchInit, IfMatch>(
    'ifMatch',
    'If-Match',
    (value) => IfMatch.from(value),
    (value, onChange) => new ObservedIfMatch(value, onChange),
  ),
  objectHeader<string[] | IfNoneMatchInit, IfNoneMatch>(
    'ifNoneMatch',
    'If-None-Match',
    (value) => IfNoneMatch.from(value),
    (value, onChange) => new ObservedIfNoneMatch(value, onChange),
  ),
  objectHeader<Date, IfRange>(
    'ifRange',
    'If-Range',
    (value) => IfRange.from(value),
    (value, onChange) => new ObservedIfRange(value, onChange),
  ),
  objectHeader<RangeInit, Range>(
    'range',
    'Range',
    (value) => Range.from(value),
    (value, onChange) => new ObservedRange(value, onChange),
  ),
  objectHeader<string[] | VaryInit, Vary>(
    'vary',
    'Vary',
    (value) => Vary.from(value),
    observeHeaderValue,
  ),
]

const StringHeaderDescriptors: readonly StringHeaderDescriptor[] = [
  stringHeader('acceptCharset', 'Accept-Charset', true),
  stringHeader('acceptPatch', 'Accept-Patch', true),
  stringHeader('acceptPost', 'Accept-Post', true),
  stringHeader('acceptRanges', 'Accept-Ranges', true),
  stringHeader('accessControlAllowCredentials', 'Access-Control-Allow-Credentials'),
  stringHeader('accessControlAllowHeaders', 'Access-Control-Allow-Headers', true),
  stringHeader('accessControlAllowMethods', 'Access-Control-Allow-Methods', true),
  stringHeader('accessControlAllowOrigin', 'Access-Control-Allow-Origin'),
  stringHeader('accessControlExposeHeaders', 'Access-Control-Expose-Headers', true),
  stringHeader('accessControlRequestHeaders', 'Access-Control-Request-Headers', true),
  stringHeader('accessControlRequestMethod', 'Access-Control-Request-Method'),
  stringHeader('allow', 'Allow', true),
  stringHeader('authorization', 'Authorization'),
  stringHeader('connection', 'Connection', true),
  stringHeader('contentEncoding', 'Content-Encoding', true),
  stringHeader('contentLanguage', 'Content-Language', true),
  stringHeader('contentLocation', 'Content-Location'),
  stringHeader('contentSecurityPolicy', 'Content-Security-Policy'),
  stringHeader('contentSecurityPolicyReportOnly', 'Content-Security-Policy-Report-Only'),
  stringHeader('crossOriginEmbedderPolicy', 'Cross-Origin-Embedder-Policy'),
  stringHeader('crossOriginEmbedderPolicyReportOnly', 'Cross-Origin-Embedder-Policy-Report-Only'),
  stringHeader('crossOriginOpenerPolicy', 'Cross-Origin-Opener-Policy'),
  stringHeader('crossOriginOpenerPolicyReportOnly', 'Cross-Origin-Opener-Policy-Report-Only'),
  stringHeader('crossOriginResourcePolicy', 'Cross-Origin-Resource-Policy'),
  stringHeader('etag', 'ETag', false, quoteEtag),
  stringHeader('expect', 'Expect'),
  stringHeader('forwarded', 'Forwarded'),
  stringHeader('from', 'From'),
  stringHeader('host', 'Host'),
  stringHeader('idempotencyKey', 'Idempotency-Key'),
  stringHeader('keepAlive', 'Keep-Alive'),
  stringHeader('link', 'Link', true),
  stringHeader('location', 'Location'),
  stringHeader('origin', 'Origin'),
  stringHeader('permissionsPolicy', 'Permissions-Policy', true),
  stringHeader('pragma', 'Pragma', true),
  stringHeader('prefer', 'Prefer', true),
  stringHeader('preferenceApplied', 'Preference-Applied', true),
  stringHeader('referer', 'Referer'),
  stringHeader('referrerPolicy', 'Referrer-Policy'),
  stringHeader('refresh', 'Refresh'),
  stringHeader('retryAfter', 'Retry-After'),
  stringHeader('secFetchDest', 'Sec-Fetch-Dest'),
  stringHeader('secFetchMode', 'Sec-Fetch-Mode'),
  stringHeader('secFetchSite', 'Sec-Fetch-Site'),
  stringHeader('secFetchUser', 'Sec-Fetch-User'),
  stringHeader('server', 'Server'),
  stringHeader('strictTransportSecurity', 'Strict-Transport-Security'),
  stringHeader('traceparent', 'Traceparent'),
  stringHeader('tracestate', 'Tracestate', true),
  stringHeader('userAgent', 'User-Agent'),
  stringHeader('via', 'Via', true),
  stringHeader('wwwAuthenticate', 'WWW-Authenticate', true),
  stringHeader('xContentTypeOptions', 'X-Content-Type-Options'),
  stringHeader('xForwardedFor', 'X-Forwarded-For', true),
  stringHeader('xForwardedHost', 'X-Forwarded-Host'),
  stringHeader('xForwardedProto', 'X-Forwarded-Proto'),
  stringHeader('xFrameOptions', 'X-Frame-Options'),
  stringHeader('xPoweredBy', 'X-Powered-By'),
  stringHeader('xRobotsTag', 'X-Robots-Tag', true),
]

const NumberHeaderDescriptors: readonly NumberHeaderDescriptor[] = [
  numberHeader('accessControlMaxAge', 'Access-Control-Max-Age'),
  numberHeader('age', 'Age'),
  numberHeader('contentLength', 'Content-Length'),
  numberHeader('maxForwards', 'Max-Forwards'),
  numberHeader('upgradeInsecureRequests', 'Upgrade-Insecure-Requests'),
]

const DateHeaderDescriptors: readonly DateHeaderDescriptor[] = [
  dateHeader('date', 'Date'),
  dateHeader('expires', 'Expires'),
  dateHeader('ifModifiedSince', 'If-Modified-Since'),
  dateHeader('ifUnmodifiedSince', 'If-Unmodified-Since'),
  dateHeader('lastModified', 'Last-Modified'),
]

const SetCookieHeaderDescriptor: SetCookieHeaderDescriptor = {
  kind: 'set-cookie',
  property: 'setCookie',
  name: 'Set-Cookie',
  key: SetCookieKey,
}

const HeaderDescriptors: readonly HeaderDescriptor[] = [
  ...ObjectHeaderDescriptors,
  ...StringHeaderDescriptors,
  ...NumberHeaderDescriptors,
  ...DateHeaderDescriptors,
  SetCookieHeaderDescriptor,
]

const HeaderDescriptorByProperty = new Map(
  HeaderDescriptors.map((descriptor) => [descriptor.property, descriptor]),
)

const ApplyAppendObjectHeaderProperties = new Set([
  'accept',
  'acceptEncoding',
  'acceptLanguage',
  'cacheControl',
  'ifMatch',
  'ifNoneMatch',
])

const ApplyAppendHeaderNames = new Set(
  [
    ...ObjectHeaderDescriptors.filter((descriptor) =>
      ApplyAppendObjectHeaderProperties.has(descriptor.property),
    ),
    ...StringHeaderDescriptors.filter((descriptor) => descriptor.list),
  ].map((descriptor) => descriptor.key),
)

/**
 * An enhanced JavaScript `Headers` interface with lazy, type-safe property accessors.
 */
export class SuperHeaders extends Headers {
  #cache: Map<string, CachedHeaderValue> | undefined
  #setCookieCache: CachedSetCookieValue | undefined

  constructor(init?: SuperHeadersInit) {
    super()

    if (init !== undefined) {
      this.#initialize(init)
    }
  }

  override append(name: string, value: string): void {
    Headers.prototype.append.call(this, name, value)
    this.#invalidate(name.toLowerCase())
  }

  override delete(name: string): void {
    Headers.prototype.delete.call(this, name)
    this.#invalidate(name.toLowerCase())
  }

  override set(name: string, value: string): void {
    Headers.prototype.set.call(this, name, value)
    this.#invalidate(name.toLowerCase())
  }

  /**
   * Applies header values to this instance using header-aware merge semantics.
   *
   * @param init Header values to apply.
   * @returns This `SuperHeaders` instance.
   */
  apply(init: SuperHeadersInit): this {
    if (typeof init === 'string') {
      throw new TypeError('SuperHeaders does not parse raw header strings; use parse() instead')
    }

    if (isIterable<[string, string]>(init)) {
      for (let [name, value] of init) {
        this.#applyHeaderValue(name, value)
      }
      return this
    }

    for (let name of Object.getOwnPropertyNames(init)) {
      let value = init[name]
      let descriptor = HeaderDescriptorByProperty.get(name)

      if (value == null) {
        this.delete(descriptor?.key ?? name)
      } else if (descriptor && this.#shouldSetHeaderDescriptorValue(descriptor)) {
        this.#setHeaderDescriptorValue(descriptor, value)
      } else if (descriptor) {
        for (let [headerName, headerValue] of new SuperHeaders({ [name]: value })) {
          this.#applyHeaderValue(headerName, headerValue)
        }
      } else {
        this.#applyHeaderValue(name, String(value))
      }
    }

    return this
  }

  #initialize(init: SuperHeadersInit): void {
    if (typeof init === 'string') {
      throw new TypeError('SuperHeaders does not parse raw header strings; use parse() instead')
    }

    if (isIterable<[string, string]>(init)) {
      for (let [name, value] of init) {
        Headers.prototype.append.call(this, name, value)
      }
      return
    }

    for (let name of Object.getOwnPropertyNames(init)) {
      let value = init[name]
      let descriptor = HeaderDescriptorByProperty.get(name)

      if (descriptor) {
        this.#setHeaderDescriptorValue(descriptor, value)
      } else if (value != null) {
        Headers.prototype.set.call(this, name, String(value))
      }
    }
  }

  #applyHeaderValue(name: string, value: string): void {
    let key = name.toLowerCase()

    if (key === SetCookieKey) {
      if (value !== '') this.append(key, value)
      return
    }

    if (key === 'cookie') {
      let incoming = Cookie.from(value)
      if (incoming.size === 0) return

      let current = Cookie.from(this.get(key))
      for (let [cookieName, cookieValue] of incoming) {
        current.append(cookieName, cookieValue)
      }

      this.set(key, current.toString())
      return
    }

    if (key === 'vary') {
      let incoming = Vary.from(value)
      if (incoming.size === 0) return

      let current = Vary.from(this.get(key))
      for (let headerName of incoming) {
        current.add(headerName)
      }

      this.set(key, current.toString())
      return
    }

    if (ApplyAppendHeaderNames.has(key)) {
      if (value !== '') this.append(name, value)
    } else {
      this.set(name, value)
    }
  }

  #shouldSetHeaderDescriptorValue(descriptor: HeaderDescriptor): boolean {
    let key = descriptor.key
    return (
      key !== SetCookieKey && key !== 'cookie' && key !== 'vary' && !ApplyAppendHeaderNames.has(key)
    )
  }

  #setHeaderDescriptorValue(descriptor: HeaderDescriptor, value: unknown): void {
    switch (descriptor.kind) {
      case 'object':
        this.#setObjectHeaderValue(descriptor, value)
        break
      case 'string':
        this.#setStringHeaderValue(descriptor, value)
        break
      case 'number':
        this.#setNumberHeaderValue(descriptor, value)
        break
      case 'date':
        this.#setDateHeaderValue(descriptor, value)
        break
      case 'set-cookie':
        this.#setSetCookieHeaderValue(value)
        break
    }
  }

  #getObjectHeaderValue(descriptor: ObjectHeaderDescriptor): HeaderValue {
    let key = descriptor.key
    let raw = Headers.prototype.get.call(this, key)
    let cache = this.#cache
    let cached = cache?.get(key)

    if (cached) {
      if (cached.raw === raw) {
        return cached.value
      }
      cached.detach()
    }

    let value = descriptor.from(raw)
    let active = true
    let entry: CachedHeaderValue
    let observed = descriptor.observe(value, () => {
      if (!active) return
      this.#syncObjectHeaderValue(descriptor, value, entry)
    })

    entry = {
      raw,
      value: observed,
      detach() {
        active = false
        detachHeaderValue(observed)
      },
    }

    if (!cache) {
      cache = new Map()
      this.#cache = cache
    }
    cache.set(key, entry)

    return observed
  }

  #setObjectHeaderValue(descriptor: ObjectHeaderDescriptor, value: unknown): void {
    if (value == null) {
      Headers.prototype.delete.call(this, descriptor.key)
    } else if (typeof value === 'string') {
      Headers.prototype.set.call(this, descriptor.key, value)
    } else {
      let headerValue = descriptor.from(value)
      let stringValue = headerValue.toString()

      if (stringValue === '') {
        Headers.prototype.delete.call(this, descriptor.key)
      } else {
        Headers.prototype.set.call(this, descriptor.key, stringValue)
      }
    }

    this.#invalidate(descriptor.key)
  }

  #syncObjectHeaderValue(
    descriptor: ObjectHeaderDescriptor,
    value: HeaderValue,
    entry: CachedHeaderValue,
  ): void {
    let stringValue = value.toString()
    if (stringValue === '') {
      Headers.prototype.delete.call(this, descriptor.key)
      entry.raw = null
    } else {
      Headers.prototype.set.call(this, descriptor.key, stringValue)
      entry.raw = Headers.prototype.get.call(this, descriptor.key)
    }
  }

  #getStringHeaderValue(descriptor: StringHeaderDescriptor): string | null {
    return Headers.prototype.get.call(this, descriptor.key)
  }

  #setStringHeaderValue(descriptor: StringHeaderDescriptor, value: unknown): void {
    if (value == null) {
      Headers.prototype.delete.call(this, descriptor.key)
    } else {
      let stringValue =
        descriptor.list && Array.isArray(value) ? value.map(String).join(', ') : String(value)
      Headers.prototype.set.call(
        this,
        descriptor.key,
        descriptor.transform ? descriptor.transform(stringValue) : stringValue,
      )
    }

    this.#invalidate(descriptor.key)
  }

  #getNumberHeaderValue(descriptor: NumberHeaderDescriptor): number | null {
    let value = Headers.prototype.get.call(this, descriptor.key)
    if (value === null) return null

    let number = parseInt(value, 10)
    return Number.isNaN(number) ? null : number
  }

  #setNumberHeaderValue(descriptor: NumberHeaderDescriptor, value: unknown): void {
    if (value == null) {
      Headers.prototype.delete.call(this, descriptor.key)
    } else {
      Headers.prototype.set.call(this, descriptor.key, String(value))
    }

    this.#invalidate(descriptor.key)
  }

  #getDateHeaderValue(descriptor: DateHeaderDescriptor): Date | null {
    let value = Headers.prototype.get.call(this, descriptor.key)
    return value === null ? null : new Date(value)
  }

  #setDateHeaderValue(descriptor: DateHeaderDescriptor, value: unknown): void {
    if (value == null) {
      Headers.prototype.delete.call(this, descriptor.key)
    } else if (typeof value === 'string') {
      Headers.prototype.set.call(this, descriptor.key, value)
    } else {
      let date = typeof value === 'number' ? new Date(value) : value
      if (!(date instanceof Date)) {
        throw new TypeError(
          `${descriptor.property} must be a string, number, Date, null, or undefined`,
        )
      }
      Headers.prototype.set.call(this, descriptor.key, date.toUTCString())
    }

    this.#invalidate(descriptor.key)
  }

  #getSetCookieHeaderValue(): SetCookieList {
    let raw = getNativeSetCookie(this)
    let cached = this.#setCookieCache

    if (cached) {
      if (arraysEqual(cached.raw, raw)) {
        return cached.value
      }
      cached.detach()
    }

    let active = true
    let entry: CachedSetCookieValue
    let onChange = () => {
      if (!active) return
      this.#syncSetCookieHeaderValue(observed, entry)
    }
    let observed = new ObservedArray<ObservedSetCookie, SetCookieValue>(
      raw,
      onChange,
      (value) => new ObservedSetCookie(SetCookie.from(value), onChange),
      detachObserved,
    )

    entry = {
      raw,
      value: observed,
      detach() {
        active = false
        observed[detachKey]()
      },
    }

    this.#setCookieCache = entry
    return observed
  }

  #setSetCookieHeaderValue(value: unknown): void {
    if (value == null) {
      Headers.prototype.delete.call(this, SetCookieKey)
    } else {
      let values = Array.isArray(value) ? value : [value]
      this.#replaceNativeSetCookie(values.map(stringifySetCookieValue))
    }

    this.#invalidate(SetCookieKey)
  }

  #syncSetCookieHeaderValue(
    values: readonly (SetCookie | SetCookieValue | undefined)[],
    entry: CachedSetCookieValue,
  ): void {
    Headers.prototype.delete.call(this, SetCookieKey)

    for (let i = 0; i < values.length; i++) {
      let value = values[i]
      if (value == null) continue
      let stringValue =
        typeof value === 'string'
          ? value
          : value instanceof SetCookie
            ? value.toString()
            : SetCookie.from(value).toString()
      if (stringValue !== '') {
        Headers.prototype.append.call(this, SetCookieKey, stringValue)
      }
    }

    entry.raw = getNativeSetCookie(this)
  }

  #replaceNativeSetCookie(values: readonly string[]): void {
    Headers.prototype.delete.call(this, SetCookieKey)

    for (let value of values) {
      if (value !== '') {
        Headers.prototype.append.call(this, SetCookieKey, value)
      }
    }
  }

  #invalidate(key: string): void {
    let cache = this.#cache
    if (cache) {
      let cached = cache.get(key)
      if (cached) {
        cached.detach()
        cache.delete(key)
      }
    }

    if (key === SetCookieKey && this.#setCookieCache) {
      this.#setCookieCache.detach()
      this.#setCookieCache = undefined
    }
  }

  static {
    for (let descriptor of HeaderDescriptors) {
      let propertyDescriptor: PropertyDescriptor

      switch (descriptor.kind) {
        case 'object':
          propertyDescriptor = {
            configurable: true,
            get(this: SuperHeaders) {
              return this.#getObjectHeaderValue(descriptor)
            },
            set(this: SuperHeaders, value: unknown) {
              this.#setObjectHeaderValue(descriptor, value)
            },
          }
          break
        case 'string':
          propertyDescriptor = {
            configurable: true,
            get(this: SuperHeaders) {
              return this.#getStringHeaderValue(descriptor)
            },
            set(this: SuperHeaders, value: unknown) {
              this.#setStringHeaderValue(descriptor, value)
            },
          }
          break
        case 'number':
          propertyDescriptor = {
            configurable: true,
            get(this: SuperHeaders) {
              return this.#getNumberHeaderValue(descriptor)
            },
            set(this: SuperHeaders, value: unknown) {
              this.#setNumberHeaderValue(descriptor, value)
            },
          }
          break
        case 'date':
          propertyDescriptor = {
            configurable: true,
            get(this: SuperHeaders) {
              return this.#getDateHeaderValue(descriptor)
            },
            set(this: SuperHeaders, value: unknown) {
              this.#setDateHeaderValue(descriptor, value)
            },
          }
          break
        case 'set-cookie':
          propertyDescriptor = {
            configurable: true,
            get(this: SuperHeaders) {
              return this.#getSetCookieHeaderValue()
            },
            set(this: SuperHeaders, value: unknown) {
              this.#setSetCookieHeaderValue(value)
            },
          }
          break
      }

      Object.defineProperty(this.prototype, descriptor.property, propertyDescriptor)
    }
  }
}

export interface SuperHeaders {
  get accept(): Accept
  set accept(value: string | AcceptInit | null | undefined)
  get acceptCharset(): string | null
  set acceptCharset(value: StringInit | null | undefined)
  get acceptEncoding(): AcceptEncoding
  set acceptEncoding(value: string | AcceptEncodingInit | null | undefined)
  get acceptLanguage(): AcceptLanguage
  set acceptLanguage(value: string | AcceptLanguageInit | null | undefined)
  get acceptPatch(): string | null
  set acceptPatch(value: StringInit | null | undefined)
  get acceptPost(): string | null
  set acceptPost(value: StringInit | null | undefined)
  get acceptRanges(): string | null
  set acceptRanges(value: StringInit | null | undefined)
  get accessControlAllowCredentials(): string | null
  set accessControlAllowCredentials(value: string | null | undefined)
  get accessControlAllowHeaders(): string | null
  set accessControlAllowHeaders(value: StringInit | null | undefined)
  get accessControlAllowMethods(): string | null
  set accessControlAllowMethods(value: StringInit | null | undefined)
  get accessControlAllowOrigin(): string | null
  set accessControlAllowOrigin(value: string | null | undefined)
  get accessControlExposeHeaders(): string | null
  set accessControlExposeHeaders(value: StringInit | null | undefined)
  get accessControlMaxAge(): number | null
  set accessControlMaxAge(value: string | number | null | undefined)
  get accessControlRequestHeaders(): string | null
  set accessControlRequestHeaders(value: StringInit | null | undefined)
  get accessControlRequestMethod(): string | null
  set accessControlRequestMethod(value: string | null | undefined)
  get age(): number | null
  set age(value: string | number | null | undefined)
  get allow(): string | null
  set allow(value: StringInit | null | undefined)
  get authorization(): string | null
  set authorization(value: string | null | undefined)
  get cacheControl(): CacheControl
  set cacheControl(value: string | CacheControlInit | null | undefined)
  get connection(): string | null
  set connection(value: StringInit | null | undefined)
  get contentDisposition(): ContentDisposition
  set contentDisposition(value: string | ContentDispositionInit | null | undefined)
  get contentEncoding(): string | null
  set contentEncoding(value: StringInit | null | undefined)
  get contentLanguage(): string | null
  set contentLanguage(value: StringInit | null | undefined)
  get contentLength(): number | null
  set contentLength(value: string | number | null | undefined)
  get contentLocation(): string | null
  set contentLocation(value: string | null | undefined)
  get contentRange(): ContentRange
  set contentRange(value: string | ContentRangeInit | null | undefined)
  get contentSecurityPolicy(): string | null
  set contentSecurityPolicy(value: string | null | undefined)
  get contentSecurityPolicyReportOnly(): string | null
  set contentSecurityPolicyReportOnly(value: string | null | undefined)
  get contentType(): ContentType
  set contentType(value: string | ContentTypeInit | null | undefined)
  get cookie(): Cookie
  set cookie(value: string | CookieInit | null | undefined)
  get crossOriginEmbedderPolicy(): string | null
  set crossOriginEmbedderPolicy(value: string | null | undefined)
  get crossOriginEmbedderPolicyReportOnly(): string | null
  set crossOriginEmbedderPolicyReportOnly(value: string | null | undefined)
  get crossOriginOpenerPolicy(): string | null
  set crossOriginOpenerPolicy(value: string | null | undefined)
  get crossOriginOpenerPolicyReportOnly(): string | null
  set crossOriginOpenerPolicyReportOnly(value: string | null | undefined)
  get crossOriginResourcePolicy(): string | null
  set crossOriginResourcePolicy(value: string | null | undefined)
  get date(): Date | null
  set date(value: string | DateInit | null | undefined)
  get etag(): string | null
  set etag(value: string | null | undefined)
  get expect(): string | null
  set expect(value: string | null | undefined)
  get expires(): Date | null
  set expires(value: string | DateInit | null | undefined)
  get forwarded(): string | null
  set forwarded(value: string | null | undefined)
  get from(): string | null
  set from(value: string | null | undefined)
  get host(): string | null
  set host(value: string | null | undefined)
  get idempotencyKey(): string | null
  set idempotencyKey(value: string | null | undefined)
  get ifMatch(): IfMatch
  set ifMatch(value: string | string[] | IfMatchInit | null | undefined)
  get ifModifiedSince(): Date | null
  set ifModifiedSince(value: string | DateInit | null | undefined)
  get ifNoneMatch(): IfNoneMatch
  set ifNoneMatch(value: string | string[] | IfNoneMatchInit | null | undefined)
  get ifRange(): IfRange
  set ifRange(value: string | Date | null | undefined)
  get ifUnmodifiedSince(): Date | null
  set ifUnmodifiedSince(value: string | DateInit | null | undefined)
  get keepAlive(): string | null
  set keepAlive(value: string | null | undefined)
  get lastModified(): Date | null
  set lastModified(value: string | DateInit | null | undefined)
  get link(): string | null
  set link(value: StringInit | null | undefined)
  get location(): string | null
  set location(value: string | null | undefined)
  get maxForwards(): number | null
  set maxForwards(value: string | number | null | undefined)
  get origin(): string | null
  set origin(value: string | null | undefined)
  get permissionsPolicy(): string | null
  set permissionsPolicy(value: StringInit | null | undefined)
  get pragma(): string | null
  set pragma(value: StringInit | null | undefined)
  get prefer(): string | null
  set prefer(value: StringInit | null | undefined)
  get preferenceApplied(): string | null
  set preferenceApplied(value: StringInit | null | undefined)
  get range(): Range
  set range(value: string | RangeInit | null | undefined)
  get referer(): string | null
  set referer(value: string | null | undefined)
  get referrerPolicy(): string | null
  set referrerPolicy(value: string | null | undefined)
  get refresh(): string | null
  set refresh(value: string | null | undefined)
  get retryAfter(): string | null
  set retryAfter(value: string | null | undefined)
  get secFetchDest(): string | null
  set secFetchDest(value: string | null | undefined)
  get secFetchMode(): string | null
  set secFetchMode(value: string | null | undefined)
  get secFetchSite(): string | null
  set secFetchSite(value: string | null | undefined)
  get secFetchUser(): string | null
  set secFetchUser(value: string | null | undefined)
  get server(): string | null
  set server(value: string | null | undefined)
  get setCookie(): SetCookieList
  set setCookie(value: SetCookieValue | readonly SetCookieValue[] | null | undefined)
  get strictTransportSecurity(): string | null
  set strictTransportSecurity(value: string | null | undefined)
  get traceparent(): string | null
  set traceparent(value: string | null | undefined)
  get tracestate(): string | null
  set tracestate(value: StringInit | null | undefined)
  get upgradeInsecureRequests(): number | null
  set upgradeInsecureRequests(value: string | number | null | undefined)
  get userAgent(): string | null
  set userAgent(value: string | null | undefined)
  get vary(): Vary
  set vary(value: string | string[] | VaryInit | null | undefined)
  get via(): string | null
  set via(value: StringInit | null | undefined)
  get wwwAuthenticate(): string | null
  set wwwAuthenticate(value: StringInit | null | undefined)
  get xContentTypeOptions(): string | null
  set xContentTypeOptions(value: string | null | undefined)
  get xForwardedFor(): string | null
  set xForwardedFor(value: StringInit | null | undefined)
  get xForwardedHost(): string | null
  set xForwardedHost(value: string | null | undefined)
  get xForwardedProto(): string | null
  set xForwardedProto(value: string | null | undefined)
  get xFrameOptions(): string | null
  set xFrameOptions(value: string | null | undefined)
  get xPoweredBy(): string | null
  set xPoweredBy(value: string | null | undefined)
  get xRobotsTag(): string | null
  set xRobotsTag(value: StringInit | null | undefined)
}

function objectHeader<init, value extends HeaderValue>(
  property: string,
  name: string,
  from: (value: string | init | null) => value,
  observe: (value: value, onChange: OnChange) => value,
): ObjectHeaderDescriptor {
  return {
    kind: 'object',
    property,
    name,
    key: name.toLowerCase(),
    from(value: unknown): HeaderValue {
      return from(value as string | init | null)
    },
    observe(value: HeaderValue, onChange: OnChange): HeaderValue {
      return observe(value as value, onChange)
    },
  }
}

function stringHeader(
  property: string,
  name: string,
  list = false,
  transform?: (value: string) => string,
): StringHeaderDescriptor {
  return {
    kind: 'string',
    property,
    name,
    key: name.toLowerCase(),
    list,
    transform,
  }
}

function numberHeader(property: string, name: string): NumberHeaderDescriptor {
  return {
    kind: 'number',
    property,
    name,
    key: name.toLowerCase(),
  }
}

function dateHeader(property: string, name: string): DateHeaderDescriptor {
  return {
    kind: 'date',
    property,
    name,
    key: name.toLowerCase(),
  }
}

const detachKey = Symbol('detach')

interface Detachable {
  [detachKey](): void
}

type RangeItem = Range['ranges'][number]

function detachObserved(item: Detachable): void {
  item[detachKey]()
}

function detachHeaderValue(value: HeaderValue): void {
  if (detachKey in value) {
    ;(value as Detachable)[detachKey]()
  } else {
    observeHeaderValue(value, undefined)
  }
}

function inheritHeaderPrototype(prototype: object, basePrototype: object): void {
  Object.setPrototypeOf(prototype, basePrototype)
  delete (prototype as { constructor?: unknown }).constructor
}

function toArrayIndex(value: number | undefined, length: number, fallback: number): number {
  if (value === undefined) return fallback
  let index = Number(value)
  if (Number.isNaN(index) || index === 0) return 0
  if (index === Infinity) return length
  if (index === -Infinity) return 0
  index = Math.trunc(index)
  return index < 0 ? Math.max(length + index, 0) : Math.min(index, length)
}

class ObservedCacheControl implements CacheControl, Detachable {
  #source: CacheControl
  #onChange: OnChange | undefined

  constructor(source: CacheControl, onChange: OnChange) {
    this.#source = source
    this.#onChange = onChange
  }

  [detachKey](): void {
    this.#onChange = undefined
  }

  get maxAge(): number | undefined {
    return this.#source.maxAge
  }
  set maxAge(value: number | undefined) {
    this.#source.maxAge = value
    this.#onChange?.()
  }

  get maxStale(): number | undefined {
    return this.#source.maxStale
  }
  set maxStale(value: number | undefined) {
    this.#source.maxStale = value
    this.#onChange?.()
  }

  get minFresh(): number | undefined {
    return this.#source.minFresh
  }
  set minFresh(value: number | undefined) {
    this.#source.minFresh = value
    this.#onChange?.()
  }

  get sMaxage(): number | undefined {
    return this.#source.sMaxage
  }
  set sMaxage(value: number | undefined) {
    this.#source.sMaxage = value
    this.#onChange?.()
  }

  get noCache(): true | undefined {
    return this.#source.noCache
  }
  set noCache(value: true | undefined) {
    this.#source.noCache = value
    this.#onChange?.()
  }

  get noStore(): true | undefined {
    return this.#source.noStore
  }
  set noStore(value: true | undefined) {
    this.#source.noStore = value
    this.#onChange?.()
  }

  get noTransform(): true | undefined {
    return this.#source.noTransform
  }
  set noTransform(value: true | undefined) {
    this.#source.noTransform = value
    this.#onChange?.()
  }

  get onlyIfCached(): true | undefined {
    return this.#source.onlyIfCached
  }
  set onlyIfCached(value: true | undefined) {
    this.#source.onlyIfCached = value
    this.#onChange?.()
  }

  get mustRevalidate(): true | undefined {
    return this.#source.mustRevalidate
  }
  set mustRevalidate(value: true | undefined) {
    this.#source.mustRevalidate = value
    this.#onChange?.()
  }

  get proxyRevalidate(): true | undefined {
    return this.#source.proxyRevalidate
  }
  set proxyRevalidate(value: true | undefined) {
    this.#source.proxyRevalidate = value
    this.#onChange?.()
  }

  get mustUnderstand(): true | undefined {
    return this.#source.mustUnderstand
  }
  set mustUnderstand(value: true | undefined) {
    this.#source.mustUnderstand = value
    this.#onChange?.()
  }

  get private(): true | undefined {
    return this.#source.private
  }
  set private(value: true | undefined) {
    this.#source.private = value
    this.#onChange?.()
  }

  get public(): true | undefined {
    return this.#source.public
  }
  set public(value: true | undefined) {
    this.#source.public = value
    this.#onChange?.()
  }

  get immutable(): true | undefined {
    return this.#source.immutable
  }
  set immutable(value: true | undefined) {
    this.#source.immutable = value
    this.#onChange?.()
  }

  get staleWhileRevalidate(): number | undefined {
    return this.#source.staleWhileRevalidate
  }
  set staleWhileRevalidate(value: number | undefined) {
    this.#source.staleWhileRevalidate = value
    this.#onChange?.()
  }

  get staleIfError(): number | undefined {
    return this.#source.staleIfError
  }
  set staleIfError(value: number | undefined) {
    this.#source.staleIfError = value
    this.#onChange?.()
  }

  toString(): string {
    return this.#source.toString()
  }

  static {
    inheritHeaderPrototype(this.prototype, CacheControl.prototype)
  }
}

class ObservedContentDisposition implements ContentDisposition, Detachable {
  #source: ContentDisposition
  #onChange: OnChange | undefined

  constructor(source: ContentDisposition, onChange: OnChange) {
    this.#source = source
    this.#onChange = onChange
  }

  [detachKey](): void {
    this.#onChange = undefined
  }

  get filename(): string | undefined {
    return this.#source.filename
  }
  set filename(value: string | undefined) {
    this.#source.filename = value
    this.#onChange?.()
  }

  get filenameSplat(): string | undefined {
    return this.#source.filenameSplat
  }
  set filenameSplat(value: string | undefined) {
    this.#source.filenameSplat = value
    this.#onChange?.()
  }

  get name(): string | undefined {
    return this.#source.name
  }
  set name(value: string | undefined) {
    this.#source.name = value
    this.#onChange?.()
  }

  get type(): string | undefined {
    return this.#source.type
  }
  set type(value: string | undefined) {
    this.#source.type = value
    this.#onChange?.()
  }

  get preferredFilename(): string | undefined {
    return this.#source.preferredFilename
  }

  toString(): string {
    return this.#source.toString()
  }

  static {
    inheritHeaderPrototype(this.prototype, ContentDisposition.prototype)
  }
}

class ObservedContentRange implements ContentRange, Detachable {
  #source: ContentRange
  #onChange: OnChange | undefined

  constructor(source: ContentRange, onChange: OnChange) {
    this.#source = source
    this.#onChange = onChange
  }

  [detachKey](): void {
    this.#onChange = undefined
  }

  get unit(): string {
    return this.#source.unit
  }
  set unit(value: string) {
    this.#source.unit = value
    this.#onChange?.()
  }

  get start(): number | null {
    return this.#source.start
  }
  set start(value: number | null) {
    this.#source.start = value
    this.#onChange?.()
  }

  get end(): number | null {
    return this.#source.end
  }
  set end(value: number | null) {
    this.#source.end = value
    this.#onChange?.()
  }

  get size(): number | '*' | undefined {
    return this.#source.size
  }
  set size(value: number | '*' | undefined) {
    this.#source.size = value
    this.#onChange?.()
  }

  toString(): string {
    return this.#source.toString()
  }

  static {
    inheritHeaderPrototype(this.prototype, ContentRange.prototype)
  }
}

class ObservedContentType implements ContentType, Detachable {
  #source: ContentType
  #onChange: OnChange | undefined

  constructor(source: ContentType, onChange: OnChange) {
    this.#source = source
    this.#onChange = onChange
  }

  [detachKey](): void {
    this.#onChange = undefined
  }

  get boundary(): string | undefined {
    return this.#source.boundary
  }
  set boundary(value: string | undefined) {
    this.#source.boundary = value
    this.#onChange?.()
  }

  get charset(): string | undefined {
    return this.#source.charset
  }
  set charset(value: string | undefined) {
    this.#source.charset = value
    this.#onChange?.()
  }

  get mediaType(): string | undefined {
    return this.#source.mediaType
  }
  set mediaType(value: string | undefined) {
    this.#source.mediaType = value
    this.#onChange?.()
  }

  toString(): string {
    return this.#source.toString()
  }

  static {
    inheritHeaderPrototype(this.prototype, ContentType.prototype)
  }
}

class ObservedIfRange implements IfRange, Detachable {
  #source: IfRange
  #onChange: OnChange | undefined

  constructor(source: IfRange, onChange: OnChange) {
    this.#source = source
    this.#onChange = onChange
  }

  [detachKey](): void {
    this.#onChange = undefined
  }

  get value(): string {
    return this.#source.value
  }
  set value(value: string) {
    this.#source.value = value
    this.#onChange?.()
  }

  matches(resource: { etag?: string | null; lastModified?: number | Date | null }): boolean {
    return this.#source.matches(resource)
  }

  toString(): string {
    return this.#source.toString()
  }

  static {
    inheritHeaderPrototype(this.prototype, IfRange.prototype)
  }
}

class ObservedSetCookie implements SetCookie, Detachable {
  #source: SetCookie
  #onChange: OnChange | undefined

  constructor(source: SetCookie, onChange: OnChange) {
    this.#source = source
    this.#onChange = onChange
  }

  [detachKey](): void {
    this.#onChange = undefined
  }

  get domain(): string | undefined {
    return this.#source.domain
  }
  set domain(value: string | undefined) {
    this.#source.domain = value
    this.#onChange?.()
  }

  get expires(): Date | undefined {
    return this.#source.expires
  }
  set expires(value: Date | undefined) {
    this.#source.expires = value
    this.#onChange?.()
  }

  get httpOnly(): boolean | undefined {
    return this.#source.httpOnly
  }
  set httpOnly(value: boolean | undefined) {
    this.#source.httpOnly = value
    this.#onChange?.()
  }

  get maxAge(): number | undefined {
    return this.#source.maxAge
  }
  set maxAge(value: number | undefined) {
    this.#source.maxAge = value
    this.#onChange?.()
  }

  get name(): string | undefined {
    return this.#source.name
  }
  set name(value: string | undefined) {
    this.#source.name = value
    this.#onChange?.()
  }

  get partitioned(): boolean | undefined {
    return this.#source.partitioned
  }
  set partitioned(value: boolean | undefined) {
    this.#source.partitioned = value
    this.#onChange?.()
  }

  get path(): string | undefined {
    return this.#source.path
  }
  set path(value: string | undefined) {
    this.#source.path = value
    this.#onChange?.()
  }

  get sameSite(): SetCookie['sameSite'] {
    return this.#source.sameSite
  }
  set sameSite(value: SetCookie['sameSite']) {
    this.#source.sameSite = value
    this.#onChange?.()
  }

  get secure(): boolean | undefined {
    return this.#source.secure
  }
  set secure(value: boolean | undefined) {
    this.#source.secure = value
    this.#onChange?.()
  }

  get value(): string | undefined {
    return this.#source.value
  }
  set value(value: string | undefined) {
    this.#source.value = value
    this.#onChange?.()
  }

  toString(): string {
    return this.#source.toString()
  }

  static {
    inheritHeaderPrototype(this.prototype, SetCookie.prototype)
  }
}

class ObservedIfMatch implements IfMatch, Detachable {
  #source: IfMatch
  #tags: ObservedArray<string>
  #onChange: OnChange | undefined

  constructor(source: IfMatch, onChange: OnChange) {
    this.#source = source
    this.#onChange = onChange
    this.#tags = new ObservedArray(source.tags, onChange)
    source.tags = this.#tags
  }

  [detachKey](): void {
    this.#onChange = undefined
    this.#tags[detachKey]()
  }

  get tags(): string[] {
    return this.#tags
  }

  set tags(nextTags: string[]) {
    this.#tags[detachKey]()
    this.#tags = new ObservedArray(nextTags, this.#onChange)
    this.#source.tags = this.#tags
    this.#onChange?.()
  }

  has(tag: string): boolean {
    return this.#source.has(tag)
  }

  matches(tag: string): boolean {
    return this.#source.matches(tag)
  }

  toString(): string {
    return this.#source.toString()
  }

  static {
    inheritHeaderPrototype(this.prototype, IfMatch.prototype)
  }
}

class ObservedIfNoneMatch implements IfNoneMatch, Detachable {
  #source: IfNoneMatch
  #tags: ObservedArray<string>
  #onChange: OnChange | undefined

  constructor(source: IfNoneMatch, onChange: OnChange) {
    this.#source = source
    this.#onChange = onChange
    this.#tags = new ObservedArray(source.tags, onChange)
    source.tags = this.#tags
  }

  [detachKey](): void {
    this.#onChange = undefined
    this.#tags[detachKey]()
  }

  get tags(): string[] {
    return this.#tags
  }

  set tags(nextTags: string[]) {
    this.#tags[detachKey]()
    this.#tags = new ObservedArray(nextTags, this.#onChange)
    this.#source.tags = this.#tags
    this.#onChange?.()
  }

  has(tag: string): boolean {
    return this.#source.has(tag)
  }

  matches(tag: string): boolean {
    return this.#source.matches(tag)
  }

  toString(): string {
    return this.#source.toString()
  }

  static {
    inheritHeaderPrototype(this.prototype, IfNoneMatch.prototype)
  }
}

class ObservedByteRange implements RangeItem, Detachable {
  #start: number | undefined
  #end: number | undefined
  #onChange: OnChange | undefined

  constructor(source: RangeItem, onChange: OnChange | undefined) {
    this.#start = source.start
    this.#end = source.end
    this.#onChange = onChange
  }

  [detachKey](): void {
    this.#onChange = undefined
  }

  get start(): number | undefined {
    return this.#start
  }

  set start(value: number | undefined) {
    this.#start = value
    this.#onChange?.()
  }

  get end(): number | undefined {
    return this.#end
  }

  set end(value: number | undefined) {
    this.#end = value
    this.#onChange?.()
  }
}

class ObservedRange implements Range, Detachable {
  #source: Range
  #ranges: ObservedArray<ObservedByteRange, RangeItem>
  #onChange: OnChange | undefined

  constructor(source: Range, onChange: OnChange) {
    this.#source = source
    this.#onChange = onChange
    this.#ranges = new ObservedArray<ObservedByteRange, RangeItem>(
      source.ranges,
      onChange,
      (item) => new ObservedByteRange(item, onChange),
      detachObserved,
    )
    source.ranges = this.#ranges
  }

  [detachKey](): void {
    this.#onChange = undefined
    this.#ranges[detachKey]()
  }

  get unit(): string {
    return this.#source.unit
  }

  set unit(value: string) {
    this.#source.unit = value
    this.#onChange?.()
  }

  get ranges(): RangeItem[] {
    return this.#ranges
  }

  set ranges(value: RangeItem[]) {
    this.#ranges[detachKey]()
    let onChange = this.#onChange
    this.#ranges = new ObservedArray<ObservedByteRange, RangeItem>(
      value,
      onChange,
      (item) => new ObservedByteRange(item, onChange),
      detachObserved,
    )
    this.#source.ranges = this.#ranges
    onChange?.()
  }

  canSatisfy(resourceSize: number): boolean {
    return this.#source.canSatisfy(resourceSize)
  }

  normalize(resourceSize: number): Array<{ start: number; end: number }> {
    return this.#source.normalize(resourceSize)
  }

  toString(): string {
    return this.#source.toString()
  }

  static {
    inheritHeaderPrototype(this.prototype, Range.prototype)
  }
}

class ObservedArray<item extends input, input = item> extends Array<item> implements Detachable {
  #onChange: OnChange | undefined
  #normalize: ((item: input) => item) | undefined
  #detachItem: ((item: item) => void) | undefined

  static get [Symbol.species](): ArrayConstructor {
    return Array
  }

  constructor(
    items: readonly input[],
    onChange: OnChange | undefined,
    normalize?: (item: input) => item,
    detachItem?: (item: item) => void,
  ) {
    super()
    this.#onChange = onChange
    this.#normalize = normalize
    this.#detachItem = detachItem
    for (let i = 0; i < items.length; i++) {
      this[i] = normalize ? normalize(items[i]) : (items[i] as unknown as item)
    }
  }

  [detachKey](): void {
    let detachItem = this.#detachItem
    if (detachItem) {
      for (let i = 0; i < this.length; i++) {
        let item = this[i]
        if (item !== undefined) {
          detachItem(item)
        }
      }
    }
    this.#onChange = undefined
    this.#normalize = undefined
    this.#detachItem = undefined
  }

  override push(...items: input[]): number {
    if (items.length === 0) return this.length
    let normalize = this.#normalize
    let length = this.length
    for (let i = 0; i < items.length; i++) {
      this[length + i] = normalize ? normalize(items[i]) : (items[i] as unknown as item)
    }
    this.#onChange?.()
    return this.length
  }

  override pop(): item | undefined {
    if (this.length === 0) return undefined
    let result = super.pop()
    if (result !== undefined) {
      this.#detachItem?.(result)
    }
    this.#onChange?.()
    return result
  }

  override shift(): item | undefined {
    if (this.length === 0) return undefined
    let result = super.shift()
    if (result !== undefined) {
      this.#detachItem?.(result)
    }
    this.#onChange?.()
    return result
  }

  override unshift(...items: input[]): number {
    if (items.length === 0) return this.length
    let normalize = this.#normalize
    let result: number
    if (normalize) {
      let normalized = new Array<item>(items.length)
      for (let i = 0; i < items.length; i++) {
        normalized[i] = normalize(items[i])
      }
      result = super.unshift(...normalized)
    } else {
      result = super.unshift(...(items as unknown as item[]))
    }
    this.#onChange?.()
    return result
  }

  override splice(start: number, deleteCount?: number, ...items: input[]): item[] {
    if (arguments.length === 0) return []
    let removed: item[]
    if (arguments.length === 1) {
      removed = super.splice(start)
    } else {
      let normalize = this.#normalize
      if (normalize) {
        let normalized = new Array<item>(items.length)
        for (let i = 0; i < items.length; i++) {
          normalized[i] = normalize(items[i])
        }
        removed = super.splice(start, deleteCount as number, ...normalized)
      } else {
        removed = super.splice(start, deleteCount as number, ...(items as unknown as item[]))
      }
    }

    if (removed.length === 0 && items.length === 0) return removed

    let detachItem = this.#detachItem
    if (detachItem) {
      for (let i = 0; i < removed.length; i++) {
        let item = removed[i]
        if (item !== undefined) {
          detachItem(item)
        }
      }
    }

    this.#onChange?.()
    return removed
  }

  override reverse(): this {
    if (this.length <= 1) return this
    super.reverse()
    this.#onChange?.()
    return this
  }

  override sort(compareFn?: (a: item, b: item) => number): this {
    if (this.length <= 1) return this
    super.sort(compareFn)
    this.#onChange?.()
    return this
  }

  override fill(value: input, start?: number, end?: number): this {
    let length = this.length
    let from = toArrayIndex(start, length, 0)
    let to = toArrayIndex(end, length, length)
    if (from >= to) return this

    let normalize = this.#normalize
    let detachItem = this.#detachItem

    for (let i = from; i < to; i++) {
      if (detachItem && this[i] !== undefined) {
        detachItem(this[i])
      }
      this[i] = normalize ? normalize(value) : (value as unknown as item)
    }

    this.#onChange?.()
    return this
  }

  override copyWithin(target: number, start: number, end?: number): this {
    let length = this.length
    let to = toArrayIndex(target, length, 0)
    let from = toArrayIndex(start, length, 0)
    let final = toArrayIndex(end, length, length)
    let count = Math.min(final - from, length - to)
    if (count <= 0) return this

    let normalize = this.#normalize
    let detachItem = this.#detachItem
    let copies = new Array<item | undefined>(count)
    let present = new Array<boolean>(count)

    for (let i = 0; i < count; i++) {
      let sourceIndex = from + i
      if (sourceIndex in this) {
        present[i] = true
        let sourceItem = this[sourceIndex]
        copies[i] = normalize && sourceItem !== undefined ? normalize(sourceItem) : sourceItem
      } else {
        present[i] = false
      }
    }

    for (let i = 0; i < count; i++) {
      let targetIndex = to + i
      if (detachItem) {
        let existing = this[targetIndex]
        if (existing !== undefined) {
          detachItem(existing)
        }
      }
      if (present[i]) {
        this[targetIndex] = copies[i] as item
      } else {
        delete this[targetIndex]
      }
    }

    this.#onChange?.()
    return this
  }
}

function getNativeSetCookie(headers: Headers): string[] {
  return Headers.prototype.getSetCookie.call(headers)
}

function stringifySetCookieValue(value: SetCookieValue): string {
  return typeof value === 'string' ? value : SetCookie.from(value).toString()
}

function arraysEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false

  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false
  }

  return true
}
