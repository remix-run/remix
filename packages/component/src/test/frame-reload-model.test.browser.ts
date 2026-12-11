import * as assert from '@remix-run/assert'
import { describe, it, mock } from '@remix-run/test'

import {
  checkModel,
  extractTransitionCoveringTraces,
} from '../../../../scripts/utils/model-checker.ts'
import type { Model, TraceStep, Transition } from '../../../../scripts/utils/model-checker.ts'
import type { Handle } from '../runtime/component.ts'
import { Frame, reloadFrameForNavigation } from '../runtime/frame.ts'
import { run } from '../runtime/run.ts'
import { jsx } from '../runtime/vnode.ts'

// Formal model of Frame reload lifecycle in packages/component/src/runtime/frame.ts:
//   - Direct reloads, navigation reloads with external AbortSignal, and pre-aborted reloads
//   - Superseding reloads and mid-flight dispose()
//   - Re-entrant reload() / dispose() triggered synchronously inside abort and reloadStart listeners
//   - Post-dispose reload() calls

type ReloadPhase = 'in_flight' | 'resolved' | 'aborted' | 'failed'

interface ReloadRecord {
  phase: ReloadPhase
  resolveCalled: boolean
  hasExternalSignal: boolean
  /** Whether the frame's reloadStart event was dispatched for this reload. */
  announced: boolean
}

interface FrameReloadModelState {
  disposed: boolean
  activeReloadId: number | null
  nextReloadId: number
  /** Remaining reload initiations allowed in this run (bounds the finite state space). */
  reloadsLeft: number
  reloads: Readonly<Record<number, ReloadRecord>>
  renderedContent: string
  /** Number of reloadStart / reloadComplete events dispatched while frame is alive. */
  reloadStartCount: number
  reloadCompleteCount: number
  /** Bound post-dispose reload checks to at most once so liveness holds cleanly. */
  testedReloadAfterDispose: boolean
}

type FrameReloadAction =
  | { type: 'startReload'; kind: 'direct' | 'withExternalSignal' | 'preAborted' }
  | { type: 'supersedeWithAbortHook'; hook: 'reload' | 'dispose' }
  | { type: 'startWithReloadStartHook'; hook: 'reload' | 'dispose' }
  | { type: 'resolveInFlight'; id: number }
  | { type: 'rejectInFlight'; id: number }
  | { type: 'externalAbort'; id: number }
  | { type: 'dispose' }
  | { type: 'reloadAfterDispose' }

function setReload(
  reloads: Readonly<Record<number, ReloadRecord>>,
  id: number,
  record: ReloadRecord,
): Readonly<Record<number, ReloadRecord>> {
  return { ...reloads, [id]: record }
}

function abortActiveIfAny(
  reloads: Readonly<Record<number, ReloadRecord>>,
  activeId: number | null,
): Readonly<Record<number, ReloadRecord>> {
  if (activeId === null) return reloads
  let rec = reloads[activeId]
  if (!rec || rec.phase !== 'in_flight') return reloads
  return setReload(reloads, activeId, { ...rec, phase: 'aborted' })
}

