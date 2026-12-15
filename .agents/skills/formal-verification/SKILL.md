---
name: formal-verification
description: Formally verify stateful protocols, concurrent async workflows, and state machines in the Remix repository using the pure-TypeScript explicit-state model checker (`scripts/utils/model-checker.ts`) and transition-covering Model-Based Testing (MBT). Use when verifying safety invariants, liveness/deadlock freedom, cancellation/abort interleavings, lock/transaction protocols, or bridging a formal state model to real package tests.
---

# Formal Verification

## Overview

Remix uses a small, zero-dependency explicit-state model checker in `scripts/utils/model-checker.ts` directly inside package `*.test.ts` suites. It runs in Node and Bun inside normal `pnpm test` with no JVM, no external binaries, and no separate specification language.

The checker provides three primitives:

- **`checkModel(model)`**: Exhaustive breadth-first state-space search for safety invariants (guaranteed shortest counterexample trace) plus iterative Tarjan strongly-connected-component (SCC) liveness checking under weak fairness (`WF_vars(Next)`).
- **`extractTransitionCoveringTraces(graph, isTerminal?)`**: Multi-source reverse-BFS extractor that covers **100% of reachable non-stuttering transitions** (extending each trace to a terminal state whenever one is reachable, or ending at the target edge otherwise; returns `[]` when a graph has no non-stuttering edges).
- **`canonicalFingerprint(value)`**: Deterministic canonical serialization for plain objects, arrays, `Date`, `RegExp`, `Map`, and `Set` (rejecting unsupported class instances and symbol-keyed objects).

Reference implementations:

- `packages/fetch-router/src/lib/router-abort-model.test.ts` (middleware pipeline & cooperative aborts)
- `packages/session/src/lib/session-model.test.ts` (multi-request session rotation, flash & persistence)
- `packages/data-table/src/lib/database-transaction-model.test.ts` (nested SQL LIFO savepoints & cleanup errors)
- `packages/component/src/test/frame-reload-model.test.browser.ts` (browser frame reload lifecycle, re-entrancy & disposal)
- `packages/component/src/test/navigation-model.test.browser.ts` (Navigation API interception, redirects, history replacement & abort lifecycles)
- `packages/node-fetch-server/src/lib/server-lifecycle-model.test.ts` (HTTP request/response stream lifecycle, backpressure, aborts & `serve()` shutdown)

## When to Use

Good candidates are stateful protocols with overlapping async work, cancellation, re-entrancy, or shared mutable state across actors:

- Middleware/abort pipelines (`packages/fetch-router`)
- Session lifecycle, rotation, flash, and concurrent persistence (`packages/session`, `packages/session-middleware`, storage adapters)
- Transactions, nested savepoints, pool teardown, and migration locks (`packages/data-table` + drivers)
- Frame reload/navigation transitions and reconciliation barriers (`packages/component`)
- Nested overlays, focus scopes, timers, and interruptible animations (`packages/ui`)
- Stream backpressure, abort propagation, and chunk-boundary scanners (`packages/node-fetch-server`, `packages/multipart-parser`)

Skip formal model checking for stateless helpers, straightforward CRUD/happy-path tests, or protocols that require strong per-action fairness, SMT/unbounded proofs, or millions of states. Keep `scripts/utils/model-checker.ts` intentionally compact and self-contained—do not expand it into a custom DSL or general LTL engine. If an RFC genuinely outgrows in-memory explicit-state BFS (~200k states), use an external model checker (such as TLC) ad-hoc for design exploration without adding a JVM dependency to the repo.

## File Placement

- **Checker implementation and unit tests**: `scripts/utils/model-checker.ts` and `scripts/utils/model-checker.test.ts` (owned by the private `remix-the-scripts` workspace).
- **Package models and replay tests**: Place directly next to the code and existing tests as `packages/<package>/src/lib/<feature>-model.test.ts`.
  - Import the checker via relative path (e.g. `../../../../scripts/utils/model-checker.ts`).
  - Keeping models in `*.test.ts` automatically excludes them from `dist/` (`tsconfig.build.json`) and published tarballs (`!src/**/*.test.ts` in `package.json`), avoids workspace dependency cycles, and ensures `pnpm test` and `pnpm run test:changed` run them automatically.

## Workflow

### 1. Choose Minimal Finite Bounds

Pick the smallest bounds that still exercise every distinct concurrency and nesting pattern:

- 2 concurrent requests or clients (not 5)
- 2 middleware/overlay layers + 1 terminal handler (not 4)
- 1–2 keys/resources with small monotonic integer IDs (`1, 2, ...`), never random UUIDs or timestamps

Target **1,000–50,000 distinct states** so `checkModel()` finishes in milliseconds inside `pnpm test`.

