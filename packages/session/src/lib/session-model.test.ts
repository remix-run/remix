import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  checkModel,
  extractTransitionCoveringTraces,
} from '../../../../scripts/utils/model-checker.ts'
import type { Model, TraceStep, Transition } from '../../../../scripts/utils/model-checker.ts'
import { createMemorySessionStorage } from './session-storage/memory.ts'
import type { Session } from './session.ts'

// Formal models of Session lifecycle, ID rotation, flash auto-dirty semantics,
// and persistence against createMemorySessionStorage().

type Val = null | 'a' | 'b'
type Flash = null | 'f1' | 'f2'

interface StoredSession {
  value: Val
  flash: Flash
}

type RequestPhase = 'idle' | 'loaded' | 'saved'

interface RequestState {
  phase: RequestPhase
  originalId: string
  currentId: string
  deleteId: string | null
  value: Val
  flash: Flash
  nextFlash: Flash
  dirty: boolean
  destroyed: boolean
  mutated: boolean
  opsLeft: number
  savedCookie: string | null | undefined
}

interface SessionSystemState {
  storage: Readonly<Record<string, StoredSession>>
  browserCookie: string
  nextIdNum: number
  requests: readonly [RequestState, RequestState]
  destroyedIds: ReadonlyArray<string>
  rotatedOutIds: ReadonlyArray<string>
  // Ghost flags for concurrency invariants
  resurrectedId: string | null
  readOnlyClobberedWrite: boolean
}

type SessionAction =
  | { type: 'read'; req: 0 | 1 }
  | { type: 'set'; req: 0 | 1; value: 'a' | 'b' }
  | { type: 'unset'; req: 0 | 1 }
  | { type: 'flash'; req: 0 | 1; flash: 'f1' | 'f2' }
  | { type: 'regenerateId'; req: 0 | 1; deleteOld: boolean }
  | { type: 'destroy'; req: 0 | 1 }
  | { type: 'save'; req: 0 | 1 }

function makeIdleRequest(opsLeft: number): RequestState {
  return {
    phase: 'idle',
    originalId: '',
    currentId: '',
    deleteId: null,
    value: null,
    flash: null,
    nextFlash: null,
    dirty: false,
    destroyed: false,
    mutated: false,
    opsLeft,
    savedCookie: undefined,
  }
}

function setReq(
  requests: readonly [RequestState, RequestState],
  idx: 0 | 1,
  req: RequestState,
): readonly [RequestState, RequestState] {
  return idx === 0 ? [req, requests[1]] : [requests[0], req]
}

function addUnique(list: ReadonlyArray<string>, id: string): ReadonlyArray<string> {
  if (list.includes(id)) return list
  return [...list, id].sort()
}

function deleteKey(
  record: Readonly<Record<string, StoredSession>>,
  key: string,
): Readonly<Record<string, StoredSession>> {
  if (!(key in record)) return record
  let copy: Record<string, StoredSession> = { ...record }
  delete copy[key]
  return copy
}