const frameReloadModel: Model<FrameReloadModelState, FrameReloadAction> = {
  init(): FrameReloadModelState {
    return {
      disposed: false,
      activeReloadId: null,
      nextReloadId: 1,
      reloadsLeft: 3,
      reloads: {},
      renderedContent: 'initial',
      reloadStartCount: 0,
      reloadCompleteCount: 0,
      testedReloadAfterDispose: false,
    }
  },

  next(state): Array<Transition<FrameReloadModelState, FrameReloadAction>> {
    let transitions: Array<Transition<FrameReloadModelState, FrameReloadAction>> = []

    if (!state.disposed) {
      // 1. Start a reload (direct, with external signal, or pre-aborted)
      if (state.reloadsLeft > 0) {
        for (let kind of ['direct', 'withExternalSignal', 'preAborted'] as const) {
          let id = state.nextReloadId
          if (kind === 'preAborted') {
            // A pre-aborted direct navigation reload aborts the previous active reload and
            // settles immediately without calling resolveFrame.
            let nextReloads = setReload(abortActiveIfAny(state.reloads, state.activeReloadId), id, {
              phase: 'aborted',
              resolveCalled: false,
              hasExternalSignal: true,
              announced: true,
            })
            transitions.push({
              action: { type: 'startReload', kind },
              next: {
                ...state,
                activeReloadId: null,
                nextReloadId: id + 1,
                reloadsLeft: state.reloadsLeft - 1,
                reloads: nextReloads,
                reloadStartCount: state.reloadStartCount + 1,
                reloadCompleteCount: state.reloadCompleteCount + 1,
              },
            })
          } else {
            let nextReloads = setReload(abortActiveIfAny(state.reloads, state.activeReloadId), id, {
              phase: 'in_flight',
              resolveCalled: true,
              hasExternalSignal: kind === 'withExternalSignal',
              announced: true,
            })
            transitions.push({
              action: { type: 'startReload', kind },
              next: {
                ...state,
                activeReloadId: id,
                nextReloadId: id + 1,
                reloadsLeft: state.reloadsLeft - 1,
                reloads: nextReloads,
                reloadStartCount: state.reloadStartCount + 1,
              },
            })
          }
        }

        // 2. Start a reload whose reloadStart listener synchronously triggers another reload or dispose
        for (let hook of ['reload', 'dispose'] as const) {
          let id = state.nextReloadId
          if (hook === 'dispose') {
            let nextReloads = setReload(abortActiveIfAny(state.reloads, state.activeReloadId), id, {
              phase: 'aborted',
              resolveCalled: false,
              hasExternalSignal: false,
              announced: true,
            })
            transitions.push({
              action: { type: 'startWithReloadStartHook', hook },
              next: {
                ...state,
                disposed: true,
                activeReloadId: null,
                nextReloadId: id + 1,
                reloadsLeft: state.reloadsLeft - 1,
                reloads: nextReloads,
                reloadStartCount: state.reloadStartCount + 1,
              },
            })
          } else if (state.reloadsLeft >= 2) {
            // Reload `id` fires reloadStart -> listener synchronously starts `id + 1`.
            // `id` must be aborted WITHOUT calling resolveFrame; `id + 1` becomes active.
            let afterPrev = abortActiveIfAny(state.reloads, state.activeReloadId)
            let afterFirst = setReload(afterPrev, id, {
              phase: 'aborted',
              resolveCalled: false,
              hasExternalSignal: false,
              announced: true,
            })
            let afterSecond = setReload(afterFirst, id + 1, {
              phase: 'in_flight',
              resolveCalled: true,
              hasExternalSignal: false,
              announced: true,
            })
            transitions.push({
              action: { type: 'startWithReloadStartHook', hook },
              next: {
                ...state,
                activeReloadId: id + 1,
                nextReloadId: id + 2,
                reloadsLeft: state.reloadsLeft - 2,
                reloads: afterSecond,
                reloadStartCount: state.reloadStartCount + 2,
              },
            })
          }
        }

        // 3. Supersede an in-flight reload whose abort listener synchronously triggers reload or dispose
        if (state.activeReloadId !== null) {
          for (let hook of ['reload', 'dispose'] as const) {
            let id = state.nextReloadId
            if (hook === 'dispose') {
              // Reload `id` aborts activeReloadId -> abort listener calls dispose() ->
              // reload `id` must immediately return aborted without announcing or calling resolveFrame.
              let nextReloads = setReload(
                abortActiveIfAny(state.reloads, state.activeReloadId),
                id,
                {
                  phase: 'aborted',
                  resolveCalled: false,
                  hasExternalSignal: false,
                  announced: false,
                },
              )
              transitions.push({
                action: { type: 'supersedeWithAbortHook', hook },
                next: {
                  ...state,
                  disposed: true,
                  activeReloadId: null,
                  nextReloadId: id + 1,
                  reloadsLeft: state.reloadsLeft - 1,
                  reloads: nextReloads,
                },
              })
            } else if (state.reloadsLeft >= 2) {
              // Reload `id` aborts activeReloadId -> abort listener synchronously starts reload `id + 1`.
              // Reload `id + 1` is newer and MUST win; reload `id` must return aborted without overwriting it.
              let afterPrev = abortActiveIfAny(state.reloads, state.activeReloadId)
              let afterOuter = setReload(afterPrev, id, {
                phase: 'aborted',
                resolveCalled: false,
                hasExternalSignal: false,
                announced: false,
              })
              let afterInner = setReload(afterOuter, id + 1, {
                phase: 'in_flight',
                resolveCalled: true,
                hasExternalSignal: false,
                announced: true,
              })
              transitions.push({
                action: { type: 'supersedeWithAbortHook', hook },
                next: {
                  ...state,
                  activeReloadId: id + 1,
                  nextReloadId: id + 2,
                  reloadsLeft: state.reloadsLeft - 2,
                  reloads: afterInner,
                  reloadStartCount: state.reloadStartCount + 1,
                },
              })
            }
          }
        }
      }

      // 4. Complete, fail, or externally abort the active in-flight reload
      if (state.activeReloadId !== null) {
        let id = state.activeReloadId
        let active = state.reloads[id]
        if (active && active.phase === 'in_flight') {
          transitions.push({
            action: { type: 'resolveInFlight', id },
            next: {
              ...state,
              activeReloadId: null,
              reloads: setReload(state.reloads, id, { ...active, phase: 'resolved' }),
              renderedContent: `v${id}`,
              reloadCompleteCount: state.reloadCompleteCount + 1,
            },
          })

          transitions.push({
            action: { type: 'rejectInFlight', id },
            next: {
              ...state,
              activeReloadId: null,
              reloads: setReload(state.reloads, id, { ...active, phase: 'failed' }),
              reloadCompleteCount: state.reloadCompleteCount + 1,
            },
          })

          if (active.hasExternalSignal) {
            transitions.push({
              action: { type: 'externalAbort', id },
              next: {
                ...state,
                activeReloadId: null,
                reloads: setReload(state.reloads, id, { ...active, phase: 'aborted' }),
                reloadCompleteCount: state.reloadCompleteCount + 1,
              },
            })
          }
        }
      }

      // 5. Dispose the frame at any point
      transitions.push({
        action: { type: 'dispose' },
        next: {
          ...state,
          disposed: true,
          activeReloadId: null,
          reloads: abortActiveIfAny(state.reloads, state.activeReloadId),
        },
      })
    } else if (!state.testedReloadAfterDispose) {
      // 6. Attempt frame.reload() after dispose(): must return aborted without events or resolveFrame
      let id = state.nextReloadId
      transitions.push({
        action: { type: 'reloadAfterDispose' },
        next: {
          ...state,
          nextReloadId: id + 1,
          testedReloadAfterDispose: true,
          reloads: setReload(state.reloads, id, {
            phase: 'aborted',
            resolveCalled: false,
            hasExternalSignal: false,
            announced: false,
          }),
        },
      })
    }

    return transitions
  },

  invariants: {
    atMostOneInFlight: (state) =>
      Object.values(state.reloads).filter((rec) => rec.phase === 'in_flight').length <= 1,
    activeReloadMatchesInFlight: (state) =>
      state.activeReloadId === null
        ? Object.values(state.reloads).every((rec) => rec.phase !== 'in_flight')
        : state.reloads[state.activeReloadId]?.phase === 'in_flight',
    renderedContentWasResolved: (state) =>
      state.renderedContent === 'initial' ||
      state.reloads[Number(state.renderedContent.slice(1))]?.phase === 'resolved',
    announcedMatchesStartCount: (state) =>
      Object.values(state.reloads).filter((rec) => rec.announced).length === state.reloadStartCount,
    resolveOnlyWhenAnnounced: (state) =>
      Object.values(state.reloads).every((rec) => !rec.resolveCalled || rec.announced),
    disposedHasNoActiveReload: (state) => !state.disposed || state.activeReloadId === null,
    completeCountNeverExceedsStartCount: (state) =>
      state.reloadCompleteCount <= state.reloadStartCount,
  },

  liveness: {
    allReloadsEventuallySettle: {
      kind: 'leadsTo',
      when: (state) => state.activeReloadId !== null,
      eventually: (state) =>
        state.activeReloadId === null &&
        Object.values(state.reloads).every((rec) => rec.phase !== 'in_flight'),
    },
  },
}

