# Remix Wire Protocol Specification & Conformance Suite

This directory contains the normative Remix Wire Protocol specification and its independent, language-agnostic Playwright conformance suite.

- [`wire-protocol-v1.md`](./wire-protocol-v1.md) — Remix Wire Protocol v1.0 specification
- [`conformance/`](./conformance/) — Independent Playwright conformance test suite
- [`conformance/FIXTURES.md`](./conformance/FIXTURES.md) — Complete fixture server, control endpoint, gate, and asset contract for third-party server implementers

## Running the Conformance Suite

Point `BASE_URL` at any running server implementation (JavaScript/TypeScript, Rust, Ruby, PHP, Go, Python, etc.) that serves the conformance fixture routes and the Remix Wire Protocol v1 browser client:

```sh
BASE_URL=http://127.0.0.1:3000 pnpm exec playwright test --config spec/conformance/playwright.config.ts
```

## Conformance Contract Summary

1. **Deterministic test control endpoints** (`/__reset`, `/__requests`, `/__gate/arm/:name`, `/__gate/release/:name`) — zero wall-clock sleeps are used anywhere in the suite.
2. **Minimal client boot hook** (`window.__rmx = { errors, ready, bootId }`) — all other test assertions observe standard DOM attributes, styles, events, and network traffic.
3. **Fixture routes & static assets** — documented in [`conformance/FIXTURES.md`](./conformance/FIXTURES.md).