function applySave(
  state: Readonly<SessionSystemState>,
  idx: 0 | 1,
  req: RequestState,
): SessionSystemState {
  let storage = state.storage
  let destroyedIds = state.destroyedIds
  let rotatedOutIds = state.rotatedOutIds

  if (req.deleteId !== null) {
    storage = deleteKey(storage, req.deleteId)
    rotatedOutIds = addUnique(rotatedOutIds, req.deleteId)
  }

  let savedCookie: string | null
  let browserCookie = state.browserCookie
  let resurrectedId = state.resurrectedId
  let readOnlyClobberedWrite = state.readOnlyClobberedWrite

  if (req.destroyed) {
    storage = deleteKey(storage, req.currentId)
    destroyedIds = addUnique(destroyedIds, req.currentId)
    savedCookie = ''
    browserCookie = ''
  } else if (req.dirty) {
    // Detect resurrecting an ID that another request already destroyed or rotated out
    if (destroyedIds.includes(req.currentId) || rotatedOutIds.includes(req.currentId)) {
      resurrectedId = req.currentId
    }
    // Detect a read-only request (made dirty solely by flash auto-dirty) clobbering
    // a concurrent writer's value change on the same session ID
    let existing = storage[req.currentId]
    if (!req.mutated && existing !== undefined && existing.value !== req.value) {
      readOnlyClobberedWrite = true
    }
    storage = {
      ...storage,
      [req.currentId]: { value: req.value, flash: req.nextFlash },
    }
    savedCookie = req.currentId
    browserCookie = req.currentId
  } else {
    savedCookie = null
  }

  let updatedReq: RequestState = {
    ...req,
    phase: 'saved',
    savedCookie,
  }

  return {
    ...state,
    storage,
    browserCookie,
    requests: setReq(state.requests, idx, updatedReq),
    destroyedIds,
    rotatedOutIds,
    resurrectedId,
    readOnlyClobberedWrite,
  }
}

// --- Model 1: Sequential 2-request session lifecycle (100% faithful to Session + MemoryStorage) ---

