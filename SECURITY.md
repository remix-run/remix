# Security Policy

## Supported Versions

The following versions of `remix` (and the `@remix-run/*` packages distributed with them) are currently supported with security updates:

| Version | Supported          |
| ------- | ------------------ |
| 3.x     | :white_check_mark: |
| <= 2.x  | :x:                |

Remix v2 and earlier (including the `@remix-run/*` v2 packages) have reached End of Life and no longer receive security updates. Remix v2 was [upstreamed](https://remix.run/blog/wake-up-remix) into React Router v7; applications still on Remix v2 should migrate to React Router v7.

## Scope and Threat Model

We publish security advisories and request CVEs when Remix fails to uphold a security boundary that applications reasonably rely on. Reports outside this scope are still welcome — report them through a [GitHub Security Advisory](https://github.com/remix-run/remix/security/advisories/new). We fix valid ones as regular bugs, without an advisory or CVE by default, though we may choose to publish one if an issue is unusually severe or easy to exploit.

If you aren't sure whether an issue is in scope, report it privately as described below and we'll help determine that.

This scope is published as of December 2026.

### What Remix Trusts

- **Application code and configuration.** Route definitions and patterns, controllers, actions, middleware, components, database tables and migrations, asset server rules (`mounts`, `allowFiles`, `allowPackages`, `denyFiles`), and CLI or server configuration (`remix.json`) are written by the application's developers and are trusted.
- **The hosting environment.** The JavaScript runtime (such as Node.js, Bun, Deno, or Cloudflare Workers), the HTTP server or platform invoking Remix's Fetch handler, and any reverse proxy in front of the application are trusted. In `remix/node-fetch-server` (`serve()`, `createRequestListener()`, and `createRequest()`), forwarded headers (`Forwarded`, `X-Forwarded-Host`, `X-Forwarded-Proto`, and `X-Forwarded-For`) are only read when `trustProxy: true` is configured, and fixed `host` or `protocol` options take precedence over them. Any trusted proxy is expected to set or overwrite forwarded headers, and the server or proxy is expected to route or constrain incoming `Host` / `:authority` values when `host` is not fixed.
- **Trusted HTML and module sources.** The initial document and HTML returned by a frame resolver (`resolveFrame`) are trusted application content that can select `clientEntry()` modules, import maps, styles, and nested frames.

Everything that arrives over the network is untrusted: request URLs, headers, cookies, bodies, uploaded file names and media types, and any data derived from them.

### In Scope

Examples of issues that are generally in scope include:

- Bypasses of router, controller, or action middleware (including `requireAuth()`, `csrf()`, or `cop()` within its documented browser-provenance model), so that a handler runs without the middleware that guards it
- Requests that make `remix/node-fetch-server` construct a `Request` whose origin or intended URL differs from what the server received, such as a `Host` value that injects path segments, or a request target the adapter interprets as a different path than standard HTTP parsing would (for example, literal backslashes treated as path separators)
- Access to files or server-only source code outside configured boundaries, such as serving files outside a `staticFiles()` root or bypassing `createAssetServer()` `mounts`, `allowFiles`, `allowPackages`, or `denyFiles` rules
- Cross-site scripting through markup, attributes, or serialized `clientEntry()` data that Remix generates or documents as escaped (such as `remix/component` JSX rendering or the `html` tagged template in `remix/html-template`)
- Validators and parsers returning output that violates their documented contract, such as `remix/data-schema` object or record schemas producing values with an attacker-controlled prototype
- Injection through an API documented as safe or parameterized — such as a value promoted to raw SQL from a query-builder or `sql` template parameter in `remix/data-table`, header or command injection in Remix's HTTP header or session-storage clients, or bypassing signed cookie verification in `remix/cookie` or `remix/middleware/session`
- Failures in Remix's documented security mechanisms, such as cryptographic `state` or PKCE verification and `returnTo` local-path sanitization in `remix/auth`, CSP nonce isolation in `remix/middleware/csp`, configured origin enforcement in `remix/middleware/cors`, or credential stripping on cross-origin internal frame subrequests in `remix/middleware/render`
- Denial of service where a single request crashes the server process, or a small request causes disproportionate work (such as algorithmic-complexity blowup or bypassing built-in parser or matcher resource limits in `remix/route-pattern`, `remix/multipart-parser`, `remix/form-data-parser`, `remix/tar-parser`, or `remix/data-schema` coercion)
- Exposure of internal server error details where Remix documents generic error responses (such as the default `500` responses from `remix/node-fetch-server` or `remix/assets`)

### Out of Scope

Examples of issues that are generally out of scope include:

- **Application-level input validation and raw sinks.** Validating untrusted input before passing it to APIs that intentionally accept arbitrary destinations, HTML, SQL, or paths is the application's responsibility:
  - Redirect and navigation destinations passed to `redirect()` / `createRedirectResponse()`, `navigate()`, `link()`, or `createHref()` / `route.href()`. Any built-in normalization or structural checks (such as dot-segment and hostname-character checks in `createHref()`) are best-effort hardening, not a security boundary.
  - Raw HTML and SQL APIs such as `unsafeHTML()`, `html.raw`, `createHtmlResponse()` with raw strings, `frame.replace()` or untrusted `resolveFrame` HTML, `rawSql()`, `db.exec()` SQL text, and `db.executeScript()`.
  - Untrusted upload metadata (`Content-Disposition` filenames, `MultipartPart.filename`, `FileUpload.name` and media types) used as filesystem paths or served inline via `createFileResponse()`, and filesystem extraction containment when extracting archives parsed by `remix/tar-parser` (whose default `pathPolicy: 'relative'` checks archive paths without consulting the destination filesystem).
- **Authorization outside the router.** Guarding routes by matching raw request paths in a reverse proxy, WAF, non-Remix server middleware, or router-level middleware checking `context.url.pathname` prefixes before route matching, instead of Remix's controller or action middleware (such as `requireAuth()`) and resource-level authorization checks. The path a route matches can differ from the raw request path in standard percent-decoding and dot-segment normalization. A discrepancy caused by the adapter misinterpreting the request is in scope, as described above.
- **Internal and deprecated adapter helpers.** Import paths under `/internal/*` and the deprecated `remix/data-table/sql-helpers` export are reserved for Remix's own database adapters and are not intended for application input.
- **Pre-existing vulnerabilities and misconfiguration.** Attacks that require an existing vulnerability in the application or another dependency (such as prototype pollution in application code, arbitrary object injection, or cross-site scripting), or insecure application configuration (such as enabling `trustProxy: true` without a trusted proxy that overwrites forwarded headers, using unsigned cookies for authentication or session state, or relying on `cors()` to block non-preflight server requests or authenticate callers).
- **Missing resource limits.** Denial of service that depends on very large or very frequent requests reaching an application with no body-size, rate, or timeout limits at the server or proxy, or where built-in parser limits have been raised or disabled.
- **Browser-mitigated attacks and non-compliant browsers.** Attacks that only work in browsers that do not implement standard controls — or that are already mitigated by standard browser controls such as the Same-Origin Policy, CORS preflight, or `SameSite` cookies. This includes the documented limits of `cop()` when both `Sec-Fetch-Site` and `Origin` are absent (use `csrf()` when synchronizer-token enforcement is required), and `csrf()`'s optional `Origin`/`Referer` check under its default `allowMissingOrigin: true`.
- **Latent weaknesses and non-security spec gaps.** Theoretical weaknesses with no reachable code path in a released package, or specification-compliance deviations that do not cross a security boundary.
- **Unsupported versions.** Versions not listed under Supported Versions, including Remix v2 and its `@remix-run/*` packages, and pre-release builds (such as betas and release candidates) of a supported major version.

### Unstable and Experimental Features

Remix ships some packages and APIs in an unstable or experimental state so they can be tested and refined before they are stabilized. These include:

- Entrypoints under `/experimental` (such as `remix/data-schema/experimental` and `remix/data-schema/experimental/form`)
- Entrypoints under `/future` (such as `remix/multipart-parser/future`, `remix/form-data-parser/future`, and `remix/middleware/form-data/future`), which preview upcoming major-version APIs and may change in any release
- APIs, options, or flags with an `unstable_` prefix
- Pre-1.0 packages explicitly documented as unstable and excluded from the `remix` package (such as `@remix-run/ui`)

Security issues that only affect unstable or experimental features are outside the scope of this policy: we fix them as regular bugs, and you should still report them through a [GitHub Security Advisory](https://github.com/remix-run/remix/security/advisories/new). If an issue also affects stable features in an application that has not opted in to the unstable or experimental feature involved, it is in scope even if you found it through an unstable code path.

## Reporting a Vulnerability

We take security bugs in Remix seriously. We appreciate your efforts to responsibly disclose your findings, and will make every effort to acknowledge your contributions.

To report a security issue, please use the GitHub Security Advisory [Report a Vulnerability](https://github.com/remix-run/remix/security/advisories/new) feature.

The Remix team will send a response indicating the next steps in handling your report. After the initial reply to your report, our team will keep you informed of the progress towards a fix and full announcement, and may ask for additional information or guidance.

Generally, the full process will look something like this when we receive a new advisory via Github:

- If the advisory is valid, we'll move it into `Draft` status as we begin our investigation
- We'll publish a new version of Remix with a fix
- We'll update our own sites with the new version
- We'll inform common hosting platforms of the vulnerability so they can make any preventative changes on their end even before the vulnerability is fixed/published
- After a period of time, potentially up to a month or so, we'll publish the advisory
  - This gives application developers time to update their applications to the latest version before we make the details of the advisory public

Report security bugs in third-party modules to the person or team maintaining the module. You can also report a vulnerability through the [npm contact form](https://www.npmjs.com/support) by selecting "I'm reporting a security vulnerability".
