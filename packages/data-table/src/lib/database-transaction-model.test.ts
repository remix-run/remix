import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  checkModel,
  extractTransitionCoveringTraces,
} from '../../../../scripts/utils/model-checker.ts'
import type { Model, TraceStep, Transition } from '../../../../scripts/utils/model-checker.ts'
import { Database } from './database.ts'
import type { DatabaseDriver, TransactionToken } from './driver.ts'
import { DataTableQueryError } from './errors.ts'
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
      let nextStack = state.savepointStack.slice(0, -1)

      // Nested callback resolves -> releaseSavepoint(top)
      transitions.push({
        action: { type: 'commitNested' },
        next: {
          ...state,
          depth: state.depth - 1,
          savepointStack: nextStack,
        },
      })

      // Nested callback throws -> rollbackToSavepoint + releaseSavepoint, optionally caught by parent
      for (let rollbackFails of [false, true]) {
        for (let releaseFails of [false, true]) {
          let catchOptions = state.depth === 1 ? [true, false] : [true]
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
            } else {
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
          },
        })
      }
    }

    return transitions
  },

  invariants: {
    savepointDepthMatchesNesting: (state) =>
      state.phase !== 'active' || state.savepointStack.length === state.depth,

    noOrphanSavepointsOnFinish: (state) =>
      state.phase !== 'finished' || state.savepointStack.length === 0,

    rolledBackLeavesDbUnchanged: (state) =>
      state.outerOutcome === 'committed' || state.committedWrites.length === 0,

    activeSnapshotBoundsWorkingWrites: (state) =>
      state.savepointStack.every((entry) => entry.snapshotLen <= state.workingWrites.length),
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

// --- Model 2: Concurrent sibling nested transactions serialized per transaction scope ---

type ChildPhase = 'idle' | 'queued' | 'open' | 'committed' | 'rolled_back' | 'failed_missing_sp'

interface ChildState {
  phase: ChildPhase
  savepoint: string | null
  wrote: boolean
}

interface ConcurrentSavepointState {
  nextSavepoint: number
  savepointStack: ReadonlyArray<SavepointEntry>
  /** FIFO queue matching Database's `#savepointQueue` on the parent transaction handle. */
  queue: ReadonlyArray<0 | 1>
  workingWrites: ReadonlyArray<string>
  children: readonly [ChildState, ChildState]
  /** Set when RELEASE or ROLLBACK TO fails because a sibling popped our savepoint. */
  missingSavepointError: boolean
  /** Set when a sibling's rollback silently erased a write from an already-committed child. */
  lostCommittedChildWrite: boolean
}

type ConcurrentSavepointAction =
  | { type: 'enqueue'; child: 0 | 1 }
  | { type: 'open'; child: 0 | 1 }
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
      queue: [],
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
    let anyOpen = state.children[0].phase === 'open' || state.children[1].phase === 'open'

    for (let idx of [0, 1] as const) {
      let child = state.children[idx]
      let sibling = state.children[idx === 0 ? 1 : 0]

      if (child.phase === 'idle') {
        transitions.push({
          action: { type: 'enqueue', child: idx },
          next: {
            ...state,
            queue: [...state.queue, idx],
            children: setChild(state.children, idx, {
              phase: 'queued',
              savepoint: null,
              wrote: false,
            }),
          },
        })
        continue
      }

      if (child.phase === 'queued') {
        if (!anyOpen && state.queue[0] === idx) {
          let spName = `sp_${state.nextSavepoint}`
          transitions.push({
            action: { type: 'open', child: idx },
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
        }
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
        let nextQueue = state.queue.slice(1)

        // Child resolves -> RELEASE SAVEPOINT sp_i (in SQL, pops sp_i and everything above it)
        if (spIndex === -1) {
          transitions.push({
            action: { type: 'commit', child: idx },
            next: {
              ...state,
              queue: nextQueue,
              missingSavepointError: true,
              children: setChild(state.children, idx, { ...child, phase: 'failed_missing_sp' }),
            },
          })
        } else {
          transitions.push({
            action: { type: 'commit', child: idx },
            next: {
              ...state,
              queue: nextQueue,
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
              queue: nextQueue,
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
              queue: nextQueue,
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

  invariants: {
    noMissingSavepoint: (state) => !state.missingSavepointError,

    noLostCommittedChildWrite: (state) => !state.lostCommittedChildWrite,

    atMostOneSiblingSavepointOpen: (state) => state.savepointStack.length <= 1,
  },

  liveness: {
    eventuallyAllChildrenFinish: {
      kind: 'leadsTo',
      when: (state) =>
        state.children.some((child) => child.phase === 'queued' || child.phase === 'open'),
      eventually: (state) =>
        state.children.every(
          (child) => child.phase === 'committed' || child.phase === 'rolled_back',
        ) &&
        state.savepointStack.length === 0 &&
        state.queue.length === 0,
    },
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
  getMaxSavepointDepth(): number
  failNextRollback(): void
  failNextSavepointRollback(): void
  failNextSavepointRelease(): void
}

function createSqlLifoDriver(): SqlLifoDriverHarness {
  let tokenCounter = 0
  let openToken: TransactionToken | null = null
  let savepoints: SavepointEntry[] = []
  let maxSavepointDepth = 0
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
      if (savepoints.length > maxSavepointDepth) {
        maxSavepointDepth = savepoints.length
      }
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
    getMaxSavepointDepth: () => maxSavepointDepth,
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

// --- Deterministic replay driver against real Database(driver) ---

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
        let expectedErrors: unknown[] = [CALLBACK_ERROR]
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
                expectedErrors = [CALLBACK_ERROR]
                if (innerAction.rollbackFails) {
                  harness.failNextSavepointRollback()
                  expectedErrors.push(ROLLBACK_ERROR)
                }
                if (innerAction.releaseFails) {
                  harness.failNextSavepointRelease()
                  expectedErrors.push(RELEASE_ERROR)
                }
                throw CALLBACK_ERROR
              }
              await runScope(inner)
            }
          })
        } catch (error) {
          caught = error
          if (expectedErrors.length > 1) {
            assert.ok(
              error instanceof AggregateError,
              `trace #${traceIndex}: expected AggregateError on nested cleanup failure`,
            )
            assert.deepEqual(
              error.errors,
              expectedErrors,
              `trace #${traceIndex}: nested AggregateError.errors mismatch`,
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

async function replayConcurrentSavepointTrace(
  trace: Array<TraceStep<ConcurrentSavepointState, ConcurrentSavepointAction>>,
  traceIndex: number,
): Promise<void> {
  let harness = createSqlLifoDriver()
  let db = new Database(harness.driver)

  interface ChildController {
    entered: PromiseWithResolvers<void>
    nextCmd: PromiseWithResolvers<'write' | 'commit' | 'fail'>
    writeDone: PromiseWithResolvers<void>
    promise: Promise<void> | null
  }

  let makeController = (): ChildController => ({
    entered: Promise.withResolvers<void>(),
    nextCmd: Promise.withResolvers<'write' | 'commit' | 'fail'>(),
    writeDone: Promise.withResolvers<void>(),
    promise: null,
  })

  let controllers: [ChildController, ChildController] = [makeController(), makeController()]

  await db.transaction(async (tx) => {
    for (let stepIdx = 1; stepIdx < trace.length; stepIdx++) {
      let step = trace[stepIdx]
      let action = step.action!
      let ctrl = controllers[action.child]

      if (action.type === 'enqueue') {
        ctrl.promise = tx.transaction(async (inner) => {
          ctrl.entered.resolve()
          while (true) {
            let cmd = await ctrl.nextCmd.promise
            ctrl.nextCmd = Promise.withResolvers<'write' | 'commit' | 'fail'>()
            if (cmd === 'write') {
              await inner.exec(sql`insert ${`w${action.child}`}`)
              ctrl.writeDone.resolve()
              continue
            }
            if (cmd === 'commit') return
            throw CALLBACK_ERROR
          }
        })
        // Attach a no-op handler until `commit`/`fail` explicitly awaits `ctrl.promise`.
        ctrl.promise.catch(() => {})
        continue
      }

      if (action.type === 'open') {
        await ctrl.entered.promise
        assert.deepEqual(
          harness.getActiveSavepoints(),
          step.state.savepointStack.map((entry) => entry.name),
          `concurrent trace #${traceIndex} step ${stepIdx}: savepoint stack mismatch`,
        )
        continue
      }

      if (action.type === 'write') {
        ctrl.nextCmd.resolve('write')
        await ctrl.writeDone.promise
        continue
      }

      if (action.type === 'commit') {
        let closingSp = trace[stepIdx - 1].state.children[action.child].savepoint
        ctrl.nextCmd.resolve('commit')
        await ctrl.promise
        assert.ok(
          !harness.getActiveSavepoints().includes(closingSp!),
          `concurrent trace #${traceIndex} step ${stepIdx}: savepoint ${closingSp} still active after commit`,
        )
        continue
      }

      if (action.type === 'fail') {
        let closingSp = trace[stepIdx - 1].state.children[action.child].savepoint
        ctrl.nextCmd.resolve('fail')
        await assert.rejects(ctrl.promise!, (error: unknown) => error === CALLBACK_ERROR)
        assert.ok(
          !harness.getActiveSavepoints().includes(closingSp!),
          `concurrent trace #${traceIndex} step ${stepIdx}: savepoint ${closingSp} still active after rollback`,
        )
      }
    }
  })

  let finalState = trace[trace.length - 1].state
  assert.ok(
    harness.getMaxSavepointDepth() <= 1,
    `concurrent trace #${traceIndex}: sibling savepoints overlapped (max depth ${harness.getMaxSavepointDepth()})`,
  )
  assert.deepEqual(
    harness.committedWrites,
    [...finalState.workingWrites],
    `concurrent trace #${traceIndex}: committed writes mismatch`,
  )
  assert.deepEqual(
    harness.getActiveSavepoints(),
    [],
    `concurrent trace #${traceIndex}: active savepoints leaked`,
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

  it('exhaustively verifies serialized concurrent sibling savepoints and replays 100% of transitions', async () => {
    let result = checkModel(concurrentSavepointModel)
    assert.equal(result.ok, true, `Unexpected violation: ${JSON.stringify(result.violation)}`)
    assert.ok(result.stats.distinctStates > 50)

    let traces = extractTransitionCoveringTraces(result.graph)
    assert.ok(traces.length > 0)

    for (let i = 0; i < traces.length; i++) {
      await replayConcurrentSavepointTrace(traces[i], i)
    }
  })

  it('serializes concurrent sibling savepoints without LIFO corruption or deadlocking nested scopes', async () => {
    // Sibling savepoints spawned via Promise.all execute in strict LIFO order without missing-savepoint errors
    let harness1 = createSqlLifoDriver()
    let db1 = new Database(harness1.driver)
    let order: string[] = []
    let child0Entered = Promise.withResolvers<void>()
    let releaseChild0 = Promise.withResolvers<void>()

    await db1.transaction(async (tx) => {
      let p0 = tx.transaction(async (inner) => {
        order.push('c0:start')
        child0Entered.resolve()
        await releaseChild0.promise
        await inner.exec(sql`insert ${'w0'}`)
        order.push('c0:end')
      })
      await child0Entered.promise

      let p1 = tx.transaction(async (inner) => {
        order.push('c1:start')
        await inner.exec(sql`insert ${'w1'}`)
        order.push('c1:end')
      })

      releaseChild0.resolve()
      await Promise.all([p0, p1])
    })

    assert.deepEqual(order, ['c0:start', 'c0:end', 'c1:start', 'c1:end'])
    assert.deepEqual(harness1.committedWrites, ['w0', 'w1'])
    assert.deepEqual(harness1.getActiveSavepoints(), [])

    // A failing sibling rolls back before the queued sibling starts, preserving the queued sibling's writes
    let harness2 = createSqlLifoDriver()
    let db2 = new Database(harness2.driver)
    let c0Started = Promise.withResolvers<void>()
    let failC0 = Promise.withResolvers<void>()

    await db2.transaction(async (tx) => {
      let p0 = tx
        .transaction(async (inner) => {
          await inner.exec(sql`insert ${'w0'}`)
          c0Started.resolve()
          await failC0.promise
          throw CALLBACK_ERROR
        })
        .catch(() => {})

      await c0Started.promise

      let p1 = tx.transaction(async (inner) => {
        await inner.exec(sql`insert ${'w1'}`)
      })

      failC0.resolve()
      await Promise.all([p0, p1])
    })

    assert.deepEqual(harness2.committedWrites, ['w1'])
    assert.deepEqual(harness2.getActiveSavepoints(), [])

    // Truly nested transactions on the inner handle do not deadlock and serialize their own siblings
    let harness3 = createSqlLifoDriver()
    let db3 = new Database(harness3.driver)

    await db3.transaction(async (tx) => {
      await tx.transaction(async (inner) => {
        await inner.exec(sql`insert ${'outer_nested'}`)
        await Promise.all([
          inner.transaction(async (grandchild) => {
            await grandchild.exec(sql`insert ${'gc0'}`)
          }),
          inner.transaction(async (grandchild) => {
            await grandchild.exec(sql`insert ${'gc1'}`)
          }),
        ])
      })
    })

    assert.deepEqual(harness3.committedWrites, ['outer_nested', 'gc0', 'gc1'])
    assert.deepEqual(harness3.getActiveSavepoints(), [])
  })

  it('delegates re-entrant calls on outer tx handles without deadlocking', async () => {
    let harness = createSqlLifoDriver()
    let db = new Database(harness.driver)

    await db.transaction(async (tx) => {
      await tx.transaction(async () => {
        await tx.exec(sql`insert ${'outer_nested'}`)
        // Calling tx.transaction() again on the outer handle delegates to the active nested scope
        await tx.transaction(async () => {
          await tx.exec(sql`insert ${'deep_nested'}`)
        })
        await Promise.all([
          tx.transaction(async () => {
            await tx.exec(sql`insert ${'gc0'}`)
          }),
          tx.transaction(async () => {
            await tx.exec(sql`insert ${'gc1'}`)
          }),
        ])
      })
    })

    assert.deepEqual(harness.committedWrites, ['outer_nested', 'deep_nested', 'gc0', 'gc1'])
    assert.deepEqual(harness.getActiveSavepoints(), [])
  })

  it('prevents queued siblings from running after an uncaught sibling failure aborts the outer transaction', async () => {
    let harness = createSqlLifoDriver()
    let db = new Database(harness.driver)
    let secondCallbackRan = false

    await assert.rejects(
      () =>
        db.transaction(async (tx) => {
          await Promise.all([
            tx.transaction(async (inner) => {
              await inner.exec(sql`insert ${'a'}`)
              throw CALLBACK_ERROR
            }),
            tx.transaction(async (inner) => {
              secondCallbackRan = true
              await inner.exec(sql`insert ${'b'}`)
            }),
          ])
        }),
      (error: unknown) => error === CALLBACK_ERROR,
    )

    // Allow deferred queue release microtasks to drain
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    assert.equal(secondCallbackRan, false)
    assert.deepEqual(harness.committedWrites, [])
    assert.deepEqual(harness.getActiveSavepoints(), [])
  })

  it('rejects escaped nested and closed outer transaction handles and drains the queue on savepoint driver errors', async () => {
    let harness = createSqlLifoDriver()
    let failFirstCreate = true
    let driver: DatabaseDriver<'test-sql'> = {
      ...harness.driver,
      async createSavepoint(token, name) {
        if (failFirstCreate) {
          failFirstCreate = false
          throw new Error('createSavepoint failed')
        }
        return harness.driver.createSavepoint(token, name)
      },
    }
    let db = new Database(driver)
    let escapedInner: Database<'test-sql'> | undefined
    let escapedOuter: Database<'test-sql'> | undefined

    await db.transaction(async (tx) => {
      escapedOuter = tx

      // First sibling fails in createSavepoint; queued second sibling must still run and succeed
      let p0 = tx.transaction(async () => {})
      let p1 = tx.transaction(async (inner) => {
        escapedInner = inner
        await inner.exec(sql`insert ${'recovered'}`)
      })

      await assert.rejects(() => p0, /createSavepoint failed/)
      await p1

      // Escaped nested handle must reject after its callback exits
      await assert.rejects(
        () => escapedInner!.exec(sql`insert ${'late'}`),
        (error: unknown) => error instanceof DataTableQueryError,
      )
      await assert.rejects(
        () => escapedInner!.transaction(async () => {}),
        (error: unknown) => error instanceof DataTableQueryError,
      )
    })

    // Closed outer handle must reject after commit
    await assert.rejects(
      () => escapedOuter!.exec(sql`insert ${'after_commit'}`),
      (error: unknown) => error instanceof DataTableQueryError,
    )

    assert.deepEqual(harness.committedWrites, ['recovered'])
    assert.deepEqual(harness.getActiveSavepoints(), [])
  })
})
