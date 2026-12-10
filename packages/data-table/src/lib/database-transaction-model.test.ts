import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  checkModel,
  extractTransitionCoveringTraces,
} from '../../../../scripts/utils/model-checker.ts'
import type { Model, TraceStep, Transition } from '../../../../scripts/utils/model-checker.ts'
import { Database } from './database.ts'
import type { DatabaseDriver, TransactionToken } from './driver.ts'
import { sql } from './sql.ts'

// Formal models of Database.transaction() outer transactions, nested SQL LIFO
// savepoints, rollback/release cleanup error aggregation, and concurrent sibling
// nested transactions (packages/data-table/src/lib/database.ts).

type TxOutcome = 'pending' | 'committed' | 'error' | 'aggregate_error'

interface SavepointEntry {
  name: string
  snapshotLen: number
}

interface NestedTxState {
  phase: 'idle' | 'active' | 'finished'
  /** Current nesting depth: 0 = outer tx, 1 = first savepoint, 2 = second savepoint. */
  depth: number
  /** Next savepoint index matching Database's `#savepointCounter`. */
  nextSavepoint: number
  /** Active SQL savepoint stack (strictly LIFO in Postgres, MySQL, and SQLite). */
  savepointStack: ReadonlyArray<SavepointEntry>
  /** Uncommitted writes in the active transaction. */
  workingWrites: ReadonlyArray<string>
  /** Writes durably committed to the database. */
  committedWrites: ReadonlyArray<string>
  /** Remaining nested enters allowed in this run (bounds the finite state space). */
  entersLeft: number
  /** Whether a write has already occurred at the current depth (keeps state space compact). */
  wroteAtDepth: readonly [boolean, boolean, boolean]
  /** Outcome of the outer `db.transaction()` call. */
  outerOutcome: TxOutcome
  /** Ghost invariant flag: true if any savepoint op targeted a non-top or missing savepoint. */
  lifoViolation: boolean
  /** Ghost invariant flag: true if a cleanup failure after a callback error did not yield AggregateError. */
  missingAggregateError: boolean
}

type NestedTxAction =
  | { type: 'beginOuter' }
  | { type: 'write'; tag: string }
  | { type: 'enterNested' }
  | { type: 'commitNested' }
  | { type: 'failNested'; rollbackFails: boolean; releaseFails: boolean; caughtByParent: boolean }
  | { type: 'commitOuter' }
  | { type: 'failOuter'; rollbackFails: boolean }

function setBool3(
  tuple: readonly [boolean, boolean, boolean],
  index: number,
  value: boolean,
): readonly [boolean, boolean, boolean] {
  let copy: [boolean, boolean, boolean] = [tuple[0], tuple[1], tuple[2]]
  copy[index] = value
  return copy
}

// --- Model 1: Sequential outer + nested savepoints with cleanup fault injection ---

