import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { checkModel, extractTransitionCoveringTraces } from './model-checker.ts'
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
    let seenActions = new Set<string>()
    for (let trace of traces) {
      assert.equal(trace[0].state, 'a')
      assert.equal(trace[trace.length - 1].state, 'end')
      for (let step of trace.slice(1)) {
        if (step.action) seenActions.add(step.action)
      }
    }

    assert.deepEqual(Array.from(seenActions).sort(), ['b_end', 'b_to_c', 'c_end', 'to_b', 'to_c'])
  })
})
