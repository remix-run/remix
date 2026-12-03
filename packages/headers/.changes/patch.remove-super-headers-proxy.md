Replace the internal `Proxy` wrapper in `SuperHeaders` with direct mutation tracking on typed header accessors. Collection headers (`Accept`, `AcceptEncoding`, `AcceptLanguage`, `Cookie`, and `Vary`) now return the real header instances directly with preserved `this` identity, and property-style and list accessors avoid per-access `Proxy`, `WeakMap`, and bound-function overhead.

Because `SuperHeaders` no longer wraps parsed values in a `Proxy`, mutations that previously relied on `Proxy` traps—`delete` and `Object.defineProperty()` on typed header fields, direct bracket-index assignment (`arr[i] = ...`) or `.length` truncation on list accessors (`headers.setCookie`, `headers.ifMatch.tags`, `headers.ifNoneMatch.tags`, `headers.range.ranges`), and own-property enumeration (`Object.keys()`, object spread, `JSON.stringify()`) on `SuperHeaders` property wrappers—are no longer intercepted (standalone header classes such as `new ContentType()` and `new IfRange()` are unchanged). Assign `undefined` to clear typed fields and use standard array methods to update list accessors:

```diff
-delete headers.contentType.charset
-headers.setCookie[1] = { name: 'lang', value: 'en' }
+headers.contentType.charset = undefined
+headers.setCookie.splice(1, 1, { name: 'lang', value: 'en' })
```