const sequentialSessionModel: Model<SessionSystemState, SessionAction> = {
  init(): SessionSystemState {
    return {
      storage: { s1: { value: 'a', flash: 'f1' } },
      browserCookie: 's1',
      nextIdNum: 2,
      requests: [makeIdleRequest(2), makeIdleRequest(1)],
      destroyedIds: [],
      rotatedOutIds: [],
      resurrectedId: null,
      readOnlyClobberedWrite: false,
    }
  },

  next(state): Array<Transition<SessionSystemState, SessionAction>> {
    let transitions: Array<Transition<SessionSystemState, SessionAction>> = []
    let [r0, r1] = state.requests

    // Request 0 runs first, then request 1 starts only after request 0 saves
    let activeIdx: 0 | 1 | null = r0.phase !== 'saved' ? 0 : r1.phase !== 'saved' ? 1 : null
    if (activeIdx === null) return transitions

    let req = state.requests[activeIdx]

    if (req.phase === 'idle') {
      let existing = state.browserCookie !== '' ? state.storage[state.browserCookie] : undefined
      let id = existing ? state.browserCookie : `s${state.nextIdNum}`
      let nextIdNum = existing ? state.nextIdNum : state.nextIdNum + 1
      let flash = existing ? existing.flash : null
      let loaded: RequestState = {
        ...req,
        phase: 'loaded',
        originalId: id,
        currentId: id,
        deleteId: null,
        value: existing ? existing.value : null,
        flash,
        nextFlash: null,
        // Session constructor marks dirty whenever flash data exists so it clears on save
        dirty: flash !== null,
        destroyed: false,
        mutated: false,
      }
      transitions.push({
        action: { type: 'read', req: activeIdx },
        next: {
          ...state,
          nextIdNum,
          requests: setReq(state.requests, activeIdx, loaded),
        },
      })
      return transitions
    }

    if (req.phase === 'loaded') {
      if (!req.destroyed && req.opsLeft > 0) {
        for (let value of ['a', 'b'] as const) {
          transitions.push({
            action: { type: 'set', req: activeIdx, value },
            next: {
              ...state,
              requests: setReq(state.requests, activeIdx, {
                ...req,
                value,
                dirty: true,
                mutated: true,
                opsLeft: req.opsLeft - 1,
              }),
            },
          })
        }

        transitions.push({
          action: { type: 'unset', req: activeIdx },
          next: {
            ...state,
            requests: setReq(state.requests, activeIdx, {
              ...req,
              value: null,
              dirty: true,
              mutated: true,
              opsLeft: req.opsLeft - 1,
            }),
          },
        })

        for (let flash of ['f1', 'f2'] as const) {
          transitions.push({
            action: { type: 'flash', req: activeIdx, flash },
            next: {
              ...state,
              requests: setReq(state.requests, activeIdx, {
                ...req,
                nextFlash: flash,
                dirty: true,
                mutated: true,
                opsLeft: req.opsLeft - 1,
              }),
            },
          })
        }

        for (let deleteOld of [false, true]) {
          let newId = `s${state.nextIdNum}`
          transitions.push({
            action: { type: 'regenerateId', req: activeIdx, deleteOld },
            next: {
              ...state,
              nextIdNum: state.nextIdNum + 1,
              requests: setReq(state.requests, activeIdx, {
                ...req,
                currentId: newId,
                deleteId: deleteOld ? req.originalId : req.deleteId,
                dirty: true,
                mutated: true,
                opsLeft: req.opsLeft - 1,
              }),
            },
          })
        }

        transitions.push({
          action: { type: 'destroy', req: activeIdx },
          next: {
            ...state,
            requests: setReq(state.requests, activeIdx, {
              ...req,
              destroyed: true,
              mutated: true,
              opsLeft: req.opsLeft - 1,
            }),
          },
        })
      }

      transitions.push({
        action: { type: 'save', req: activeIdx },
        next: applySave(state, activeIdx, req),
      })
    }

    return transitions
  },

  invariants: {
    // A destroyed session always saves an empty cookie and deletes its current ID from storage.
    destroyedClearsCurrentId: (state) =>
      state.requests.every(
        (req) =>
          req.phase !== 'saved' ||
          !req.destroyed ||
          (req.savedCookie === '' && !(req.currentId in state.storage)),
      ),

    // When regenerateId(true) is called, the original ID is deleted upon save.
    rotatedWithDeleteRemovesOriginal: (state) =>
      state.requests.every(
        (req) => req.phase !== 'saved' || req.deleteId === null || !(req.deleteId in state.storage),
      ),

    // After a non-empty cookie is saved, the active browser cookie points to a live stored entry
    // (until a subsequent request destroys or rotates it).
    savedCookieExistsImmediately: (state) => {
      let [r0, r1] = state.requests
      if (r0.phase === 'saved' && r1.phase === 'idle' && r0.savedCookie) {
        return r0.savedCookie in state.storage
      }
      if (r1.phase === 'saved' && r1.savedCookie) {
        return r1.savedCookie in state.storage
      }
      return true
    },

    // Flash data from the previous request is cleared in storage once read and saved
    // (unless the request explicitly flashed a new value).
    flashClearedOnSave: (state) => {
      let [r0, r1] = state.requests
      if (r0.phase === 'saved' && r1.phase === 'idle' && !r0.destroyed && r0.nextFlash === null) {
        let entry = state.storage[r0.currentId]
        if (entry !== undefined && entry.flash !== null) return false
      }
      if (r1.phase === 'saved' && !r1.destroyed && r1.nextFlash === null) {
        let entry = state.storage[r1.currentId]
        if (entry !== undefined && entry.flash !== null) return false
      }
      return true
    },
  },

  liveness: {
    allRequestsEventuallySave: {
      kind: 'eventually',
      predicate: (state) =>
        state.requests[0].phase === 'saved' && state.requests[1].phase === 'saved',
    },
  },
}

// Optional stricter invariant: calling destroy() on a loaded session should remove
// its originalId from storage even if regenerateId(false) was called earlier in the same request.
function noOrphanOriginalIdOnDestroy(state: Readonly<SessionSystemState>): boolean {
  return state.requests.every(
    (req) => req.phase !== 'saved' || !req.destroyed || !(req.originalId in state.storage),
  )
}

// --- Model 2: Concurrent 2-request interleaving over the same browser session ---