const nestedTransactionModel: Model<NestedTxState, NestedTxAction> = {
  init(): NestedTxState {
    return {
      phase: 'idle',
      depth: 0,
      nextSavepoint: 0,
      savepointStack: [],
      workingWrites: [],
      committedWrites: [],
      entersLeft: 3,
      wroteAtDepth: [false, false, false],
      outerOutcome: 'pending',
      lifoViolation: false,
      missingAggregateError: false,
    }
  },

  next(state): Array<Transition<NestedTxState, NestedTxAction>> {
    let transitions: Array<Transition<NestedTxState, NestedTxAction>> = []

    if (state.phase === 'idle') {
      transitions.push({
        action: { type: 'beginOuter' },
        next: { ...state, phase: 'active', depth: 0 },
      })
      return transitions
    }

    if (state.phase !== 'active') return transitions

    // Write once per depth to verify savepoint rollback & commit data visibility
    if (!state.wroteAtDepth[state.depth]) {
      let tag = `d${state.depth}_s${state.nextSavepoint}`
      transitions.push({
        action: { type: 'write', tag },
        next: {
          ...state,
          workingWrites: [...state.workingWrites, tag],
          wroteAtDepth: setBool3(state.wroteAtDepth, state.depth, true),
        },
      })
    }

    // Enter a nested savepoint transaction (up to depth 2, bounded by entersLeft)
    if (state.depth < 2 && state.entersLeft > 0) {
      let spName = `sp_${state.nextSavepoint}`
      transitions.push({
        action: { type: 'enterNested' },
        next: {
          ...state,
          depth: state.depth + 1,
          nextSavepoint: state.nextSavepoint + 1,
          entersLeft: state.entersLeft - 1,
          savepointStack: [
            ...state.savepointStack,
            { name: spName, snapshotLen: state.workingWrites.length },
          ],
          wroteAtDepth: setBool3(state.wroteAtDepth, state.depth + 1, false),
        },
      })
    }

    if (state.depth > 0) {
      let top = state.savepointStack[state.savepointStack.length - 1]
      let expectedName = top?.name
      let nextStack = state.savepointStack.slice(0, -1)

      // Nested callback resolves -> releaseSavepoint(top)
      transitions.push({
        action: { type: 'commitNested' },
        next: {
          ...state,
          depth: state.depth - 1,
          savepointStack: nextStack,
          lifoViolation: state.lifoViolation || expectedName === undefined,
        },
      })

      // Nested callback throws -> rollbackToSavepoint + releaseSavepoint, optionally caught by parent
      for (let rollbackFails of [false, true]) {
        for (let releaseFails of [false, true]) {
          // Only test uncaught propagation when rollback/release succeeds or on depth 1 to keep model crisp
          let catchOptions = rollbackFails || releaseFails ? [true] : [true, false]
          for (let caughtByParent of catchOptions) {
            let nextWorking = rollbackFails
              ? state.workingWrites
              : state.workingWrites.slice(0, top.snapshotLen)
            let cleanupFailed = rollbackFails || releaseFails

            if (caughtByParent) {
              // Parent catches the inner error (Error or AggregateError) and stays active
              transitions.push({
                action: {
                  type: 'failNested',
                  rollbackFails,
                  releaseFails,
                  caughtByParent: true,
                },
                next: {
                  ...state,
                  depth: state.depth - 1,
                  savepointStack: nextStack,
                  workingWrites: nextWorking,
                },
              })
            } else if (state.depth === 1) {
              // Inner error propagates out of outer callback -> outer rolls back cleanly
              transitions.push({
                action: {
                  type: 'failNested',
                  rollbackFails,
                  releaseFails,
                  caughtByParent: false,
                },
                next: {
                  ...state,
                  phase: 'finished',
                  depth: 0,
                  savepointStack: [],
                  workingWrites: [],
                  outerOutcome: cleanupFailed ? 'aggregate_error' : 'error',
                },
              })
            }
          }
        }
      }
    } else {
      // Outer callback resolves -> commitTransaction
      transitions.push({
        action: { type: 'commitOuter' },
        next: {
          ...state,
          phase: 'finished',
          committedWrites: state.workingWrites,
          workingWrites: [],
          outerOutcome: 'committed',
        },
      })

      // Outer callback throws -> rollbackTransaction (succeeds or fails -> AggregateError)
      for (let rollbackFails of [false, true]) {
        let outcome: TxOutcome = rollbackFails ? 'aggregate_error' : 'error'
        transitions.push({
          action: { type: 'failOuter', rollbackFails },
          next: {
            ...state,
            phase: 'finished',
            workingWrites: [],
            outerOutcome: outcome,
            missingAggregateError:
              state.missingAggregateError || (rollbackFails && outcome !== 'aggregate_error'),
          },
        })
      }
    }

    return transitions
  },

  invariants: {
    lifoSavepointDiscipline: (state) => !state.lifoViolation,

    savepointDepthMatchesNesting: (state) =>
      state.phase !== 'active' || state.savepointStack.length === state.depth,

    noOrphanSavepointsOnFinish: (state) =>
      state.phase !== 'finished' || state.savepointStack.length === 0,

    rolledBackLeavesDbUnchanged: (state) =>
      state.outerOutcome === 'committed' || state.committedWrites.length === 0,

    aggregateErrorPreservesCleanupFailures: (state) => !state.missingAggregateError,
  },

  liveness: {
    eventuallyTransactionCloses: {
      kind: 'leadsTo',
      when: (state) => state.phase === 'active',
      eventually: (state) =>
        state.phase === 'finished' &&
        state.outerOutcome !== 'pending' &&
        state.savepointStack.length === 0,
    },
  },
}

