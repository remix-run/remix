import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  canonicalFingerprint,
  checkModel,
  extractTransitionCoveringTraces,
} from './model-checker.ts'
import type { Model } from './model-checker.ts'

describe('model-checker', () => {
  it('finds the shortest counterexample trace for a safety violation via BFS', () => {
    let model: Model<{ count: number }, 'inc' | 'jump'> = {
      init: () => ({ count: 0 }),
      next: (s) => {
        if (s.count >= 4) return []
        return [
          { action: 'inc', next: { count: s.count + 1 } },
          { action: 'jump', next: { count: Math.min(4, s.count + 2) } },
        ]
      },
      invariants: {
        belowFour: (s) => s.count < 4,
      },
    }

    let result = checkModel(model)
    assert.equal(result.ok, false)
    assert.equal(result.violation?.kind, 'safety')
    if (result.violation?.kind !== 'safety') return

    assert.equal(result.violation.property, 'belowFour')
    // Shortest path is 0 --jump--> 2 --jump--> 4 (2 transitions, 3 states)
    assert.deepEqual(
      result.violation.trace.map((step) => ({ action: step.action, count: step.state.count })),
      [
        { action: undefined, count: 0 },
        { action: 'jump', count: 2 },
        { action: 'jump', count: 4 },
      ],
    )
  })

  it('detects deadlock liveness violations when a non-target state has no progress edge', () => {
    // Models the menu.tsx bug pattern: 'selecting' can wedge permanently on 'abort'
    type State = 'idle' | 'selecting' | 'wedged'
    let model: Model<State, 'start' | 'finish' | 'abort'> = {
      init: () => 'idle',
      next: (s) => {
        if (s === 'idle') return [{ action: 'start', next: 'selecting' }]
        if (s === 'selecting') {
          return [
            { action: 'finish', next: 'idle' },
            { action: 'abort', next: 'wedged' },
          ]
        }
        return []
      },
      liveness: {
        returnsToIdle: {
          kind: 'leadsTo',
          when: (s) => s === 'selecting',
          eventually: (s) => s === 'idle',
        },
      },
    }

    let result = checkModel(model)
    assert.equal(result.ok, false)
    assert.equal(result.violation?.kind, 'liveness')
    if (result.violation?.kind !== 'liveness') return

    assert.equal(result.violation.property, 'returnsToIdle')
    assert.deepEqual(
      result.violation.stem.map((step) => step.state),
      ['idle', 'selecting', 'wedged'],
    )
    assert.deepEqual(
      result.violation.cycle.map((step) => step.state),
      ['wedged'],
    )
  })

  it('detects multi-state livelock cycles in non-target SCCs', () => {
    type State = 'start' | 'ping' | 'pong' | 'done'
    let model: Model<State, 'go' | 'bounce' | 'complete'> = {
      init: () => 'start',
      next: (s) => {
        if (s === 'start') return [{ action: 'go', next: 'ping' }]
        if (s === 'ping') {
          return [
            { action: 'bounce', next: 'pong' },
            { action: 'complete', next: 'done' },
          ]
        }
        if (s === 'pong') return [{ action: 'bounce', next: 'ping' }]
        return [{ action: 'complete', next: 'done' }]
      },
      liveness: {
        eventuallyDone: {
          kind: 'eventually',
          predicate: (s) => s === 'done',
        },
      },
    }

    let result = checkModel(model)
    assert.equal(result.ok, false)
    assert.equal(result.violation?.kind, 'liveness')
    if (result.violation?.kind !== 'liveness') return

    assert.equal(result.violation.property, 'eventuallyDone')
    assert.equal(result.violation.cycle.length, 2)
    assert.deepEqual(result.violation.cycle.map((step) => step.state).sort(), ['ping', 'pong'])
  })

  it('respects weak fairness by ignoring unfair self-loops when progress is enabled', () => {
    type State = 'pending' | 'done'
    let model: Model<State, 'stutter' | 'finish'> = {
      init: () => 'pending',
      next: (s) => {
        if (s === 'pending') {
          return [
            { action: 'stutter', next: 'pending' },
            { action: 'finish', next: 'done' },
          ]
        }
        return [{ action: 'stutter', next: 'done' }]
      },
      liveness: {
        eventuallyDone: {
          kind: 'eventually',
          predicate: (s) => s === 'done',
        },
      },
    }

    let result = checkModel(model)
    assert.equal(result.ok, true)
  })

  it('extracts traces that achieve 100% non-stuttering edge coverage', () => {
    type State = 'a' | 'b' | 'c' | 'end'
    let model: Model<State, string> = {
      init: () => 'a',
      next: (s) => {
        if (s === 'a') {
          return [
            { action: 'to_b', next: 'b' },
            { action: 'to_c', next: 'c' },
          ]
        }
        if (s === 'b') {
          return [
            { action: 'b_to_c', next: 'c' },
            { action: 'b_end', next: 'end' },
          ]
        }
        if (s === 'c') return [{ action: 'c_end', next: 'end' }]
        return [{ action: 'done', next: 'end' }]
      },
    }

    let result = checkModel(model)
    assert.equal(result.ok, true)

    let traces = extractTransitionCoveringTraces(result.graph)
    let coveredPairs = new Set<string>()
    for (let trace of traces) {
      assert.equal(trace[0].state, 'a')
      assert.equal(trace[trace.length - 1].state, 'end')
      for (let i = 1; i < trace.length; i++) {
        coveredPairs.add(`${trace[i - 1].state}:${trace[i].action}:${trace[i].state}`)
      }
    }

    // Verify every single non-stuttering edge in the graph was covered
    let expectedPairs = new Set<string>()
    for (let u = 0; u < result.graph.states.length; u++) {
      for (let edge of result.graph.edges[u]) {
        if (edge.to === u) continue
        expectedPairs.add(
          `${result.graph.states[u]}:${edge.action}:${result.graph.states[edge.to]}`,
        )
      }
    }
    assert.deepEqual(Array.from(coveredPairs).sort(), Array.from(expectedPairs).sort())
  })

  it('produces canonical fingerprints and rejects unsupported objects or symbol keys', () => {
    assert.equal(canonicalFingerprint(null), 'null')
    assert.equal(canonicalFingerprint(undefined), 'undefined')
    assert.equal(canonicalFingerprint(true), 'true')
    assert.equal(canonicalFingerprint(42), '42')
    assert.equal(canonicalFingerprint(Number.NaN), 'NaN')
    assert.equal(canonicalFingerprint(10n), '10n')
    assert.equal(canonicalFingerprint('hi'), '"hi"')
    assert.equal(canonicalFingerprint({ b: 2, a: 1 }), canonicalFingerprint({ a: 1, b: 2 }))
    assert.equal(
      canonicalFingerprint(new Set(['b', 'a'])),
      canonicalFingerprint(new Set(['a', 'b'])),
    )
    assert.equal(
      canonicalFingerprint(
        new Map([
          ['b', 2],
          ['a', 1],
        ]),
      ),
      canonicalFingerprint(
        new Map([
          ['a', 1],
          ['b', 2],
        ]),
      ),
    )
    assert.notEqual(canonicalFingerprint(new Date(1000)), canonicalFingerprint(new Date(2000)))
    assert.notEqual(canonicalFingerprint(/foo/g), canonicalFingerprint(/bar/i))
    // Sparse arrays must not collide with empty arrays
    assert.notEqual(canonicalFingerprint(new Array(1)), canonicalFingerprint([]))
    assert.notEqual(canonicalFingerprint(new Array(1)), canonicalFingerprint([undefined]))

    assert.throws(() => canonicalFingerprint(new URL('https://remix.run')), TypeError)
    assert.throws(() => canonicalFingerprint(new Error('boom')), TypeError)
    assert.throws(() => canonicalFingerprint(new Uint8Array([1, 2])), TypeError)
    assert.throws(() => canonicalFingerprint({ [Symbol('k')]: 1 }), TypeError)
  })

  it('supports iterable state types in init() without unpacking and multi-init via initStates()', () => {
    let arrayModel: Model<number[], 'push'> = {
      init: () => [],
      next: (s) => (s.length < 2 ? [{ action: 'push', next: [...s, s.length] }] : []),
      invariants: { maxLen: (s) => s.length <= 2 },
    }
    let arrayResult = checkModel(arrayModel)
    assert.equal(arrayResult.ok, true)
    assert.equal(arrayResult.stats.distinctStates, 3)

    let multiInitResult = checkModel<number, 'inc'>({
      initStates: () => [0, 10],
      next: (s) => (s === 0 || s === 10 ? [{ action: 'inc', next: s + 1 }] : []),
      invariants: { belowTwenty: (s) => s < 20 },
    })
    assert.equal(multiInitResult.ok, true)
    assert.equal(multiInitResult.stats.distinctStates, 4)
    assert.deepEqual(multiInitResult.graph.initialIds, [0, 1])

    assert.throws(
      () =>
        checkModel<number, never>({
          initStates: () => [],
          next: () => [],
        }),
      /at least one initial state/,
    )
  })

  it('enforces maxStates across initial and explored states and checks depth-0 invariants', () => {
    let initLimit = checkModel<number, never>({
      initStates: () => [1, 2, 3],
      next: () => [],
      maxStates: 2,
    })
    assert.equal(initLimit.ok, false)
    assert.equal(initLimit.violation?.kind, 'state_limit_exceeded')
    assert.equal(initLimit.stats.distinctStates, 2)

    let exploreLimit = checkModel<number, 'inc'>({
      init: () => 0,
      next: (s) => [{ action: 'inc', next: s + 1 }],
      maxStates: 2,
    })
    assert.equal(exploreLimit.ok, false)
    assert.equal(exploreLimit.violation?.kind, 'state_limit_exceeded')
    assert.equal(exploreLimit.stats.distinctStates, 2)

    let depthZero = checkModel<number, never>({
      init: () => -1,
      next: () => [],
      invariants: { nonNegative: (s) => s >= 0 },
    })
    assert.equal(depthZero.ok, false)
    assert.equal(depthZero.violation?.kind, 'safety')
    if (depthZero.violation?.kind !== 'safety') return
    assert.equal(depthZero.violation.trace.length, 1)

    assert.throws(
      () => checkModel<number, never>({ init: () => 0, next: () => [], maxStates: 0 }),
      RangeError,
    )
  })

  it('handles NaN states/actions, passing leadsTo, self-loop traps, and custom isTerminal', () => {
    // NaN state in liveness trap must not corrupt trapId lookup
    let nanLiveness = checkModel<number, number>({
      init: () => 0,
      next: () => [{ action: Number.NaN, next: Number.NaN }],
      liveness: {
        eventuallyOne: {
          kind: 'eventually',
          predicate: (s) => s === 1,
        },
      },
    })
    assert.equal(nanLiveness.ok, false)
    assert.equal(nanLiveness.violation?.kind, 'liveness')
    if (nanLiveness.violation?.kind !== 'liveness') return
    assert.equal(nanLiveness.violation.cycle.length, 1)
    assert.ok(Number.isNaN(nanLiveness.violation.cycle[0].state))
    assert.ok(Number.isNaN(nanLiveness.violation.cycle[0].action))

    // Passing leadsTo + custom isTerminal + NaN action coverage
    let cyclic = checkModel<'a' | 'b' | 'c', number>({
      init: () => 'a',
      next: (s) => {
        if (s === 'a') return [{ action: Number.NaN, next: 'b' }]
        if (s === 'b') {
          return [
            { action: 1, next: 'c' },
            { action: 2, next: 'a' },
          ]
        }
        return []
      },
      liveness: {
        bLeadsToCOrA: {
          kind: 'leadsTo',
          when: (s) => s === 'b',
          eventually: (s) => s === 'c' || s === 'a',
        },
      },
    })
    assert.equal(cyclic.ok, true)
    let traces = extractTransitionCoveringTraces(cyclic.graph, (s) => s === 'c')
    let covered = new Set<string>()
    for (let trace of traces) {
      assert.equal(trace[trace.length - 1].state, 'c')
      for (let i = 1; i < trace.length; i++) {
        covered.add(`${trace[i - 1].state}:${String(trace[i].action)}:${trace[i].state}`)
      }
    }
    assert.deepEqual(Array.from(covered).sort(), ['a:NaN:b', 'b:1:c', 'b:2:a'])
  })
})