const concurrentSessionModel: Model<SessionSystemState, SessionAction> = {
  init(): SessionSystemState {
    return {
      storage: { s1: { value: 'a', flash: 'f1' } },
      browserCookie: 's1',
      nextIdNum: 2,
      // opsLeft: 2 on both so we can distinguish untouched (opsLeft === 2) vs mutated requests
      requests: [makeIdleRequest(2), makeIdleRequest(2)],
      destroyedIds: [],
      rotatedOutIds: [],
      resurrectedId: null,
      readOnlyClobberedWrite: false,
    }
  },

  next(state): Array<Transition<SessionSystemState, SessionAction>> {
    let transitions: Array<Transition<SessionSystemState, SessionAction>> = []

    for (let idx of [0, 1] as const) {
      let req = state.requests[idx]

      if (req.phase === 'idle') {
        let existing = state.browserCookie !== '' ? state.storage[state.browserCookie] : undefined
        let id = existing ? state.browserCookie : `s${state.nextIdNum}`
        let nextIdNum = existing ? state.nextIdNum : state.nextIdNum + 1
        let flash = existing ? existing.flash : null
        transitions.push({
          action: { type: 'read', req: idx },
          next: {
            ...state,
            nextIdNum,
            requests: setReq(state.requests, idx, {
              ...req,
              phase: 'loaded',
              originalId: id,
              currentId: id,
              deleteId: null,
              value: existing ? existing.value : null,
              flash,
              nextFlash: null,
              dirty: flash !== null,
              destroyed: false,
              mutated: false,
            }),
          },
        })
        continue
      }

      if (req.phase === 'loaded') {
        // Bound to 1 mutation per request for fast exhaustive concurrent exploration
        if (!req.destroyed && req.opsLeft === 2) {
          transitions.push({
            action: { type: 'set', req: idx, value: 'b' },
            next: {
              ...state,
              requests: setReq(state.requests, idx, {
                ...req,
                value: 'b',
                dirty: true,
                mutated: true,
                opsLeft: 1,
              }),
            },
          })

          let newId = `s${state.nextIdNum}`
          transitions.push({
            action: { type: 'regenerateId', req: idx, deleteOld: true },
            next: {
              ...state,
              nextIdNum: state.nextIdNum + 1,
              requests: setReq(state.requests, idx, {
                ...req,
                currentId: newId,
                deleteId: req.originalId,
                dirty: true,
                mutated: true,
                opsLeft: 1,
              }),
            },
          })

          transitions.push({
            action: { type: 'destroy', req: idx },
            next: {
              ...state,
              requests: setReq(state.requests, idx, {
                ...req,
                destroyed: true,
                mutated: true,
                opsLeft: 1,
              }),
            },
          })
        }

        transitions.push({
          action: { type: 'save', req: idx },
          next: applySave(state, idx, req),
        })
      }
    }

    return transitions
  },

  liveness: {
    bothConcurrentRequestsEventuallySave: {
      kind: 'eventually',
      predicate: (state) =>
        state.requests[0].phase === 'saved' && state.requests[1].phase === 'saved',
    },
  },
}

// --- Deterministic replay driver against real Session + createMemorySessionStorage() ---