// --- Model 2: Concurrent sibling nested transactions sharing one outer transaction ---

type ChildPhase = 'idle' | 'open' | 'committed' | 'rolled_back' | 'failed_missing_sp'

interface ChildState {
  phase: ChildPhase
  savepoint: string | null
  wrote: boolean
}

interface ConcurrentSavepointState {
  nextSavepoint: number
  savepointStack: ReadonlyArray<SavepointEntry>
  workingWrites: ReadonlyArray<string>
  children: readonly [ChildState, ChildState]
  /** Set when RELEASE or ROLLBACK TO fails because a sibling popped our savepoint. */
  missingSavepointError: boolean
  /** Set when a sibling's rollback silently erased a write from an already-committed child. */
  lostCommittedChildWrite: boolean
}

type ConcurrentSavepointAction =
  | { type: 'enter'; child: 0 | 1 }
  | { type: 'write'; child: 0 | 1 }
  | { type: 'commit'; child: 0 | 1 }
  | { type: 'fail'; child: 0 | 1 }

function setChild(
  children: readonly [ChildState, ChildState],
  idx: 0 | 1,
  child: ChildState,
): readonly [ChildState, ChildState] {
  return idx === 0 ? [child, children[1]] : [children[0], child]
}

const concurrentSavepointModel: Model<ConcurrentSavepointState, ConcurrentSavepointAction> = {
  init(): ConcurrentSavepointState {
    return {
      nextSavepoint: 0,
      savepointStack: [],
      workingWrites: [],
      children: [
        { phase: 'idle', savepoint: null, wrote: false },
        { phase: 'idle', savepoint: null, wrote: false },
      ],
      missingSavepointError: false,
      lostCommittedChildWrite: false,
    }
  },

  next(state): Array<Transition<ConcurrentSavepointState, ConcurrentSavepointAction>> {
    let transitions: Array<Transition<ConcurrentSavepointState, ConcurrentSavepointAction>> = []

    for (let idx of [0, 1] as const) {
      let child = state.children[idx]
      let sibling = state.children[idx === 0 ? 1 : 0]

      if (child.phase === 'idle') {
        let spName = `sp_${state.nextSavepoint}`
        transitions.push({
          action: { type: 'enter', child: idx },
          next: {
            ...state,
            nextSavepoint: state.nextSavepoint + 1,
            savepointStack: [
              ...state.savepointStack,
              { name: spName, snapshotLen: state.workingWrites.length },
            ],
            children: setChild(state.children, idx, {
              phase: 'open',
              savepoint: spName,
              wrote: false,
            }),
          },
        })
        continue
      }

      if (child.phase === 'open') {
        if (!child.wrote) {
          transitions.push({
            action: { type: 'write', child: idx },
            next: {
              ...state,
              workingWrites: [...state.workingWrites, `w${idx}`],
              children: setChild(state.children, idx, { ...child, wrote: true }),
            },
          })
        }

        let spIndex = state.savepointStack.findIndex((entry) => entry.name === child.savepoint)

        // Child resolves -> RELEASE SAVEPOINT sp_i (in SQL, pops sp_i and everything above it)
        if (spIndex === -1) {
          transitions.push({
            action: { type: 'commit', child: idx },
            next: {
              ...state,
              missingSavepointError: true,
              children: setChild(state.children, idx, { ...child, phase: 'failed_missing_sp' }),
            },
          })
        } else {
          transitions.push({
            action: { type: 'commit', child: idx },
            next: {
              ...state,
              savepointStack: state.savepointStack.slice(0, spIndex),
              children: setChild(state.children, idx, { ...child, phase: 'committed' }),
            },
          })
        }

        // Child throws -> ROLLBACK TO SAVEPOINT sp_i + RELEASE SAVEPOINT sp_i
        if (spIndex === -1) {
          transitions.push({
            action: { type: 'fail', child: idx },
            next: {
              ...state,
              missingSavepointError: true,
              children: setChild(state.children, idx, { ...child, phase: 'failed_missing_sp' }),
            },
          })
        } else {
          let rolledWrites = state.workingWrites.slice(0, state.savepointStack[spIndex].snapshotLen)
          let siblingTag = `w${idx === 0 ? 1 : 0}`
          let wipedSibling =
            sibling.phase === 'committed' && sibling.wrote && !rolledWrites.includes(siblingTag)
          transitions.push({
            action: { type: 'fail', child: idx },
            next: {
              ...state,
              savepointStack: state.savepointStack.slice(0, spIndex),
              workingWrites: rolledWrites,
              lostCommittedChildWrite: state.lostCommittedChildWrite || wipedSibling,
              children: setChild(state.children, idx, { ...child, phase: 'rolled_back' }),
            },
          })
        }
      }
    }

    return transitions
  },
}