// --- Deterministic browser replay driver against real run() / createFrame() ---

interface LiveReloadHandle {
  settled: PromiseWithResolvers<{ ok: true; signal: AbortSignal } | { ok: false; error: unknown }>
  resolveFrameCalled: boolean
  announced: boolean
  deferred: PromiseWithResolvers<string>
  externalController?: AbortController
  abortHook?: () => void
}

async function replayFrameReloadTrace(
  trace: Array<TraceStep<FrameReloadModelState, FrameReloadAction>>,
  traceIndex: number,
): Promise<void> {
  document.body.innerHTML = '<main>initial</main>'

  let isDisposed = false
  let reloadStartCount = 0
  let reloadCompleteCount = 0
  let eventsAfterDispose = 0
  let resolveCallsAfterDispose = 0
  let resolveCallsWhenAborted = 0

  let pendingStartHook: (() => void) | undefined
  let liveReloads = new Map<number, LiveReloadHandle>()
  let announcedFinished: Array<Promise<unknown>> = []
  let expectedNextId = 1

  let app = run({
    loadModule: mock.fn(),
    resolveFrame(src, options) {
      let id = Number(new URL(src, document.baseURI).searchParams.get('id'))
      let handle = liveReloads.get(id)
      if (handle) handle.resolveFrameCalled = true
      if (isDisposed) resolveCallsAfterDispose++
      if (options?.signal?.aborted) resolveCallsWhenAborted++
      if (isDisposed || options?.signal?.aborted) {
        return `<!doctype html><html><head></head><body><main>stale-v${id}</main></body></html>`
      }
      if (options?.signal) {
        options.signal.addEventListener(
          'abort',
          () => {
            let hook = handle?.abortHook
            if (handle) handle.abortHook = undefined
            hook?.()
            handle?.deferred.resolve(
              `<!doctype html><html><head></head><body><main>stale-v${id}</main></body></html>`,
            )
          },
          { once: true },
        )
      }
      return handle
        ? handle.deferred.promise
        : '<!doctype html><html><head></head><body><main>unexpected</main></body></html>'
    },
  })

  // Suppress expected app error events from rejected resolveFrame calls
  app.addEventListener('error', () => {})

  await app.ready()
  let top = app.frames.top

  top.addEventListener('reloadStart', (event) => {
    if (isDisposed) eventsAfterDispose++
    else reloadStartCount++
    let id = Number(new URL(event.src, document.baseURI).searchParams.get('id'))
    let handle = liveReloads.get(id)
    if (handle) handle.announced = true
    announcedFinished.push(event.finished.catch(() => {}))
    let hook = pendingStartHook
    pendingStartHook = undefined
    hook?.()
  })

  top.addEventListener('reloadComplete', () => {
    if (isDisposed) eventsAfterDispose++
    else reloadCompleteCount++
  })

  function launchReload(
    id: number,
    options: { externalController?: AbortController; useNavigation?: boolean } = {},
  ): LiveReloadHandle {
    let deferred = Promise.withResolvers<string>()
    let settled = Promise.withResolvers<
      { ok: true; signal: AbortSignal } | { ok: false; error: unknown }
    >()
    let handle: LiveReloadHandle = {
      settled,
      resolveFrameCalled: false,
      announced: false,
      deferred,
      externalController: options.externalController,
    }
    liveReloads.set(id, handle)

    let src = `/frame?id=${id}`
    let promise: Promise<AbortSignal>
    if (options.useNavigation) {
      top.src = src
      let transition = reloadFrameForNavigation(top, {
        signal: options.externalController?.signal,
      })
      void transition.committed.catch(() => {})
      promise = transition.finished.then((res) => res.signal)
    } else {
      promise = top.reload({ src })
    }
    void promise.then(
      (signal) => settled.resolve({ ok: true, signal }),
      (error) => settled.resolve({ ok: false, error }),
    )
    return handle
  }

  function disposeApp(): void {
    if (isDisposed) return
    isDisposed = true
    app.dispose()
  }

  let actionLog: string[] = []

  try {
    for (let stepIdx = 1; stepIdx < trace.length; stepIdx++) {
      let { action, state } = trace[stepIdx]
      if (!action) continue
      let prevState = trace[stepIdx - 1].state
      actionLog.push(action.type)
      let ctx = `trace #${traceIndex} step ${stepIdx} (${actionLog.join(' -> ')})`

      switch (action.type) {
        case 'startReload': {
          let prevActiveId = prevState.activeReloadId
          let id = expectedNextId++
          if (action.kind === 'preAborted') {
            let controller = new AbortController()
            controller.abort()
            let handle = launchReload(id, { externalController: controller, useNavigation: true })
            let outcome = await handle.settled.promise
            assert.equal(outcome.ok, true, `${ctx}: pre-aborted reload should resolve with signal`)
            if (outcome.ok) {
              assert.equal(outcome.signal.aborted, true, `${ctx}: expected aborted signal`)
            }
          } else if (action.kind === 'withExternalSignal') {
            let controller = new AbortController()
            launchReload(id, { externalController: controller, useNavigation: true })
          } else {
            launchReload(id)
          }
          if (prevActiveId !== null) {
            let prevOutcome = await liveReloads.get(prevActiveId)!.settled.promise
            assert.equal(prevOutcome.ok, true, `${ctx}: superseded reload should settle`)
            if (prevOutcome.ok) {
              assert.equal(
                prevOutcome.signal.aborted,
                true,
                `${ctx}: superseded reload should be aborted`,
              )
            }
          }
          break
        }

        case 'startWithReloadStartHook': {
          let prevActiveId = prevState.activeReloadId
          let id = expectedNextId++
          let hookId = action.hook === 'reload' ? expectedNextId++ : undefined
          pendingStartHook = () => {
            if (action.hook === 'dispose') {
              disposeApp()
            } else {
              launchReload(hookId!)
            }
          }
          let handle = launchReload(id)
          let outcome = await handle.settled.promise
          assert.equal(outcome.ok, true, `${ctx}: superseded/disposed reload should resolve`)
          if (outcome.ok) {
            assert.equal(outcome.signal.aborted, true, `${ctx}: expected aborted signal`)
          }
          if (prevActiveId !== null) {
            let prevOutcome = await liveReloads.get(prevActiveId)!.settled.promise
            assert.equal(prevOutcome.ok, true, `${ctx}: superseded reload should settle`)
            if (prevOutcome.ok) {
              assert.equal(
                prevOutcome.signal.aborted,
                true,
                `${ctx}: superseded reload should be aborted`,
              )
            }
          }
          break
        }

        case 'supersedeWithAbortHook': {
          let prevId = prevState.activeReloadId!
          let prevHandle = liveReloads.get(prevId)!
          let id = expectedNextId++
          let hookId = action.hook === 'reload' ? expectedNextId++ : undefined
          prevHandle.abortHook = () => {
            if (action.hook === 'dispose') {
              disposeApp()
            } else {
              launchReload(hookId!)
            }
          }
          let outerHandle = launchReload(id)
          let outerOutcome = await outerHandle.settled.promise
          assert.equal(outerOutcome.ok, true, `${ctx}: outer reload should resolve aborted`)
          if (outerOutcome.ok) {
            assert.equal(
              outerOutcome.signal.aborted,
              true,
              `${ctx}: outer reload should be aborted after re-entrant ${action.hook}`,
            )
          }
          let prevOutcome = await prevHandle.settled.promise
          assert.equal(prevOutcome.ok, true, `${ctx}: superseded reload should settle`)
          if (prevOutcome.ok) {
            assert.equal(
              prevOutcome.signal.aborted,
              true,
              `${ctx}: superseded reload should be aborted`,
            )
          }
          break
        }

        case 'resolveInFlight': {
          let handle = liveReloads.get(action.id)!
          handle.deferred.resolve(
            `<!doctype html><html><head></head><body><main>v${action.id}</main></body></html>`,
          )
          let outcome = await handle.settled.promise
          assert.equal(outcome.ok, true, `${ctx}: expected reload ${action.id} to resolve`)
          if (outcome.ok) {
            assert.equal(outcome.signal.aborted, false, `${ctx}: expected non-aborted signal`)
          }
          break
        }

        case 'rejectInFlight': {
          let handle = liveReloads.get(action.id)!
          handle.deferred.reject(new Error(`boom-${action.id}`))
          let outcome = await handle.settled.promise
          assert.equal(outcome.ok, false, `${ctx}: expected reload ${action.id} to reject`)
          break
        }

        case 'externalAbort': {
          let handle = liveReloads.get(action.id)!
          handle.externalController!.abort()
          let outcome = await handle.settled.promise
          assert.equal(outcome.ok, true, `${ctx}: externally aborted reload should resolve`)
          if (outcome.ok) {
            assert.equal(outcome.signal.aborted, true, `${ctx}: expected aborted signal`)
          }
          break
        }

        case 'dispose': {
          disposeApp()
          if (prevState.activeReloadId !== null) {
            let prevHandle = liveReloads.get(prevState.activeReloadId)!
            let outcome = await prevHandle.settled.promise
            assert.equal(outcome.ok, true, `${ctx}: disposed active reload should resolve`)
            if (outcome.ok) {
              assert.equal(outcome.signal.aborted, true, `${ctx}: expected aborted signal`)
            }
          }
          break
        }

        case 'reloadAfterDispose': {
          let id = expectedNextId++
          let handle = launchReload(id)
          let outcome = await handle.settled.promise
          assert.equal(outcome.ok, true, `${ctx}: reload after dispose should resolve`)
          if (outcome.ok) {
            assert.equal(
              outcome.signal.aborted,
              true,
              `${ctx}: reload after dispose must return an aborted signal`,
            )
          }
          break
        }
      }

      // Assert core invariants after every transition
      assert.equal(eventsAfterDispose, 0, `${ctx}: event dispatched on disposed frame`)
      assert.equal(resolveCallsAfterDispose, 0, `${ctx}: resolveFrame called on disposed frame`)
      assert.equal(
        resolveCallsWhenAborted,
        0,
        `${ctx}: resolveFrame called with an already-aborted signal`,
      )
      assert.equal(
        document.querySelector('main')?.textContent,
        state.renderedContent,
        `${ctx}: rendered DOM content mismatch`,
      )
      assert.equal(reloadStartCount, state.reloadStartCount, `${ctx}: reloadStart count mismatch`)
      assert.equal(
        reloadCompleteCount,
        state.reloadCompleteCount,
        `${ctx}: reloadComplete count mismatch`,
      )

      // Verify per-reload resolveFrame and reloadStart parity
      for (let [rawId, rec] of Object.entries(state.reloads)) {
        let handle = liveReloads.get(Number(rawId))
        assert.ok(handle, `${ctx}: missing live handle for reload ${rawId}`)
        assert.equal(
          handle.resolveFrameCalled,
          rec.resolveCalled,
          `${ctx}: resolveFrameCalled mismatch for reload ${rawId} (action=${JSON.stringify(action)}, actual=${handle.resolveFrameCalled}, expected=${rec.resolveCalled})`,
        )
        assert.equal(
          handle.announced,
          rec.announced,
          `${ctx}: reloadStart announced mismatch for reload ${rawId}`,
        )
      }
    }
    await Promise.all(announcedFinished)
  } finally {
    disposeApp()
  }
}