async function replaySequentialSessionTrace(
  trace: Array<TraceStep<SessionSystemState, SessionAction>>,
  traceIndex: number,
): Promise<void> {
  let storage = createMemorySessionStorage()

  // Seed initial stored session matching init(): { value: 'a', flash: 'f1' }
  let seed = await storage.read(null)
  seed.set('v', 'a')
  seed.flash('f', 'f1')
  let seedCookie = await storage.save(seed)
  assert.ok(seedCookie)

  // Map abstract model IDs ('s1', 's2', ...) <-> real crypto.randomUUID() IDs
  let modelToReal = new Map<string, string>([['s1', seedCookie]])
  let realCookie: string = seedCookie
  let sessions: Array<Session | undefined> = [undefined, undefined]

  for (let stepIdx = 1; stepIdx < trace.length; stepIdx++) {
    let { action, state } = trace[stepIdx]
    if (!action) continue
    let reqState = state.requests[action.req]
    let ctx = `trace #${traceIndex} step ${stepIdx} (${action.type} req=${action.req})`

    switch (action.type) {
      case 'read': {
        let session = await storage.read(realCookie)
        sessions[action.req] = session
        modelToReal.set(reqState.currentId, session.id)
        assert.equal(session.get('v') ?? null, reqState.value, `${ctx}: value mismatch`)
        assert.equal(session.get('f') ?? null, reqState.flash, `${ctx}: flash mismatch`)
        assert.equal(session.dirty, reqState.dirty, `${ctx}: dirty mismatch`)
        break
      }

      case 'set': {
        let session = sessions[action.req]!
        session.set('v', action.value)
        assert.equal(session.get('v'), action.value, `${ctx}: set value`)
        assert.equal(session.dirty, true, `${ctx}: dirty after set`)
        break
      }

      case 'unset': {
        let session = sessions[action.req]!
        session.unset('v')
        assert.equal(session.get('v'), undefined, `${ctx}: unset value`)
        assert.equal(session.dirty, true, `${ctx}: dirty after unset`)
        break
      }

      case 'flash': {
        let session = sessions[action.req]!
        session.flash('f', action.flash)
        assert.equal(session.dirty, true, `${ctx}: dirty after flash`)
        break
      }

      case 'regenerateId': {
        let session = sessions[action.req]!
        session.regenerateId(action.deleteOld)
        modelToReal.set(reqState.currentId, session.id)
        assert.equal(session.dirty, true, `${ctx}: dirty after regenerateId`)
        if (action.deleteOld) {
          assert.equal(
            session.deleteId,
            modelToReal.get(reqState.originalId),
            `${ctx}: deleteId should equal originalId`,
          )
        }
        break
      }

      case 'destroy': {
        let session = sessions[action.req]!
        session.destroy()
        assert.equal(session.destroyed, true, `${ctx}: destroyed flag`)
        assert.equal(session.get('v'), undefined, `${ctx}: get after destroy`)
        break
      }

      case 'save': {
        let session = sessions[action.req]!
        let savedCookie = await storage.save(session)
        if (reqState.savedCookie === null) {
          assert.equal(savedCookie, null, `${ctx}: expected null Set-Cookie`)
        } else if (reqState.savedCookie === '') {
          assert.equal(savedCookie, '', `${ctx}: expected empty Set-Cookie on destroy`)
          realCookie = ''
        } else if (reqState.savedCookie !== undefined) {
          assert.equal(
            savedCookie,
            modelToReal.get(reqState.savedCookie),
            `${ctx}: saved cookie ID mismatch`,
          )
          realCookie = savedCookie!
        }

        // Verify stored state for every known session ID matches the model
        for (let [modelId, realId] of modelToReal) {
          let probe = await storage.read(realId)
          let expectedEntry = state.storage[modelId]
          if (expectedEntry === undefined) {
            assert.notEqual(
              probe.id,
              realId,
              `${ctx}: expected session ${modelId} to be absent from storage`,
            )
          } else {
            assert.equal(probe.id, realId, `${ctx}: expected session ${modelId} in storage`)
            assert.equal(
              probe.get('v') ?? null,
              expectedEntry.value,
              `${ctx}: stored value for ${modelId}`,
            )
            assert.equal(
              probe.get('f') ?? null,
              expectedEntry.flash,
              `${ctx}: stored flash for ${modelId}`,
            )
          }
        }
        break
      }
    }
  }
}