// --- Faithful in-memory SQL driver enforcing SQL LIFO savepoint semantics ---

const CALLBACK_ERROR = new Error('Callback failed')
const ROLLBACK_ERROR = new Error('Rollback failed')
const RELEASE_ERROR = new Error('Release savepoint failed')

interface SqlLifoDriverHarness {
  driver: DatabaseDriver<'test-sql'>
  committedWrites: string[]
  getActiveSavepoints(): string[]
  failNextRollback(): void
  failNextSavepointRollback(): void
  failNextSavepointRelease(): void
}

function createSqlLifoDriver(): SqlLifoDriverHarness {
  let tokenCounter = 0
  let openToken: TransactionToken | null = null
  let savepoints: SavepointEntry[] = []
  let workingWrites: string[] = []
  let committedWrites: string[] = []

  let nextRollbackFails = false
  let nextSpRollbackFails = false
  let nextSpReleaseFails = false

  let driver: DatabaseDriver<'test-sql'> = {
    dialect: 'test-sql',
    capabilities: {
      returning: false,
      savepoints: true,
      upsert: false,
      transactionalDdl: true,
      migrationLock: false,
    },

    async execute(request) {
      if (request.operation.kind === 'raw') {
        let tag = String(request.operation.sql.values[0] ?? request.operation.sql.text)
        if (request.transaction) {
          assert.equal(request.transaction.id, openToken?.id, 'write used unknown tx token')
          workingWrites.push(tag)
        } else {
          committedWrites.push(tag)
        }
      }
      return { affectedRows: 1 }
    },

    async executeScript() {},

    async beginTransaction() {
      if (openToken !== null) throw new Error('Transaction already open on connection')
      openToken = { id: `tx_${++tokenCounter}` }
      savepoints = []
      workingWrites = []
      return openToken
    },

    async commitTransaction(token) {
      if (openToken?.id !== token.id) throw new Error(`Unknown transaction ${token.id}`)
      committedWrites.push(...workingWrites)
      workingWrites = []
      savepoints = []
      openToken = null
    },

    async rollbackTransaction(token) {
      if (openToken?.id !== token.id) throw new Error(`Unknown transaction ${token.id}`)
      workingWrites = []
      savepoints = []
      openToken = null
      if (nextRollbackFails) {
        nextRollbackFails = false
        throw ROLLBACK_ERROR
      }
    },

    async createSavepoint(token, name) {
      if (openToken?.id !== token.id) throw new Error(`Unknown transaction ${token.id}`)
      savepoints.push({ name, snapshotLen: workingWrites.length })
    },

    async rollbackToSavepoint(token, name) {
      if (openToken?.id !== token.id) throw new Error(`Unknown transaction ${token.id}`)
      let idx = savepoints.findIndex((sp) => sp.name === name)
      if (idx === -1) throw new Error(`Savepoint ${name} does not exist`)
      if (nextSpRollbackFails) {
        nextSpRollbackFails = false
        throw ROLLBACK_ERROR
      }
      // Real SQL semantics: rolling back to sp_k pops all inner savepoints above sp_k
      workingWrites = workingWrites.slice(0, savepoints[idx].snapshotLen)
      savepoints = savepoints.slice(0, idx + 1)
    },

    async releaseSavepoint(token, name) {
      if (openToken?.id !== token.id) throw new Error(`Unknown transaction ${token.id}`)
      let idx = savepoints.findIndex((sp) => sp.name === name)
      if (idx === -1) throw new Error(`Savepoint ${name} does not exist`)
      // Real SQL semantics: releasing sp_k pops sp_k and all inner savepoints above it
      savepoints = savepoints.slice(0, idx)
      if (nextSpReleaseFails) {
        nextSpReleaseFails = false
        throw RELEASE_ERROR
      }
    },

    async hasTable() {
      return false
    },

    async hasColumn() {
      return false
    },

    async wipe() {
      committedWrites.length = 0
    },

    close() {},
  }

  return {
    driver,
    committedWrites,
    getActiveSavepoints: () => savepoints.map((sp) => sp.name),
    failNextRollback() {
      nextRollbackFails = true
    },
    failNextSavepointRollback() {
      nextSpRollbackFails = true
    },
    failNextSavepointRelease() {
      nextSpReleaseFails = true
    },
  }
}

