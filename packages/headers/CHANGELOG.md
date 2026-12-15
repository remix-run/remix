# `headers` CHANGELOG

This is the changelog for [`headers`](https://github.com/remix-run/remix/tree/main/packages/headers). It follows [semantic versioning](https://semver.org/).

## v1.1.2

### Patch Changes

- Replace the internal `Proxy` wrapper in `SuperHeaders` with direct mutation tracking on typed header accessors. Collection headers (`Accept`, `AcceptEncoding`, `AcceptLanguage`, `Cookie`, and `Vary`) now return the real header instances directly with preserved `this` identity, and property-style and list accessors avoid per-access `Proxy`, `WeakMap`, and bound-function overhead. ([#12495](https://github.com/remix-run/remix/pull/12495))

  Because `SuperHeaders` no longer wraps parsed values in a `Proxy`, mutations that previously relied on `Proxy` traps—`delete` and `Object.defineProperty()` on typed header fields, direct bracket-index assignment (`arr[i] = ...`) or `.length` truncation on list accessors (`headers.setCookie`, `headers.ifMatch.tags`, `headers.ifNoneMatch.tags`, `headers.range.ranges`), and own-property enumeration (`Object.keys()`, object spread, `JSON.stringify()`) on `SuperHeaders` property wrappers—are no longer intercepted (standalone header classes such as `new ContentType()` and `new IfRange()` are unchanged). Assign `undefined` to clear typed fields and use standard array methods to update list accessors:

  ```diff
  -delete headers.contentType.charset
  -headers.setCookie[1] = { name: 'lang', value: 'en' }
  +headers.contentType.charset = undefined
  +headers.setCookie.splice(1, 1, { name: 'lang', value: 'en' })
  ```

## v1.1.1

### Patch Changes

- Fix `Accept`, `Accept-Encoding` and `Accept-Language` weights when several header entries match a value. `getWeight()`, `accepts()` and `getPreferred()` now prefer an exact entry, then the most specific matching range, as RFC 9110 requires. Previously the highest-weighted match won, so `Accept-Encoding: gzip;q=0, *` reported `gzip` as acceptable and `Accept-Language: en;q=0, en-US` reported `en` as acceptable. ([#12297](https://github.com/remix-run/remix/pull/12297))

  `Accept-Language` ranges now match by full subtag prefix, so `zh-Hant-TW` no longer matches `zh-Hant-CN`.

  `AcceptEncoding#accepts('identity')` now returns `false` when the header refuses `identity` with `identity;q=0`, or with `*;q=0` and no `identity` entry. It still returns `true` when `identity` is not mentioned.

- `CacheControl.from()` no longer drops directives whose names aren't lowercase, such as `No-Store` or `MAX-AGE=60`. ([#12237](https://github.com/remix-run/remix/pull/12237))

- `Vary` keeps header names as they were first given instead of lowercasing them, so `compression()` and `cors()` no longer rewrite `Vary: Cookie` to `Vary: cookie`. Safari only varies its cache on cookies when the name is spelled `Cookie`, so the lowercased value could let it reuse a private response for a different session. ([#12271](https://github.com/remix-run/remix/pull/12271))

- `Vary` treats `*` as varying on everything, so `compression()` and `cors()` no longer turn `Vary: *` into an invalid value like `Vary: *, Accept-Encoding`. ([#12273](https://github.com/remix-run/remix/pull/12273))

## v1.1.0

### Minor Changes

- Build, parse, and edit a single policy with `ContentSecurityPolicy`, exported from the package root and `content-security-policy` subpath. Initializers use camel-cased directives, source token arrays, and a single endpoint string for `reportTo`; `get`, `set`, and `delete` use hyphenated names. ([#12098](https://github.com/remix-run/remix/pull/12098))

  Parsing preserves the first duplicate directive and rejects policy lists. `report-to` requires exactly one HTTP token. Existing `SuperHeaders` CSP accessors retain their string API.

## v1.0.1

### Patch Changes

- `ContentRange` now rejects ranges whose end precedes their start or reaches a known resource size, including ranges made invalid by field mutation. Initializers with an incomplete pair of bounds continue to serialize as unsatisfied ranges. ([#12040](https://github.com/remix-run/remix/pull/12040))

- `IfNoneMatch#matches()` now treats strong and weak entity tags with the same opaque tag as equivalent, as required for `If-None-Match` cache validation by RFC 9110. ([#12048](https://github.com/remix-run/remix/pull/12048))

- Fix `IfRange.matches()` incorrectly matching dates against `ETag` or accepting malformed nonempty values as entity tags. HTTP dates now compare only against `Last-Modified`, and ETags must be valid quoted strong tags. Empty and absent values retain their existing unconditional matching behavior. ([#12049](https://github.com/remix-run/remix/pull/12049))

- Ignore malformed lines rejected by the Web `Headers` API while parsing raw header strings, preserving valid surrounding headers. ([#12027](https://github.com/remix-run/remix/pull/12027))

- Preserve valid `Range` header serialization for decimal bounds above JavaScript's maximum safe integer while retaining equivalent range semantics for supported resource sizes. ([#12025](https://github.com/remix-run/remix/pull/12025))

- Return only satisfiable byte ranges from `Range.normalize()`, excluding zero-length suffixes and members outside the resource bounds. ([#12023](https://github.com/remix-run/remix/pull/12023))

- Preserve backslashes in serialized header parameter values, such as `ContentDisposition` filenames, so they round-trip without data loss. ([#12002](https://github.com/remix-run/remix/pull/12002))

- `SuperHeaders` numeric accessors now return `null` instead of `NaN` when the raw header value has no parseable integer prefix. ([#12046](https://github.com/remix-run/remix/pull/12046))

## v1.0.0

### Major Changes

- First stable release.

## v0.21.3

### Patch Changes

- Improve parsing performance for `Accept`, `Accept-Encoding`, `Accept-Language`, `If-Match`, and `If-None-Match` headers containing long whitespace runs while preserving existing list parsing behavior.

- Recognize `ContentType` parameter names case-insensitively while preserving media type and parameter value casing. Keep the first value when a `boundary` or `charset` parameter is repeated, including when the names use different casing.

  Read unterminated quoted parameter values through the end of the input, honoring backslash escapes and preserving quoted whitespace without interpreting embedded delimiters as new parameters. `ContentType` follows [WHATWG quoted-string recovery](https://fetch.spec.whatwg.org/#collect-an-http-quoted-string): `boundary="abc` yields `abc`, while `note="value; boundary=abc` does not supply a boundary.

- Preserve subsequent `Cookie` pairs when quotes span semicolon delimiters while retaining existing value decoding. `Cookie#toString()` encodes semicolons in values as `%3B`; `Cookie.from()` preserves that encoding, so a value such as `a;b` is parsed back as `a%3Bb` (see #11906).

- `SetCookie` now accepts lowercase `'strict'`, `'lax'`, and `'none'` values for `sameSite` and serializes them using canonical casing.

- Declare package modules as side-effect-free.

## v0.21.2

### Patch Changes

- Fix `SetCookie` accepting invalid `SameSite` values

  The `SameSite` check used `/strict|lax|none/i` as a substring test, so any value containing one of those words (e.g. `SameSite=nonesense`, `SameSite=strictly`) was accepted, capitalized, and re-serialized — violating the declared `'Strict' | 'Lax' | 'None'` type. The regex is now anchored, and invalid values fall through to `undefined` like other malformed attributes.

## v0.21.1

### Patch Changes

- Expose parser-specific header modules from `@remix-run/headers` via dedicated subpath exports and migrate internal header-parser consumers (including multipart parser) to import from those subpaths.

## v0.21.0

### Minor Changes

- Add `SuperHeaders#apply(init)` to apply `SuperHeadersInit` values to an existing instance with header-aware behavior, replacing singleton headers while preserving additive headers like `Cookie`, `Set-Cookie`, and `Vary` (see #11398).

### Patch Changes

- Add explicit public API return types to header value serialization methods so generated declarations no longer depend on inferred method signatures (see #11433).

- Fix `Cookie` and `SuperHeaders.cookie` so duplicate cookie names from path- or domain-specific cookies are preserved in order. `Cookie#get(name)` now returns the first matching value, `Cookie#getAll(name)` can be used to read every matching value, and `Cookie#append(name, value)` can be used to add another cookie with the same name (see #11423).

## v0.20.0

### Minor Changes

- Added `SuperHeaders` as the default and named export from `@remix-run/headers`. `SuperHeaders` extends the native `Headers` class and restores lazy, typed property accessors while keeping native `Headers` storage synchronized for platform APIs like `Response`.

  This restores the property accessor behavior that existed before it was removed in [#10911](https://github.com/remix-run/remix/pull/10911).

  Supported accessors include `Accept`, `Accept-Charset`, `Accept-Encoding`, `Accept-Language`, `Accept-Patch`, `Accept-Post`, `Accept-Ranges`, `Access-Control-Allow-Credentials`, `Access-Control-Allow-Headers`, `Access-Control-Allow-Methods`, `Access-Control-Allow-Origin`, `Access-Control-Expose-Headers`, `Access-Control-Max-Age`, `Access-Control-Request-Headers`, `Access-Control-Request-Method`, `Age`, `Allow`, `Authorization`, `Cache-Control`, `Connection`, `Content-Disposition`, `Content-Encoding`, `Content-Language`, `Content-Length`, `Content-Location`, `Content-Range`, `Content-Security-Policy`, `Content-Security-Policy-Report-Only`, `Content-Type`, `Cookie`, `Cross-Origin-Embedder-Policy`, `Cross-Origin-Embedder-Policy-Report-Only`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Opener-Policy-Report-Only`, `Cross-Origin-Resource-Policy`, `Date`, `ETag`, `Expect`, `Expires`, `Forwarded`, `From`, `Host`, `Idempotency-Key`, `If-Match`, `If-Modified-Since`, `If-None-Match`, `If-Range`, `If-Unmodified-Since`, `Keep-Alive`, `Last-Modified`, `Link`, `Location`, `Max-Forwards`, `Origin`, `Permissions-Policy`, `Pragma`, `Prefer`, `Preference-Applied`, `Range`, `Referer`, `Referrer-Policy`, `Refresh`, `Retry-After`, `Server`, `Set-Cookie`, `Strict-Transport-Security`, `Traceparent`, `Tracestate`, `Upgrade-Insecure-Requests`, `User-Agent`, `Vary`, `Via`, `WWW-Authenticate`, `X-Content-Type-Options`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Frame-Options`, `X-Powered-By`, and `X-Robots-Tag`.

### Patch Changes

- Preserve literal `+` characters when decoding RFC 8187 `filename*` values for `ContentDisposition.preferredFilename`.

## v0.19.0

### Minor Changes

- BREAKING CHANGE: Removed `Headers`/`SuperHeaders` class and default export. Use the native `Headers` class with the static `from()` method on each header class instead.

  New individual header `.from()` methods:
  - `Accept.from()`
  - `AcceptEncoding.from()`
  - `AcceptLanguage.from()`
  - `CacheControl.from()`
  - `ContentDisposition.from()`
  - `ContentRange.from()`
  - `ContentType.from()`
  - `Cookie.from()`
  - `IfMatch.from()`
  - `IfNoneMatch.from()`
  - `IfRange.from()`
  - `Range.from()`
  - `SetCookie.from()`
  - `Vary.from()`

  New raw header utilities added:
  - `parse()`
  - `stringify()`

  Migration example:

  ```ts
  // Before:
  import SuperHeaders from '@remix-run/headers'
  let headers = new SuperHeaders(request.headers)
  let mediaType = headers.contentType.mediaType

  // After:
  import { ContentType } from '@remix-run/headers'
  let contentType = ContentType.from(request.headers.get('Content-Type'))
  let mediaType = contentType.mediaType
  ```

  If you were using the `Headers` constructor to parse raw HTTP header strings, use `parse()` instead:

  ```ts
  // Before:
  import SuperHeaders from '@remix-run/headers'
  let headers = new SuperHeaders('Content-Type: text/html\r\nCache-Control: no-cache')

  // After:
  import { parse } from '@remix-run/headers'
  let headers = parse('Content-Type: text/html\r\nCache-Control: no-cache')
  ```

  If you were using `headers.toString()` to convert headers to raw format, use `stringify()` instead:

  ```ts
  // Before:
  import SuperHeaders from '@remix-run/headers'
  let headers = new SuperHeaders()
  headers.set('Content-Type', 'text/html')
  let rawHeaders = headers.toString()

  // After:
  import { stringify } from '@remix-run/headers'
  let headers = new Headers()
  headers.set('Content-Type', 'text/html')
  let rawHeaders = stringify(headers)
  ```

## v0.18.0 (2025-11-25)

- Add `Vary` support

```ts
import { Vary } from '@remix-run/headers'

let header = new Vary('Accept-Encoding')
header.add('Accept-Language')
header.headerNames // ['accept-encoding', 'accept-language']
header.toString() // 'accept-encoding, accept-language'
```

- `Accept.getPreferred()`, `AcceptEncoding.getPreferred()`, and `AcceptLanguage.getPreferred()` are now generic, preserving the union type of the input array in the return type

## v0.17.2 (2025-11-25)

- Fix `secure` property type in `SetCookie` to accept `boolean` instead of only `true`, making it consistent with `httpOnly` and `partitioned`

## v0.17.1 (2025-11-21)

- Fix bug where `Max-Age=0` did not show up in `SetCookie` header

## v0.17.0 (2025-11-18)

- Add `Range` support

```ts
import { Range } from '@remix-run/headers'

let header = new Range({ unit: 'bytes', ranges: [{ start: 0, end: 999 }] })
header.toString() // "bytes=0-999"

// Parse from string
let header = new Range('bytes=0-999,2000-2999')
header.ranges // [{ start: 0, end: 999 }, { start: 2000, end: 2999 }]

// Check if range is satisfiable for a given file size
header.isSatisfiable(5000) // true

// Normalize ranges to concrete start/end values for a given file size
let header = new Range('bytes=0-')
header.normalize(5000) // [{ start: 0, end: 4999 }]
```

- Add `Content-Range` support

```ts
import { ContentRange } from '@remix-run/headers'

let header = new ContentRange({
  unit: 'bytes',
  start: 0,
  end: 999,
  size: 5000,
})
header.toString() // "bytes 0-999/5000"

// Parse from string
let header = new ContentRange('bytes 200-1000/67589')
header.start // 200
header.end // 1000
header.size // 67589
```

- Add `If-Match` support

```ts
import { IfMatch } from '@remix-run/headers'

let header = new IfMatch(['"abc123"', '"def456"'])
header.has('"abc123"') // true

// Check if precondition passes
header.matches('"abc123"') // true
header.matches('"xyz789"') // false
header.matches('W/"abc123"') // false (weak ETags never match)
```

- Add `If-Range` support

```ts
import { IfRange } from '@remix-run/headers'

// With ETag
let header = new IfRange('"abc123"')
header.matches({ etag: '"abc123"' }) // true
header.matches({ etag: 'W/"abc123"' }) // false (weak ETags never match)

// With Last-Modified date
let header = new IfRange(new Date('2025-10-21T07:28:00Z'))
header.matches({ lastModified: new Date('2025-10-21T07:28:00Z') }) // true
```

- Add `Allow` support

```ts
import { SuperHeaders } from '@remix-run/headers'

let headers = new SuperHeaders({ allow: ['GET', 'POST', 'OPTIONS'] })
headers.get('Allow') // "GET, POST, OPTIONS"
```

## v0.16.0 (2025-11-05)

- Build using `tsc` instead of `esbuild`. This means modules in the `dist` directory now mirror the layout of modules in the `src` directory.

## v0.15.0 (2025-11-04)

- Add support for `httpOnly: false` in `SetCookie` constructor
- Export `CookieProperties` type with all cookie properties
- Add `Partitioned` support to `SetCookie`

## v0.14.0 (2025-10-22)

- BREAKING CHANGE: Removed CommonJS build. This package is now ESM-only. If you need to use this package in a CommonJS project, you will need to use dynamic `import()`.

## v0.13.0 (2025-10-04)

- Drop support for TypeScript < 5.7

## v0.12.0 (2025-07-18)

- Rename package from `@mjackson/headers` to `@remix-run/headers`

## v0.11.1 (2025-06-06)

- Do not minify builds
- Remove some test files from the build

## v0.11.0 (2025-06-06)

- Add `/src` to npm package, so "go to definition" goes to the actual source
- Use one set of types for all built files, instead of separate types for ESM and CJS
- Build using esbuild directly instead of tsup

## v0.10.0 (2025-01-27)

This release contains several improvements to `Cookie` that bring it more in line with other headers like `Accept`, `AcceptEncoding`, and `AcceptLanguage`.

- BREAKING CHANGE: `cookie.names()` and `cookie.values()` are now getters that return `string[]` instead of methods that return `IterableIterator<string>`
- BREAKING CHANGE: `cookie.forEach()` calls its callback with `(name, value, cookie)` instead of `(value, name, map)`
- BREAKING CHANGE: `cookie.delete(name)` returns `void` instead of `boolean`

```ts
// before
let cookieNames = Array.from(headers.cookie.names())

// after
let cookieNames = headers.cookie.names
```

Additionally, this release adds support for the `If-None-Match` header. This is useful for conditional GET requests where you want to return a response with content only if the ETag has changed.

```ts
import { SuperHeaders } from '@remix-run/headers'

function requestHandler(request: Request): Promise<Response> {
  let response = await callDownstreamService(request)

  if (request.method === 'GET' && response.headers.has('ETag')) {
    let headers = new SuperHeaders(request.headers)
    if (headers.ifNoneMatch.matches(response.headers.get('ETag'))) {
      return new Response(null, { status: 304 })
    }
  }

  return response
}
```

## v0.9.0 (2024-12-20)

This release tightens up the type safety and brings `SuperHeaders` more in line with the built-in `Headers` interface.

- BREAKING CHANGE: The mutation methods `headers.set()` and `headers.append()` no longer accept anything other than a string as the 2nd arg. This follows the native `Headers` interface more closely.

```ts
// before
let headers = new SuperHeaders()
headers.set('Content-Type', { mediaType: 'text/html' })

// after
headers.set('Content-Type', 'text/html')

// if you need the previous behavior, use the setter instead of set()
headers.contentType = { mediaType: 'text/html' }
```

Similarly, the constructor no longer accepts non-string values in an array init value.

```ts
// before
let headers = new SuperHeaders([['Content-Type', { mediaType: 'text/html' }]])

// if you need the previous behavior, use the object init instead
let headers = new SuperHeaders({ contentType: { mediaType: 'text/html' } })
```

- BREAKING CHANGE: `headers.get()` returns `null` for uninitialized custom header values instead of `undefined`. This follows the native `Headers` interface more closely.

```ts
// before
let headers = new SuperHeaders()
headers.get('Host') // null
headers.get('Content-Type') // undefined

// after
headers.get('Host') // null
headers.get('Content-Type') // null
```

- BREAKING CHANGE: Removed ability to initialize `AcceptLanguage` with `undefined` weight values.

```ts
// before
let h1 = new AcceptLanguage({ 'en-US': undefined })
let h2 = new AcceptLanguage([['en-US', undefined]])

// after
let h3 = new AcceptLanguage({ 'en-US': 1 })
```

- All setters now also accept `undefined | null` in addition to `string` and custom object values. Setting a header to `undefined | null` is the same as using `headers.delete()`.

```ts
let headers = new SuperHeaders({ contentType: 'text/html' })
headers.get('Content-Type') // 'text/html'

headers.contentType = null // same as headers.delete('Content-Type');
headers.get('Content-Type') // null
```

- Allow setting date headers (`date`, `expires`, `ifModifiedSince`, `ifUnmodifiedSince`, and `lastModified`) using numbers.

```ts
let ms = new Date().getTime()
let headers = new SuperHeaders({ lastModified: ms })
headers.date = ms
```

- Added `AcceptLanguage.prototype.accepts(language)`, `AcceptLanguage.prototype.getWeight(language)`, `AcceptLanguage.prototype.getPreferred(languages)`

```ts
import { AcceptLanguage } from '@remix-run/headers'

let header = new AcceptLanguage({ 'en-US': 1, en: 0.9 })

header.accepts('en-US') // true
header.accepts('en-GB') // true
header.accepts('en') // true
header.accepts('fr') // false

header.getWeight('en-US') // 1
header.getWeight('en-GB') // 0.9

header.getPreferred(['en-GB', 'en-US']) // 'en-US'
```

- Added `Accept` support

```ts
import { Accept } from '@remix-run/headers'

let header = new Accept({ 'text/html': 1, 'text/*': 0.9 })

header.accepts('text/html') // true
header.accepts('text/plain') // true
header.accepts('text/*') // true
header.accepts('image/jpeg') // false

header.getWeight('text/html') // 1
header.getWeight('text/plain') // 0.9

header.getPreferred(['text/html', 'text/plain']) // 'text/html'
```

- Added `Accept-Encoding` support

```ts
import { AcceptEncoding } from '@remix-run/headers'

let header = new AcceptEncoding({ gzip: 1, deflate: 0.9 })

header.accepts('gzip') // true
header.accepts('deflate') // true
header.accepts('identity') // true
header.accepts('br') // false

header.getWeight('gzip') // 1
header.getWeight('deflate') // 0.9

header.getPreferred(['gzip', 'deflate']) // 'gzip'
```

- Added `SuperHeaders.prototype` (getters and setters) for:
  - `accept`
  - `acceptEncoding`
  - `acceptRanges`
  - `connection`
  - `contentEncoding`
  - `contentLanguage`
  - `etag`
  - `host`
  - `location`
  - `referer`

## v0.8.0 (2024-11-14)

- Added CommonJS build

## 0.7.2 (2024-08-29)

- Treat `Headers` as iterable in the constructor

## v0.7.1 (2024-08-28)

- Added `string` init type to `new Headers({ acceptLanguage })`

## v0.7.0 (2024-08-27)

- Added support for the `Accept-Language` header (https://github.com/remix-run/remix/pull/8, thanks [@ArnoSaine](https://github.com/ArnoSaine))

## v0.6.1 (2024-08-13)

- Associate `CacheControl` doc comments with the class instead of the constructor function

## v0.6.0 (2024-08-13)

- Added support for `Cache-Control` header (https://github.com/mjackson/headers/pull/7, thanks [@alexanderson1993](https://github.com/alexanderson1993))

## v0.5.1 (2024-08-6)

- Added `CookieInit` support to `headers.cookie=` setter

## v0.5.0 (2024-08-6)

- Added the ability to initialize a `SuperHeaders` instance with object config instead of just strings or header object instances.

```ts
let headers = new Headers({
  contentType: { mediaType: 'text/html' },
  cookies: [
    ['session_id', 'abc'],
    ['theme', 'dark'],
  ],
})
```

- Changed package name from `fetch-super-headers` to `@remix-run/headers`. Eventual goal is to get the `headers` npm package name.
