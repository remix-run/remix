# `session-storage-memcache` CHANGELOG

This is the changelog for [`session-storage-memcache`](https://github.com/remix-run/remix/tree/main/packages/session-storage-memcache). It follows [semantic versioning](https://semver.org/).

## v1.0.3

### Patch Changes

- Validate Memcache keys in the Memcache client before writing `get`, `set`, and `delete` commands to the socket, rejecting empty keys, keys over 250 bytes, and keys containing spaces, control characters, or non-ASCII characters. ([#12575](https://github.com/remix-run/remix/pull/12575))

## v1.0.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`session@1.0.2`](https://github.com/remix-run/remix/releases/tag/session@1.0.2)

## v1.0.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`session@1.0.1`](https://github.com/remix-run/remix/releases/tag/session@1.0.1)

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`session@1.0.0`](https://github.com/remix-run/remix/releases/tag/session@1.0.0)

## v0.1.3

### Patch Changes

- Declare package modules as side-effect-free.

- Bumped `@remix-run/*` dependencies:
  - [`session@0.4.3`](https://github.com/remix-run/remix/releases/tag/session@0.4.3)

## v0.1.2

### Patch Changes

- Fixed Memcache session storage so `ttlSeconds` values longer than 30 days remain relative durations instead of being interpreted by Memcached as already-expired Unix timestamps.

## v0.1.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`session@0.4.2`](https://github.com/remix-run/remix/releases/tag/session@0.4.2)

## v0.1.0

### Minor Changes

- Add Memcache session storage with `createMemcacheSessionStorage(server, options)`.

  This adds a Node.js Memcache backend with support for `useUnknownIds`, `keyPrefix`, and `ttlSeconds`, along with integration tests that run against Memcached in CI.

## Unreleased

### Minor Changes

- Initial release.
