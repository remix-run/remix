# `auth` CHANGELOG

This is the changelog for [`auth`](https://github.com/remix-run/remix/tree/main/packages/auth). It follows [semantic versioning](https://semver.org/).

## v1.0.5

### Patch Changes

- Use a constant-time string comparison when verifying the OAuth callback `state` parameter in `finishExternalAuth()`. ([#12576](https://github.com/remix-run/remix/pull/12576))

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.2.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.2.0)

## v1.0.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.1.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.1.1)
  - [`session@1.0.2`](https://github.com/remix-run/remix/releases/tag/session@1.0.2)

## v1.0.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.1.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.1.0)

## v1.0.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.0.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.0.1)

## v1.0.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`session@1.0.1`](https://github.com/remix-run/remix/releases/tag/session@1.0.1)

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@1.0.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@1.0.0)
  - [`session@1.0.0`](https://github.com/remix-run/remix/releases/tag/session@1.0.0)

## v0.3.3

### Patch Changes

- Leave a missing GitHub profile email unset when the email API returns no verified addresses. Verified primary addresses remain preferred over other verified addresses.

- Declare package modules as side-effect-free.

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.22.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.2)
  - [`session@0.4.3`](https://github.com/remix-run/remix/releases/tag/session@0.4.3)

## v0.3.2

### Patch Changes

- Normalize post-auth return targets before accepting them as local paths, including targets read from existing OAuth transactions. Paths that normalize to an authority reference are omitted.

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.22.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.1)

## v0.3.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.22.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.22.0)

## v0.3.0

### Minor Changes

- BREAKING CHANGE: Remove the built-in Atmosphere auth provider and the DPoP model that was coupled to it. This removes `createAtmosphereAuthProvider()`, the `Atmosphere*` and `OAuthDpop*` types, and `OAuthStandardTokens`.

  Use `OAuthTokens` in place of `OAuthStandardTokens`. Custom provider packages can extend `OAuthTokens` with protocol-specific fields and preserve that type through `OAuthProvider`, `OAuthResult`, `finishExternalAuth()`, and `refreshExternalAuth()`. Use the new public `createOAuthProvider()` factory and `OAuthProviderRuntime` contract to integrate providers that are not built into Remix. Applications using the Atmosphere provider must remove it or move their atproto authentication to a separate package.

## v0.2.7

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.21.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.21.0)

## v0.2.6

### Patch Changes

- Fix `createAtmosphereAuthProvider()` handle resolution so a successful DNS or HTTPS handle lookup can start the OAuth flow immediately instead of waiting for the other lookup branch to finish.

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.20.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.20.1)

## v0.2.5

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.20.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.20.0)

## v0.2.4

### Patch Changes

- Reject OAuth `returnTo` values that resolve outside the current origin when browsers normalize backslashes in redirect locations.

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.19.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.2)

## v0.2.3

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.19.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.1)
  - [`session@0.4.2`](https://github.com/remix-run/remix/releases/tag/session@0.4.2)

## v0.2.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.19.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.19.0)

## v0.2.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.18.2`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.2)

## v0.2.0

### Minor Changes

- Added `createAtmosphereAuthProvider(options)` to support atproto OAuth flows against Atmosphere-compatible authorization servers.

  The new provider resolves handles and DIDs with `provider.prepare(handleOrDid)` before redirecting, performs required pushed authorization requests with DPoP, supports both public web clients and localhost loopback development clients, and seals per-session DPoP state into the in-flight OAuth transaction using the required `sessionSecret` option instead of a separate persistent store.

  Create the Atmosphere provider once with shared options, call `provider.prepare(handleOrDid)` only before `startExternalAuth()`, and pass the module-scope provider directly to `finishExternalAuth()` and `refreshExternalAuth()`. Atmosphere callback results preserve the DPoP binding state and authorization server refresh details alongside the returned `accessToken` and `refreshToken`, so callers can reuse the completed token bundle directly for refresh-token exchange and follow-up DPoP-signed requests.

- Added `refreshExternalAuth()` to `@remix-run/auth` so apps can exchange stored refresh tokens for fresh OAuth and OIDC token bundles.

  The built-in OIDC providers, X, and Atmosphere now implement refresh-token exchange. Refreshed token bundles preserve the existing refresh token when the provider omits a rotated value.

## v0.1.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.18.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.1)

## v0.1.0

### Minor Changes

- Add `auth`, a high-level browser authentication package for Remix.

  Includes:
  - generic `oidc()` support for standards-based providers
  - thin `microsoft()`, `okta()`, and `auth0()` wrappers on top of OIDC
  - OAuth provider helpers for Google, GitHub, and Facebook
  - `credentials()` for email/password and other direct login flows
  - composable `verifyCredentials()`, `startExternalAuth()`, `finishExternalAuth()`, and `completeAuth()` primitives for session-backed browser authentication
  - auth helpers that preserve richer `fetch-router` request context types

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`fetch-router@0.18.0`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.0)