describe('session formal model', () => {
  it('exhaustively verifies sequential lifecycle invariants and liveness, then replays 100% of transitions', async () => {
    let result = checkModel(sequentialSessionModel)
    assert.equal(result.ok, true, `Unexpected violation: ${JSON.stringify(result.violation)}`)
    assert.ok(result.stats.distinctStates > 500)

    let traces = extractTransitionCoveringTraces(result.graph)
    assert.ok(traces.length > 0)

    for (let i = 0; i < traces.length; i++) {
      await replaySequentialSessionTrace(traces[i], i)
    }
  })

  it('finds and reproduces the regenerateId(false) + destroy() orphan-session counterexample', async () => {
    let result = checkModel({
      ...sequentialSessionModel,
      invariants: {
        ...sequentialSessionModel.invariants,
        noOrphanOriginalIdOnDestroy,
      },
      liveness: undefined,
    })

    assert.equal(result.ok, false)
    assert.equal(result.violation?.kind, 'safety')
    if (result.violation?.kind !== 'safety') return

    assert.equal(result.violation.property, 'noOrphanOriginalIdOnDestroy')
    assert.deepEqual(
      result.violation.trace.slice(1).map((step) => step.action),
      [
        { type: 'read', req: 0 },
        { type: 'regenerateId', req: 0, deleteOld: false },
        { type: 'destroy', req: 0 },
        { type: 'save', req: 0 },
      ],
    )

    // Reproduce the exact 4-step counterexample on real Session + createMemorySessionStorage()
    let storage = createMemorySessionStorage()
    let initial = await storage.read(null)
    initial.set('user', 'alice')
    let originalId = (await storage.save(initial))!

    let session = await storage.read(originalId)
    session.regenerateId(false)
    session.destroy()
    assert.equal(await storage.save(session), '')

    // Original session ID is still live in storage despite destroy()
    let leaked = await storage.read(originalId)
    assert.equal(leaked.id, originalId)
    assert.equal(leaked.get('user'), 'alice')
  })

  it('finds and reproduces concurrent flash auto-dirty clobber and session resurrection counterexamples', async () => {
    let livenessCheck = checkModel(concurrentSessionModel)
    assert.equal(livenessCheck.ok, true)

    let resurrectionCheck = checkModel({
      ...concurrentSessionModel,
      invariants: {
        noResurrectionAfterDestroyOrRotate: (state) => state.resurrectedId === null,
      },
      liveness: undefined,
    })
    assert.equal(resurrectionCheck.ok, false)
    assert.equal(resurrectionCheck.violation?.kind, 'safety')

    let clobberCheck = checkModel({
      ...concurrentSessionModel,
      invariants: {
        noReadOnlyFlashClobber: (state) => !state.readOnlyClobberedWrite,
      },
      liveness: undefined,
    })
    assert.equal(clobberCheck.ok, false)
    assert.equal(clobberCheck.violation?.kind, 'safety')

    // Reproduce both on real createMemorySessionStorage():
    // 1. Concurrent read-only request with flash auto-dirty resurrects a destroyed session
    let storage1 = createMemorySessionStorage()
    let seed1 = await storage1.read(null)
    seed1.set('role', 'admin')
    seed1.flash('notice', 'welcome')
    let id1 = (await storage1.save(seed1))!

    let logoutReq = await storage1.read(id1)
    let readOnlyReq = await storage1.read(id1)

    logoutReq.destroy()
    assert.equal(await storage1.save(logoutReq), '')
    // readOnlyReq performed zero mutations, yet saves because flash auto-dirtied it
    assert.equal(await storage1.save(readOnlyReq), id1)

    let resurrected = await storage1.read(id1)
    assert.equal(resurrected.id, id1)
    assert.equal(resurrected.get('role'), 'admin')

    // 2. Concurrent read-only request with flash auto-dirty clobbers a concurrent write
    let storage2 = createMemorySessionStorage()
    let seed2 = await storage2.read(null)
    seed2.set('v', 'a')
    seed2.flash('notice', 'hi')
    let id2 = (await storage2.save(seed2))!

    let writerReq = await storage2.read(id2)
    let readerReq = await storage2.read(id2)

    writerReq.set('v', 'b')
    await storage2.save(writerReq)
    await storage2.save(readerReq)

    let after = await storage2.read(id2)
    assert.equal(after.get('v'), 'a')
  })
})