// --- Deterministic replay driver against real createDatabase(driver) ---

async function replayNestedTxTrace(
  trace: Array<TraceStep<NestedTxState, NestedTxAction>>,
  traceIndex: number,
): Promise<void> {
  let harness = createSqlLifoDriver()
  let db = new Database(harness.driver)

  // Step through the trace actions recursively inside real `db.transaction()` callbacks
  let actions = trace.slice(1).map((step) => step.action!)
  let finalState = trace[trace.length - 1].state
  let cursor = 0

  async function runScope(tx: Database<'test-sql'>): Promise<void> {
    while (cursor < actions.length) {
      let action = actions[cursor++]
      if (action.type === 'write') {
        await tx.exec(sql`insert ${action.tag}`)
        continue
      }

      if (action.type === 'enterNested') {
        let caught: unknown = undefined
        let expectCaughtByParent = false
        let expectCleanupFailure = false
        try {
          await tx.transaction(async (inner) => {
            while (cursor < actions.length) {
              let innerAction = actions[cursor]
              if (innerAction.type === 'commitNested') {
                cursor++
                return
              }
              if (innerAction.type === 'failNested') {
                cursor++
                expectCaughtByParent = innerAction.caughtByParent
                expectCleanupFailure = innerAction.rollbackFails || innerAction.releaseFails
                if (innerAction.rollbackFails) harness.failNextSavepointRollback()
                if (innerAction.releaseFails) harness.failNextSavepointRelease()
                throw CALLBACK_ERROR
              }
              await runScope(inner)
            }
          })
        } catch (error) {
          caught = error
          if (expectCleanupFailure) {
            assert.ok(
              error instanceof AggregateError,
              `trace #${traceIndex}: expected AggregateError on nested cleanup failure`,
            )
          } else {
            assert.equal(error, CALLBACK_ERROR, `trace #${traceIndex}: expected CALLBACK_ERROR`)
          }
          if (!expectCaughtByParent) throw error
        }
        if (expectCaughtByParent) {
          assert.ok(caught !== undefined, `trace #${traceIndex}: expected inner tx to reject`)
        }
        continue
      }

      if (action.type === 'commitOuter') {
        return
      }

      if (action.type === 'failOuter') {
        if (action.rollbackFails) harness.failNextRollback()
        throw CALLBACK_ERROR
      }

      // Put back nested terminator so the enclosing `enterNested` loop handles it
      cursor--
      return
    }
  }

  assert.equal(actions[0]?.type, 'beginOuter')
  cursor = 1

  let actualOutcome: TxOutcome = 'pending'
  try {
    await db.transaction((tx) => runScope(tx))
    actualOutcome = 'committed'
  } catch (error) {
    if (error instanceof AggregateError) {
      actualOutcome = 'aggregate_error'
      assert.equal(error.errors[0], CALLBACK_ERROR)
      assert.equal(error.errors[1], ROLLBACK_ERROR)
    } else {
      actualOutcome = 'error'
      assert.equal(error, CALLBACK_ERROR)
    }
  }

  assert.equal(actualOutcome, finalState.outerOutcome, `trace #${traceIndex}: outer outcome`)
  assert.deepEqual(
    harness.committedWrites,
    [...finalState.committedWrites],
    `trace #${traceIndex}: committed writes mismatch`,
  )
  assert.deepEqual(
    harness.getActiveSavepoints(),
    [],
    `trace #${traceIndex}: active savepoints leaked`,
  )
}

