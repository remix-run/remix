# `session-middleware` CHANGELOG

This is the changelog for [`session-middleware`](https://github.com/remix-run/remix/tree/main/packages/session-middleware). It follows [semantic versioning](https://semver.org/).

## v1.0.6

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.2.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.2.0)

## v1.0.5

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.1.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.1.1)
  - [`session@1.0.2`](https://github.com/remix-run/remix/releases/tag/session@1.0.2)

## v1.0.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`cookie@1.0.4`](https://github.com/remix-run/remix/releases/tag/cookie@1.0.4)
  - [`fetch-router@1.1.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.1.0)

## v1.0.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`cookie@1.0.3`](https://github.com/remix-run/remix/releases/tag/cookie@1.0.3)
  - [`fetch-router@1.0.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.0.1)

## v1.0.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`cookie@1.0.2`](https://github.com/remix-run/remix/releases/tag/cookie@1.0.2)
  - [`session@1.0.1`](https://github.com/remix-run/remix/releases/tag/session@1.0.1)

## v1.0.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`cookie@1.0.1`](https://github.com/remix-run/remix/releases/tag/cookie@1.0.1)

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`cookie@1.0.0`](https://github.com/remix-run/remix/releases/tag/cookie@1.0.0)
  - [`fetch-router@1.0.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.0.0)
  - [`session@1.0.0`](https://github.com/remix-run/remix/releases/tag/session@1.0.0)

## v0.5.1

### Patch Changes

- Declare package modules as side-effect-free.

- Bumped `@remix-run/*` dependencies:
  - [`cookie@0.7.1`](https://github.com/remix-run/remix/releases/tag/cookie@0.7.1)
  - [`fetch-router@0.22.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.2)
  - [`session@0.4.3`](https://github.com/remix-run/remix/releases/tag/session@0.4.3)

## v0.5.0

### Minor Changes

- BREAKING CHANGE: Session middleware now checks configured cookie `maxAge` and `expires` before loading session data from any backend. Existing cookies without expiration metadata start a new session when a lifetime is configured. `maxAge` renews when an updated session emits a cookie; reads alone do not renew it. Sessions without a configured lifetime and backend TTL settings are unchanged. Backend record cleanup remains the storage provider's responsibility.

### Patch Changes

- Session cookies now default to `Secure` for HTTPS request URLs. HTTP development requests and explicit `secure` settings retain their configured behavior. When HTTPS terminates at a proxy, expose the original request URL or configure `secure: true`.

- Bumped `@remix-run/*` dependencies:
  - [`cookie@0.7.0`](https://github.com/remix-run/remix/releases/tag/cookie@0.7.0)
  - [`fetch-router@0.22.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.1)

## v0.4.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.22.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.0)

## v0.4.0

### Minor Changes

- BREAKING CHANGE: Session cookies now default to `HttpOnly` when the cookie's `httpOnly` option is omitted. Set `httpOnly: false` explicitly to preserve access from client-side JavaScript; the middleware emits a warning when this protection is disabled.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`cookie@0.6.0`](https://github.com/remix-run/remix/releases/tag/cookie@0.6.0)
  - [`fetch-router@0.21.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.21.0)

## v0.3.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.20.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.20.1)

## v0.3.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.20.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.20.0)

## v0.3.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`cookie@0.5.4`](https://github.com/remix-run/remix/releases/tag/cookie@0.5.4)
  - [`fetch-router@0.19.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.2)

## v0.3.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`cookie@0.5.3`](https://github.com/remix-run/remix/releases/tag/cookie@0.5.3)
  - [`fetch-router@0.19.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.1)
  - [`session@0.4.2`](https://github.com/remix-run/remix/releases/tag/session@0.4.2)

## v0.3.0

### Minor Changes

- Added `context.session` as a direct property installed by the session middleware. `context.get(Session)` remains supported for keyed context access.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`cookie@0.5.2`](https://github.com/remix-run/remix/releases/tag/cookie@0.5.2)
  - [`fetch-router@0.19.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.0)

## v0.2.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.18.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.2)

## v0.2.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.18.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.1)

## v0.2.0

### Minor Changes

- BREAKING CHANGE: Session middleware no longer reads/writes `context.session`.

  Session state is now stored on request context using the `Session` class itself as the context key and accessed with `context.get(Session)`.

- `session()` now contributes `Session` to `fetch-router`'s typed request context, so apps deriving context from middleware can read `context.get(Session)` without manual type assertions.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.18.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.0)

## v0.1.4

### Patch Changes

- Ensure response is mutable before modifying.

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.17.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.17.0)

## v0.1.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`@remix-run/fetch-router@0.16.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.16.0)

## v0.1.2

### Patch Changes

- Changed `@remix-run/*` peer dependencies to regular dependencies

## v0.1.1 (2025-12-06)

- Use `response.headers.append('Set-Cookie', ...)` instead of `response.headers.set('Set-Cookie', ...)` to not overwrite cookies set by other middleware/handlers

## v0.1.0 (2025-11-19)

Initial release extracted from `@remix-run/fetch-router` v0.9.0.

See the [README](https://github.com/remix-run/remix/blob/main/packages/session-middleware/README.md) for more details.