describe('frame reload formal model', () => {
  it('exhaustively verifies frame reload safety invariants and liveness', () => {
    let result = checkModel(frameReloadModel)
    assert.equal(result.ok, true, `Unexpected violation: ${JSON.stringify(result.violation)}`)
    assert.ok(result.stats.distinctStates > 50)
  })

  it('replays 100% of reachable transitions against real createFrame() / run()', async () => {
    let result = checkModel(frameReloadModel)
    assert.equal(result.ok, true)

    let traces = extractTransitionCoveringTraces(result.graph)
    assert.ok(traces.length > 0)

    let covered = new Set<string>()
    for (let i = 0; i < traces.length; i++) {
      for (let step of traces[i].slice(1)) {
        let act = step.action!
        let key =
          'hook' in act
            ? `${act.type}:${act.hook}`
            : 'kind' in act
              ? `${act.type}:${act.kind}`
              : act.type
        covered.add(key)
      }
      await replayFrameReloadTrace(traces[i], i)
    }

    for (let required of [
      'startReload:direct',
      'startReload:withExternalSignal',
      'startReload:preAborted',
      'supersedeWithAbortHook:reload',
      'supersedeWithAbortHook:dispose',
      'startWithReloadStartHook:reload',
      'startWithReloadStartHook:dispose',
      'resolveInFlight',
      'rejectInFlight',
      'externalAbort',
      'dispose',
      'reloadAfterDispose',
    ]) {
      assert.ok(covered.has(required), `Expected traces to cover "${required}"`)
    }
  })

  it('does not mutate frame.src when reload({ src }) is called after dispose', async () => {
    document.body.innerHTML = '<main>initial</main>'
    let app = run({
      loadModule: mock.fn(),
      resolveFrame: () => '<!doctype html><html><head></head><body><main>next</main></body></html>',
    })
    await app.ready()
    let originalSrc = app.frames.top.src
    app.dispose()

    let signal = await app.frames.top.reload({ src: '/mutated' })
    assert.equal(signal.aborted, true)
    assert.equal(app.frames.top.src, originalSrc)
  })

  it('settles an inherited reload when a client-mounted Frame switches src', async () => {
    document.body.innerHTML = '<main>initial</main>'

    let setChildSrc: ((src: string) => void) | undefined
    let childV1 = Promise.withResolvers<string>()
    let childV2 = Promise.withResolvers<string>()
    let parentReload = Promise.withResolvers<string>()
    let childV2Requested = Promise.withResolvers<void>()

    function Host(handle: Handle) {
      let src = '/child-v1'
      setChildSrc = (nextSrc: string) => {
        src = nextSrc
        handle.update()
      }
      return () => jsx('main', { children: jsx(Frame, { name: 'child', src }) })
    }

    let app = run({
      loadModule: mock.fn(),
      resolveFrame(src) {
        if (src === '/mount') return jsx(Host, {})
        if (src === '/child-v1') return childV1.promise
        if (src === '/child-v2') {
          childV2Requested.resolve()
          return childV2.promise
        }
        if (src === '/parent-next') return parentReload.promise
        return '<p>unexpected</p>'
      },
    })

    try {
      await app.ready()
      let mountPromise = app.frames.top.reload({ src: '/mount' })
      childV1.resolve('<p>child v1</p>')
      await mountPromise
      assert.equal(document.querySelector('main')?.textContent, 'child v1')

      // Start an ancestor reload on the root frame -> child enters inherited reload state
      let child = app.frames.get('child')!
      let inheritedFinished: Promise<AbortSignal> | undefined
      let reloadCompleteFired = false
      child.addEventListener('reloadStart', (event) => {
        inheritedFinished = event.finished
      })
      child.addEventListener('reloadComplete', () => {
        reloadCompleteFired = true
      })

      let parentPromise = app.frames.top.reload({ src: '/parent-next' })
      assert.ok(inheritedFinished !== undefined, 'child should inherit ancestor reload')

      // Switch client-mounted Frame src while ancestor reload is still pending
      setChildSrc!('/child-v2')
      await childV2Requested.promise

      // The superseded inherited reload must settle as aborted without waiting for parentReload
      let inheritedSignal = await inheritedFinished
      assert.equal(inheritedSignal.aborted, true)
      assert.equal(reloadCompleteFired, true)

      childV2.resolve('<p>child v2</p>')
      parentReload.resolve(
        '<!doctype html><html><head></head><body><main>parent done</main></body></html>',
      )
      await parentPromise
    } finally {
      app.dispose()
    }
  })

  it('handles synchronous reload() and dispose() triggered from reloadComplete listeners', async () => {
    document.body.innerHTML = '<main>initial</main>'
    let v1 = Promise.withResolvers<string>()
    let v2 = Promise.withResolvers<string>()
    let app = run({
      loadModule: mock.fn(),
      resolveFrame(src) {
        if (src.includes('id=1')) return v1.promise
        return v2.promise
      },
    })
    await app.ready()

    let chained: Promise<AbortSignal> | undefined
    let textOnFirstComplete: string | null = null
    app.frames.top.addEventListener(
      'reloadComplete',
      () => {
        textOnFirstComplete = document.querySelector('main')?.textContent ?? null
        chained = app.frames.top.reload({ src: '/frame?id=2' })
      },
      { once: true },
    )

    try {
      let first = app.frames.top.reload({ src: '/frame?id=1' })
      v1.resolve('<!doctype html><html><head></head><body><main>v1</main></body></html>')
      // The reloadComplete listener synchronously started reload #2, so reload #1's signal aborts
      // once reload #2 takes ownership while reload #1's rendered DOM ('v1') was committed first.
      assert.equal((await first).aborted, true)
      assert.equal(textOnFirstComplete, 'v1')
      assert.ok(chained !== undefined)

      v2.resolve('<!doctype html><html><head></head><body><main>v2</main></body></html>')
      assert.equal((await chained).aborted, false)
      assert.equal(document.querySelector('main')?.textContent, 'v2')
    } finally {
      app.dispose()
    }
  })
})
