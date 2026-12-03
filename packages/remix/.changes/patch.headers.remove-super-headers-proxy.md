`SuperHeaders` from `remix/headers` no longer wraps parsed header values in a `Proxy`, improving read and mutation throughput and returning real class instances for collection headers (`Accept`, `AcceptEncoding`, `AcceptLanguage`, `Cookie`, and `Vary`). Mutations that relied on `Proxy` traps—`delete` and `Object.defineProperty()` on typed fields, direct bracket-index assignment or `.length` truncation on list accessors (`setCookie`, `ifMatch.tags`, `ifNoneMatch.tags`, `range.ranges`), and own-property enumeration (`Object.keys()`, object spread, `JSON.stringify()`) on `SuperHeaders` property wrappers—are no longer intercepted. Assign `undefined` to clear typed fields and use standard array methods on list accessors:

```diff
-delete headers.contentType.charset
-headers.setCookie[1] = { name: 'lang', value: 'en' }
+headers.contentType.charset = undefined
+headers.setCookie.splice(1, 1, { name: 'lang', value: 'en' })
```

See the [`@remix-run/headers` changelog](https://github.com/remix-run/remix/blob/main/packages/headers/CHANGELOG.md) for details.
