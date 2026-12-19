---
name: write-tests
description: Write, refactor, or review tests in the Remix repository. Use when adding or changing `.test.ts`/`.test.tsx` files, package test scripts, test fixtures, mocks, coverage tests, e2e tests, or package metadata for test-only dependencies.
---

# Write Tests

## Overview

Write tests that prove behavior with the smallest useful fixture surface. Use Remix's own test/assert packages and `describe`/`it` style by default, keep package dependency graphs clean, and validate with the narrowest reliable commands.

## Workflow

1. Read the nearest `package.json`, `tsconfig.json`, and existing tests covering the target module before adding new files so you extend or update existing coverage instead of duplicating it.
2. Identify whether the package can depend on `@remix-run/test`, or whether it is a dependency of `@remix-run/test` and must avoid a circular dependency.
3. Keep the test close to the behavior owner. Prefer local helpers and direct Web/Node primitives over importing higher-level workspace packages as fixtures.
4. Put test-only workspace packages in `devDependencies` with `workspace:^`; do not add them to runtime `dependencies`.
5. Before finishing, run a trimming pass on your diff to remove redundant cases, coverage filler, and repeated setup, then run the package test and typecheck commands. Refresh `pnpm-lock.yaml` when package metadata changes.

## Runner Choice

- Write new and changed tests in `describe`/`it` style. When touching a file that uses top-level `test()`, convert the affected tests to `describe`/`it` and leave unrelated tests alone.
- Use `@remix-run/test` and `@remix-run/assert` by default for package tests.
- Use `node:test` and `node:assert/strict` only when testing a package that is a dependency of `@remix-run/test`, or when adding Remix test/assert as a dependency would create a circular dependency.
- Do not keep a `test:bun` script for `node:test` packages unless it has been validated. Bun's test runner does not automatically discover tests written with `node:test` imports.

Node test package script:

```json
"test": "node --disable-warning=ExperimentalWarning --test './src/**/*.test.ts'"
```

Node test imports:

```ts
import * as assert from 'node:assert/strict'
import { describe, it } from 'node:test'
```

Remix test package script:

```json
"test": "remix test"
```

Remix test imports:

```ts
import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
```

## Test Structure

- Name `describe()` blocks after the public API or behavior owner, and name `it()` tests by observable behavior.
- Do not generate tests inside `describe()` with loops or conditionals; this breaks per-test IDE execution.
- Prefer a few explicit cases over dense table tests when the cases document distinct behavior, and group closely related assertions that share the same contract and fixture into one `it()` block instead of fragmenting into single-property or single-input tests.
- Test each behavior once at its owning boundary. Scope wrapper suites (such as Node or `Request` adapters) to wrapper-specific behavior instead of re-testing the core engine, and do not repeat shared mechanisms across every type or provider unless behavior diverges.
- Keep async tests awaited all the way through. Avoid resolving promises before the behavior under test has completed.
- Prefer real implementations first, minimal local fakes second, and mocks last. Do not mock dependencies just to assert internal call counts without verifying observable output or state, and never manually monkey-patch globals or module methods—use `t.mock.method()`/`t.mock.fn()` in `@remix-run/test` or `mock.method()`/`mock.fn()` from `node:test` in node-runner exception packages.

## Fixtures

- Keep fixtures minimal and local to the test file unless they are reused across multiple files for the same behavior surface.
- Avoid importing higher-level workspace packages just to build a fixture. For example, a fetch-handler test can branch on `new URL(request.url).pathname` instead of depending on `@remix-run/fetch-router`.
- Prefer Web APIs and standards-aligned primitives when they express the fixture clearly.
- For e2e tests, serve the smallest app or handler that exercises the user-observable behavior under test.
- For HMR tests, use real file changes, child processes, watchers, and browser assertions when the public behavior depends on runtime coordination.
- Close spawned processes, asset servers, watchers, and HTTP servers in test cleanup.

## Determinism

Tests must not depend on wall-clock timing; a test that passes because enough time went by flakes on slow CI.