### 2. Write the State Machine (`Model<state, action>`)

```ts
import {
  checkModel,
  extractTransitionCoveringTraces,
} from '../../../../scripts/utils/model-checker.ts'
import type { Model, Transition } from '../../../../scripts/utils/model-checker.ts'

const model: Model<MyState, MyAction> = {
  init() {
    // Or use `initStates()` when a model starts from multiple initial states
    return {
      /* plain immutable state */
    }
  },
  next(state) {
    let transitions: Array<Transition<MyState, MyAction>> = []
    // Push every enabled nondeterministic transition without mutating `state`
    return transitions
  },
  invariants: {
    // Safety properties checked on every reachable state ([]P)
  },
  liveness: {
    // Weak-fairness temporal properties (<>P or P ~> Q)
    eventuallyDone: {
      kind: 'eventually',
      predicate: (state) => state.done,
    },
    startedLeadsToDone: {
      kind: 'leadsTo',
      when: (state) => state.started,
      eventually: (state) => state.done,
    },
  },
}
```

Rules for clean models:

- **Never mutate `state` in `next(state)`**: Always return fresh objects/arrays/maps. Mutating shared state corrupts the BFS graph.
- **Bound repeatable no-progress actions**: Optional actions like retrying an error or calling `next()` a second time must be bounded (e.g. at most once per actor), or they form an infinite non-progressing cycle that legitimately violates liveness.
- **Canonicalize unordered collections**: Sort arrays representing sets (or use `Set`, which `canonicalFingerprint` sorts automatically) so equivalent states deduplicate instead of inflating the state space.

### 3. Write Non-Vacuous Invariants and Liveness Properties

- Express **safety invariants** over real tracked state (entry counts, resource statuses like `'live' | 'cancelled' | 'returned'`, mutual exclusion, active-layer flags)—never tautological ghost flags that transitions cannot falsify.
- Use **liveness (`eventually` / `leadsTo`)** to catch deadlocks, wedged UI states, hung drain waits, and stalled lock queues. Under `WF_vars(Next)`, `checkModel()` flags both:
  1. Deadlock/stutter traps (reachable non-target states with no non-stuttering outgoing edge), and
  2. Multi-state livelock cycles (`|SCC| >= 2` entirely outside the target predicate).

### 4. Replay 100% of Transitions Against Real Code (MBT)

A verified model only proves the _design_—prevent spec drift by replaying traces directly against the real TypeScript implementation:

1. Call `let traces = extractTransitionCoveringTraces(result.graph)` to get a deterministic set of complete traces covering every reachable non-stuttering transition.
2. Drive the real implementation step-by-step inside a single `it()` test (never generate `it()` blocks in a loop inside `describe()`).
3. Synchronize every async boundary deterministically with `Promise.withResolvers()` gates—never use `setTimeout`, sleeps, or tick flushes (see the `write-tests` skill).
4. Assert after transitions and at completion that real observable outcomes (return values, error reasons, call counts, stream cancellations, stored records) match the model state.

### 5. Handling Counterexamples

When `checkModel()` reports a violation:

- **Safety violation**: `violation.trace` is guaranteed to be a shortest path from `init` to the failing state.
- **Liveness violation**: `violation.stem` leads from `init` to a trap state or cycle, and `violation.cycle` is the repeating deadlock state or livelock loop.
- Always reproduce the counterexample against the real implementation first to distinguish a **model bug** from a **real implementation bug**.
- If it is a real bug in scope, fix the implementation and keep the invariant enabled. If documenting an existing boundary or deferred edge case, keep a focused test reproducing the counterexample so the behavior stays explicit.

## Validation

Run these commands after adding or changing a model or `model-checker.ts`:

```sh
pnpm --filter remix-the-scripts run test --quiet
pnpm --filter remix-the-scripts run typecheck
pnpm --filter @remix-run/<package> run test --quiet
pnpm --filter @remix-run/<package> run typecheck
pnpm --filter @remix-run/<package> run build
pnpm run lint
pnpm run format:check
```

## Checklist

- Does `checkModel()` complete quickly (ideally <100ms, well below `maxStates`)?
- Are all safety invariants non-vacuous and checked over real state variables?
- Did you check at least one liveness property (`eventually` or `leadsTo`) for deadlock/wedge freedom?
- Does the MBT test replay `extractTransitionCoveringTraces(result.graph)` against the real code using deterministic `Promise.withResolvers()` gates (no timers/sleeps)?
- Are all `it()` tests static (looping over traces inside `it()`, not generating `it()` in a loop)?
- Does `pnpm --filter @remix-run/<package> run build` succeed without pulling `scripts/utils/model-checker.ts` into `dist/`?
