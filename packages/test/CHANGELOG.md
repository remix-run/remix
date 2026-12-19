## v1.2.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`node-tsx@1.0.2`](https://github.com/remix-run/remix/releases/tag/node-tsx@1.0.2)

## v1.2.1

### Patch Changes

- Declare Bun 1.4.3 as the minimum supported Bun version in `engines`. Upgrade Bun to 1.4.3 or later before updating if you run Remix on Bun. ([#12367](https://github.com/remix-run/remix/pull/12367))

- Speed up browser tests by reusing compiled scripts across test files within a browser run. The runner checks file metadata before serving a cached script so source edits and replacements are picked up on subsequent requests. ([#12390](https://github.com/remix-run/remix/pull/12390))

- Stop `remix test --coverage` from printing a `module.register()` deprecation warning (`DEP0205`) in server test workers on Node.js 26. The coverage loader now registers synchronous in-thread hooks with `module.registerHooks()`. ([#12460](https://github.com/remix-run/remix/pull/12460))

- Run each Firefox browser test file in a fully loaded top-level window so intercepted Back and Forward navigations use top-level history. ([#12391](https://github.com/remix-run/remix/pull/12391))

- Prevent history-quota failures caused by earlier WebKit browser test files. Each file gets a fresh history budget, with an 11-second backoff and one retry if a test exhausts it. See [WebKit history limits](https://github.com/remix-run/remix/tree/main/packages/test#webkit-history-limits) for recovery behavior. ([#12350](https://github.com/remix-run/remix/pull/12350))

- Bumped `@remix-run/*` dependencies:
  - [`node-tsx@1.0.1`](https://github.com/remix-run/remix/releases/tag/node-tsx@1.0.1)

## v1.2.0

### Minor Changes

- `t.useFakeTimers()` now fakes `Date`, `performance.now()`, `setImmediate()`/`clearImmediate()`, and `AbortSignal.timeout()` along with the timer functions, so wall-clock code such as expiry checks and timestamps can be tested without injecting a clock. While fake timers are active, `Date.now()`, `new Date()`, and `performance.now()` read the fake clock and move forward only with `advance()` or `advanceAsync()`. `new Date(value)`, `Date.parse()`, `Date.UTC()`, and `instanceof Date` keep working. Immediates fire on the next `advance()`, and `AbortSignal.timeout(ms)` signals abort with a `TimeoutError` once the fake clock reaches `ms`. ([#12203](https://github.com/remix-run/remix/pull/12203))

  Like Node's mock timers, the fake `Date` starts at the Unix epoch (`0`) and `performance.now()` starts at `0`. Tests that used fake timers while reading the real `Date`, or while relying on real immediates or `AbortSignal.timeout()`, now see fake time instead. Pass the new `now` option to start at a specific time:

  ```ts
  let timers = t.useFakeTimers({ now: new Date('2030-01-01T00:00:00Z') })
  ```

- Added data-property mocking with `mock.property()` and `t.mock.property()`, including read/write records, one-access value overrides, and descriptor restoration. Added getter and setter spies through `mock.getter()`, `mock.setter()`, and the fourth `mock.method()` argument. Exported `MockTracker` as the shared type for standalone and test-context mocks. ([#12225](https://github.com/remix-run/remix/pull/12225))

  Test-context accessor and property mocks restore in reverse installation order after cleanup callbacks, even when a test or cleanup callback fails. Method mocks layered over getter spies preserve the accessor's backing value. Method, accessor, and property mocks can be created while `Array.isArray` is mocked, with array argument checks preserved.

- Added public `TestFn` and `TestMeta` types for reusable test callbacks and metadata, with linked API documentation for the test body and its options. ([#12226](https://github.com/remix-run/remix/pull/12226))

- Add new `t.waitFor(condition, { interval, timeout })` API to retry assertions until they pass. Polling stops when the test ends. See [Polling Assertions](https://github.com/remix-run/remix/tree/main/packages/test#polling-assertions) for usage. ([#12224](https://github.com/remix-run/remix/pull/12224))

### Patch Changes

- Fix several gaps in `t.useFakeTimers()`: ([#12203](https://github.com/remix-run/remix/pull/12203))
  - `clearTimeout()` and `clearInterval()` now cancel real timers created before fake timers were enabled. Previously the fakes ignored those timers, so a test with a `timeout` option that enabled fake timers left its real timeout timer running after it finished, which later aborted the test's signal and kept the process alive.
  - `setTimeout()` and `setInterval()` now pass extra arguments to the callback.
  - In Node, fake timers return handles with `ref()`, `unref()`, `hasRef()`, and `refresh()`, so code that calls `.unref()` on a timer no longer throws. Clearing an expired timeout's handle prevents `refresh()` from reactivating it.
  - Calling `t.useFakeTimers()` again restores the previous clock before starting a new one, so cleanup restores the original `Date`. Repeated `restore()` calls have no effect.
  - Restore fake timers synchronously on abort and before user cleanup callbacks. Finished or aborted contexts cannot enable another clock, and runner deadlines keep using real timers.
  - Reject overlapping clocks, roll back failed installations, and restore the original property descriptors without reinstalling fakes beneath spies. Restoration attempts every property, reports failures, and permits retrying failed properties.
  - Keep fake timer IDs unique across clocks so clearing a stale numeric handle cannot cancel a later test's timer.
  - Fake `AbortSignal.timeout(ms)` validates its argument synchronously using Node's numeric integer range of `0` through `4294967295` in every runtime.

- Fix test and lifecycle hook timeouts stalling under fake timers and prevent late timeouts from aborting completed test signals. ([#12224](https://github.com/remix-run/remix/pull/12224))

## v1.1.0

### Minor Changes

- Add new APIs to the mock function context for both `mock` and `t.mock`: ([#12097](https://github.com/remix-run/remix/pull/12097))
  - `mockImplementation(implementation)` changes the default implementation.
  - `mockImplementationOnce(implementation, onCall?)` replaces one call at a zero-based index, defaulting to the next call.
  - `resetCalls()` clears the call history.
  - `callCount()` returns the number of recorded invocations, including calls still executing.
  - `restore()` restores a standalone mock's original implementation.

  Replacement controls preserve generic and overloaded function signatures. Test context mocks restore in registration order alongside cleanup callbacks, even after failures. Cleanup errors retain their original stack traces and are reported alongside test failures.

### Patch Changes

- Fix syntax errors in browser tests that dynamically import modules by preserving quotes around rewritten module URLs. ([#12102](https://github.com/remix-run/remix/pull/12102))

- Fix browser test runs in WebKit stalling until the progress timeout once earlier files' results fill the runner page. The running file was placed below those results, out of view, where WebKit throttles its timers. It now runs at the top of the page. ([#12162](https://github.com/remix-run/remix/pull/12162))

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`node-tsx@1.0.0`](https://github.com/remix-run/remix/releases/tag/node-tsx@1.0.0)
  - [`terminal@1.0.0`](https://github.com/remix-run/remix/releases/tag/terminal@1.0.0)

## v0.6.2

### Patch Changes

- Declare which package modules have side effects.

- Bumped `@remix-run/*` dependencies:
  - [`node-tsx@0.1.2`](https://github.com/remix-run/remix/releases/tag/node-tsx@0.1.2)
  - [`terminal@0.1.2`](https://github.com/remix-run/remix/releases/tag/terminal@0.1.2)

## v0.6.1

### Patch Changes

- Server-only test runs no longer load the optional Playwright peer dependency, so `remix test --type server` works when Playwright is not installed.

## v0.6.0

### Minor Changes

- BREAKING CHANGE: Removed executable `remix-test.config.ts` and `remix-test.config.js` discovery, along with the `config` path option from `runRemixTest()`. The programmatic `@remix-run/test/cli` API now accepts structured invocation options only. For CLI usage, move static test settings under `remix.json#test`; the main Remix CLI owns JSONC loading, path resolution, validation, and precedence before invoking the test runner (see #11628).

- BREAKING CHANGE: Removed the standalone `remix-test` executable. Use `remix test` for command-line test runs. `runRemixTest()` from `@remix-run/test/cli` now accepts typed runner options such as `type`, `glob`, and `concurrency` instead of an `argv` array, and it no longer reads `process.argv` or handles CLI help (see #11623). The `getRemixTestHelpText()` export was removed along with CLI help handling; `remix test -h` prints the equivalent help text. `@remix-run/test/cli` now exports `remixTestPools` (the supported `pool` values), and `coverage.enabled` accepts `'inherit'` to defer coverage enablement to the config file while still refining other coverage settings.

  ```diff
  - remix-test --type server --concurrency 1
  + remix test --type server --concurrency 1
  ```

  ```diff
   import { runRemixTest } from '@remix-run/test/cli'

   let exitCode = await runRemixTest({
  -  argv: ['--type', 'server', '--concurrency', '1'],
     cwd: process.cwd(),
  +  type: ['server'],
  +  concurrency: 1,
   })
  ```

- Added a `--only` CLI flag and `only` config option to focus tests by matching suite names or full test names without editing source files to add `.only` modifiers.

- Added a `--quiet`/`-q` CLI flag to omit skipped tests from reporter output.

### Patch Changes

- `remix test` now defaults `NODE_ENV` to `test` when it is not already set, so app modules loaded by test files can reliably select test-only resources such as in-memory databases. An explicitly set `NODE_ENV` is preserved (see #11608).

- Fixed `.only` filtering so focused tests and suites apply across the entire test module instead of only within the nearest `describe` block. When `describe.only` and `it.only` are both present, the runner now executes the union of focused suites and focused tests.

## v0.5.0

### Minor Changes

- Add timeout and abort signal support to `@remix-run/test`.

  Tests and lifecycle hooks can now pass `{ timeout, signal }`. Timed-out tests fail and abort `t.signal`, so async work that accepts an `AbortSignal` can cancel promptly. Tests and suites can also use string `skip`/`todo` reasons, and reporters display those reasons when a pending result is reported.

  ```ts
  it('loads data', { timeout: 5_000 }, async (t) => {
    let response = await fetch('/api/data', { signal: t.signal })
    assert.equal(response.status, 200)
  })

  it('depends on external credentials', { skip: 'requires API credentials' }, () => {})
  ```

### Patch Changes

- Ignore browser-cancelled script requests in `remix-test` browser runs so iframe navigation can finish cleanly on Windows while still reporting real script load failures.

## v0.4.2

### Patch Changes

- Fix browser tests so bare package imports resolve with browser and ESM conditions, matching the asset server and avoiding CommonJS entries for packages like `clsx` (see #11478).

- Update the optional `playwright` peer dependency range to match the workspace Playwright catalog version.

- Run browser and E2E tests sequentially within each Playwright project so `remix-test` avoids launching extra browsers at the same time and reduces timing flakes on constrained CI runners.

- Report `beforeAll`, `afterEach`, and `afterAll` hook failures as failed test results so `remix-test` exits non-zero when lifecycle hooks throw.

- Use OS-assigned ports for browser test servers so parallel `remix-test` runs do not fail when the fixed port window is exhausted.

## v0.4.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`node-tsx@0.1.1`](https://github.com/remix-run/remix/releases/tag/node-tsx@0.1.1)
  - [`terminal@0.1.1`](https://github.com/remix-run/remix/releases/tag/terminal@0.1.1)

## v0.4.0

### Minor Changes

- Migrated `@remix-run/test` from the `tsx` package to Remix's internal `@remix-run/node-tsx` module loader.

  BREAKING CHANGE: `.ts`, `.tsx`, and `.jsx` module loading in `@remix-run/test` now uses Remix's internal `@remix-run/node-tsx` loader. Test modules are still transformed before execution, including JSX and TypeScript syntax that requires JavaScript output, but the loader is now maintained inside Remix.

### Patch Changes

- Fix browser test runs so large suites can exceed the per-file timeout as long as individual test files keep reporting progress.

- Fix `describe.skip` and `describe.only` so they propagate to nested `describe` blocks. Previously the skipped/focused state was set only on the outer suite, so tests inside nested describes still ran (or were incorrectly skipped under `only`).

- Bumped `@remix-run/*` dependencies:
  - [`node-tsx@0.1.0`](https://github.com/remix-run/remix/releases/tag/node-tsx@0.1.0)

## v0.3.0

### Minor Changes

- Add `FakeTimers#advanceAsync(ms)` to `t.useFakeTimers()`. Like `advance`, it walks pending timers in time order and fires them, but yields to microtasks between each firing so promise continuations (and any timers they schedule) can settle before the next firing is processed. Use it when a fake-timer-driven callback awaits work that itself depends on the fake clock.

- Accept arrays for `glob.{test,browser,e2e,exclude}`, `project`, `type`, and `coverage.{include,exclude}` config fields
  - The matching CLI flags (`--glob.test`, `--project`, `--type`, etc.) can be repeated
  - Positional arguments after `remix-test` now collect into `glob.test`, so `remix-test "src/**/*.test.ts" "tests/**/*.test.tsx"` works.
  - `type`'s default is now `["server", "browser", "e2e"]` instead of `"server,browser,e2e"`.

- Include the total number of test files/suites in the end-of-run summary for all test reporters

### Patch Changes

- Load Playwright only when browser or E2E tests run, allowing test help and server-only test runs without Playwright installed. Browser and E2E test runs now report a clearer error when Playwright is missing.

- Run server and E2E test files in forked child processes by default, add `pool: 'threads'`/`--pool threads` to preserve the previous worker-thread behavior, and clean up leaked test worker resources after results are reported.

## v0.2.0

### Minor Changes

- Add `glob.exclude` config for filtering paths during test discovery (defaults to `node_modules/**`)

- Add code coverage reporting to `remix-test`
  - You can enable coverage with default settings vis `remix-test --coverage` or setting `coverage:true` in your `remix-test.config.ts`
  - Or you can specify individual coverage settings via the following config fields:
    - `coverage.dir`: Directory to store coverage information (default `.coverage`)
    - `coverage.include`: Array of globs for files to include in coverage
    - `coverage.exclude`: Array of globs for files to exclude from coverage
    - `coverage.statements`: Percentage threshold for statement coverage
    - `coverage.lines`: Percentage threshold for line coverage
    - `coverage.branches`: Percentage threshold for branch coverage
    - `coverage.functions`: Percentage threshold for function coverage

- Export `runRemixTest` from `@remix-run/test/cli` so other tools can run the Remix test runner programmatically without exiting the host process. The function returns an exit code so callers can decide how to terminate. The `remix-test` executable now declares Node.js 24.3.0 or later in package metadata.

### Patch Changes

- Internal refactor to test discovery to better support test execution in `bun`.
  - Unlike Node, Bun's `fs.promises.glob` _follows_ symbolic links and does not prune traversal via the `exclude` option, which can cause the test runner to enter `node_modules` symlink cycles in pnpm workspaces
  - Refactored the internal test discovery logic to detect and use Bun's native `Glob` class when running under the Bun runtime. Bun's `Glob#scan` does not follow symlinks by default, avoiding the cycle.
  - The Node runtime continues to use `fs.promises.glob`

- Use native dynamic `import()` in Bun to load `.ts` and `.tsx` files in the test runner

- Bumped `@remix-run/*` dependencies:
  - [`terminal@0.1.0`](https://github.com/remix-run/remix/releases/tag/terminal@0.1.0)

## v0.1.0

### Minor Changes

- Initial release of `@remix-run/test`, a test framework for Remix applications.
  - `describe`/`it` test structure with `before`/`after`/`beforeEach`/`afterEach` hooks
  - `TestContext` (`t`) per test: `t.mock.fn()`, `t.mock.method()`, `t.after()` for cleanup
  - Playwright E2E testing via `t.serve()`
  - CLI (`remix-test`) with flags for all config options
  - Watch mode (`--watch`)
  - Config file support (`remix-test.config.ts`)
  - `globalSetup`/`globalTeardown` hooks via the `setup` module, called once before/after the entire test run

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`component@0.7.0`](https://github.com/remix-run/remix/releases/tag/component@0.7.0)
  - [`fetch-router@0.18.1`](https://github.com/remix-run/remix/releases/tag/fetch-router@0.18.1)

## Unreleased