describe('data-table transaction & savepoint formal model', () => {
  it('exhaustively verifies nested savepoint invariants and liveness, then replays 100% of transitions', async () => {
    let result = checkModel(nestedTransactionModel)
    assert.equal(result.ok, true, `Unexpected violation: ${JSON.stringify(result.violation)}`)
    assert.ok(result.stats.distinctStates > 200)

    let traces = extractTransitionCoveringTraces(result.graph)
    assert.ok(traces.length > 0)

    for (let i = 0; i < traces.length; i++) {
      await replayNestedTxTrace(traces[i], i)
    }
  })

  it('finds and reproduces concurrent nested savepoint LIFO corruption counterexamples', async () => {
    // Counterexample 1: out-of-order release destroys sibling's savepoint
    let missingSpCheck = checkModel({
      ...concurrentSavepointModel,
      invariants: {
        noMissingSavepoint: (state) => !state.missingSavepointError,
      },
    })
    assert.equal(missingSpCheck.ok, false)
    assert.equal(missingSpCheck.violation?.kind, 'safety')
    if (missingSpCheck.violation?.kind === 'safety') {
      assert.deepEqual(
        missingSpCheck.violation.trace.slice(1).map((step) => step.action),
        [
          { type: 'enter', child: 0 },
          { type: 'enter', child: 1 },
          { type: 'commit', child: 0 },
          { type: 'commit', child: 1 },
        ],
      )
    }

    // Counterexample 2: sibling rollback silently discards an already-committed nested write
    let lostWriteCheck = checkModel({
      ...concurrentSavepointModel,
      invariants: {
        noLostCommittedChildWrite: (state) => !state.lostCommittedChildWrite,
      },
    })
    assert.equal(lostWriteCheck.ok, false)
    assert.equal(lostWriteCheck.violation?.kind, 'safety')

    // Reproduce Counterexample 1 on real createDatabase(driver)
    let harness1 = createSqlLifoDriver()
    let db1 = new Database(harness1.driver)
    let child0Entered = Promise.withResolvers<void>()
    let child1Entered = Promise.withResolvers<void>()
    let releaseChild0 = Promise.withResolvers<void>()
    let releaseChild1 = Promise.withResolvers<void>()

    await db1.transaction(async (tx) => {
      let p0 = tx.transaction(async () => {
        child0Entered.resolve()
        await releaseChild0.promise
      })
      await child0Entered.promise

      let p1 = tx.transaction(async () => {
        child1Entered.resolve()
        await releaseChild1.promise
      })
      await child1Entered.promise

      // child0 releases sp_0 first -> SQL pops sp_1 underneath child1
      releaseChild0.resolve()
      await p0

      releaseChild1.resolve()
      await assert.rejects(p1, /Savepoint sp_1 does not exist/)
    })

    // Reproduce Counterexample 2 on real createDatabase(driver)
    let harness2 = createSqlLifoDriver()
    let db2 = new Database(harness2.driver)
    let c0Started = Promise.withResolvers<void>()
    let failC0 = Promise.withResolvers<void>()

    await db2.transaction(async (tx) => {
      let p0 = tx
        .transaction(async () => {
          c0Started.resolve()
          await failC0.promise
          throw CALLBACK_ERROR
        })
        .catch(() => {})

      await c0Started.promise

      // child1 opens sp_1, writes 'w1', and commits cleanly
      await tx.transaction(async (inner) => {
        await inner.exec(sql`insert ${'w1'}`)
      })

      // child0 now fails and rolls back to sp_0 -> silently erases child1's committed 'w1'
      failC0.resolve()
      await p0
    })

    assert.deepEqual(harness2.committedWrites, [])
  })
})