- Never sleep (`setTimeout(resolve, ms)`, `page.waitForTimeout()`, `sleep`/`delay` helpers), flush "a tick" (`setTimeout(resolve, 0)`, `setImmediate`, repeated `await Promise.resolve()`), or assert on durations from `Date.now()`/`performance.now()`.
- Await the exact signal that proves the behavior happened: a promise returned by the code under test, an emitted event, a deferred the fixture resolves at a specific point, or a real condition (`MutationObserver`, Playwright web-first assertions, `waitForFunction`/`waitForResponse`/`waitForEvent`, a predicate over actual state).
- Timeouts may only bound failure on an awaited condition, never make a test pass.
- To prove something did _not_ happen, first await a later observable event that must follow it, then assert the absence.
- For timer-based code (debounce, retry, timeouts), use `t.useFakeTimers()` with `advance`/`advanceAsync`, or `node:test` mock timers in node-runner exception packages. `t.useFakeTimers()` also fakes `Date` and `performance.now()`; pass `{ now }` for wall-clock code such as expiry or dates.
- Fake timers do not hold animation frames. When code races its own events against frames, such as a fallback that gives up after two frames without a `transitionrun`, mock `requestAnimationFrame` so frames only run when the test runs them. Otherwise a slow runner renders frames while the test awaits something else.
- If code cannot be tested without sleeping, add a deterministic hook (a returned promise, an event, an injected clock or scheduler).

## Assertions

- Use `@remix-run/assert` by default.
- Use `node:assert/strict` only in node-runner exception packages that cannot depend on `@remix-run/assert`/`@remix-run/test`.
- Assert public behavior and observable side effects. Avoid asserting private implementation structure unless the package's public contract is the structure.
- Assert exact contracts over weak proxies: prefer exact parsed values, headers, byte contents, and error shapes/messages over truthiness, `.length`/`.size`, `'prop' in obj`, or `.includes()` substrings.
- Make sure every test can fail on a real regression. Watch for tautological or false-positive setups where a precondition makes the assertion pass trivially (for example, verifying a tampered signature with the wrong secret, testing an option on a fixture where that feature is already disabled, or returning identical output from middleware and handler). For bug fixes and high-risk regressions, verify the test actually fails when the fix is reverted or the core condition is mutated.
- For compile-time `@ts-expect-error` tests, verify the error comes from the intended type constraint rather than an unrelated typo or undeclared identifier.
- Prefer behavioral invariants (round-trips, chunk-splitting invariance, idempotency, sort antisymmetry, delete-and-re-read persistence) over repetitive happy-path examples when the API obeys a general rule.
- Never delete, skip, or weaken an existing assertion just to turn a run green. If a test exposes a real bug in production code, fix or report the bug.

## Suite Hygiene & Trimming

- Every new test must earn its place by proving a distinct requirement, boundary, invariant, contract, or bug reproduction—no coverage filler.
- Prefer adding assertions to an existing realistic scenario over building a new fixture. Avoid generic test harnesses and scenario matrices that obscure what a test is proving.
- Before deleting a test, name the behavior it uniquely detects and the surviving test that preserves it. Similar-looking tests often cover distinct lifecycle, race, cancellation, traversal, native-browser, type, or cleanup paths; deletion requires a concrete replacement.
- Do not trim to hit a test-count, line-count, or runtime target.
- When refactoring or auditing a suite, collapse fragmented single-input tests sharing a fixture, extract small file-local builders only when sibling tests repeat setup, and delete stray debug output (`console.log`, scratch reproducers).
- For straightforward CI glue scripts, prefer a smoke test or dry run over extensive unit suites.

## Dependency Hygiene

- Runtime code imports belong in `dependencies`.
- Test files, fixtures, and runner-only imports belong in `devDependencies`.
- Use `workspace:^` for workspace package dependencies unless the repo has an established reason for `workspace:*`.
- After changing package dependencies or scripts, run `pnpm i --lockfile-only --ignore-scripts` and then a frozen install check.
- Reassess workspace cycles when changing testing infrastructure: `pnpm i --frozen-lockfile --ignore-scripts` should not emit cyclic workspace dependency warnings.

## Validation

Use the narrowest meaningful commands:

```sh
pnpm --filter @remix-run/<package> run test
pnpm --filter @remix-run/<package> run typecheck
pnpm i --frozen-lockfile --ignore-scripts
```

For cross-package or shared test infrastructure changes, also consider:

```sh
pnpm run test:changed
pnpm run typecheck:changed
pnpm run lint
```
