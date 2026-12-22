import * as assert from '@remix-run/assert'
import { describe, it, mock } from '@remix-run/test'

import {
  checkModel,
  extractTransitionCoveringTraces,
} from '../../../../scripts/utils/model-checker.ts'
import type { Model, TraceStep, Transition } from '../../../../scripts/utils/model-checker.ts'
import { navigate } from '../runtime/navigation.ts'
import type { NavigationEvent } from '../runtime/navigation.ts'
import { defaultResolveFrame, run } from '../runtime/run.ts'
import { trackUnhandledRejections } from './utils.ts'

// Formal model of client-side navigation interception in packages/component/src/runtime/run.ts:
//   - push / replace / traverse (Back) / same-document #hash navigations
//   - unrenderedEntries replacement upgrade (preventing duplicate broken history entries)
//   - needsFrameReload gating of #hash navigations
//   - server redirects (same-origin path redirects and same-path #hash redirects)
//   - earlier navigate listener calling event.preventDefault() while idle (portable across engines)
//   - independent frame.reload() superseding an in-flight navigation
//   - rmx:navigation listener synchronously starting a superseding navigation
//   - app.dispose() mid-navigation and post-dispose navigation

type NavPhase = 'in_flight' | 'resolved' | 'aborted' | 'failed'
type NavKind = 'push' | 'replace' | 'traverse' | 'hash'

interface HistoryEntryModel {
  key: string
  id: string
  path: string
}

interface NavRecord {
  phase: NavPhase
  kind: NavKind
  targetPath: string
  replacedHistory: boolean
  announced: boolean
  resolveCalled: boolean
  redirectedTo: string | null
}

interface NavigationModelState {
  disposed: boolean
  history: ReadonlyArray<HistoryEntryModel>
  currentIndex: number
  nextEntryId: number
  nextNavId: number
  opsLeft: number
  unrenderedIds: ReadonlyArray<string>
  needsFrameReload: boolean
  activeNavId: number | null
  navs: Readonly<Record<number, NavRecord>>
  renderedPath: string
  navEventCount: number
  testedPostDispose: boolean
}

type NavigationAction =
  | { type: 'navigate'; kind: 'push' | 'replace'; target: '/p1' | '/p2' }
  | { type: 'navigateBack' }
  | { type: 'navigateHash' }
  | { type: 'preventedNavigate' }
  | { type: 'resolveActive'; id: number; redirect: 'none' | 'path' | 'hash' }
  | { type: 'rejectActive'; id: number }
  | { type: 'independentFrameReload'; id: number }
  | { type: 'navListenerSupersede' }
  | { type: 'dispose' }
  | { type: 'navigateAfterDispose' }

function setNav(
  navs: Readonly<Record<number, NavRecord>>,
  id: number,
  record: NavRecord,
): Readonly<Record<number, NavRecord>> {
  return { ...navs, [id]: record }
}

function abortActiveNav(
  navs: Readonly<Record<number, NavRecord>>,
  activeId: number | null,
): Readonly<Record<number, NavRecord>> {
  if (activeId === null) return navs
  let rec = navs[activeId]
  if (!rec || rec.phase !== 'in_flight') return navs
  return setNav(navs, activeId, { ...rec, phase: 'aborted' })
}

function replaceAtIndex(
  history: ReadonlyArray<HistoryEntryModel>,
  index: number,
  path: string,
  id: string,
): ReadonlyArray<HistoryEntryModel> {
  return history.map((entry, idx) => (idx === index ? { ...entry, id, path } : entry))
}

function pruneUnrendered(
  history: ReadonlyArray<HistoryEntryModel>,
  unrenderedIds: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return unrenderedIds.filter((id) => history.some((entry) => entry.id === id))
}

function addUnrendered(
  history: ReadonlyArray<HistoryEntryModel>,
  unrenderedIds: ReadonlyArray<string>,
  id: string,
): ReadonlyArray<string> {
  let pruned = pruneUnrendered(history, unrenderedIds)
  return pruned.includes(id) ? pruned : [...pruned, id]
}

function stripHash(path: string): string {
  let idx = path.indexOf('#')
  return idx === -1 ? path : path.slice(0, idx)
}

const navigationModel: Model<NavigationModelState, NavigationAction> = {
  init(): NavigationModelState {
    return {
      disposed: false,
      history: [{ key: 'e0', id: 'id0', path: '/p0' }],
      currentIndex: 0,
      nextEntryId: 1,
      nextNavId: 1,
      opsLeft: 2,
      unrenderedIds: [],
      needsFrameReload: false,
      activeNavId: null,
      navs: {},
      renderedPath: '/p0',
      navEventCount: 0,
      testedPostDispose: false,
    }
  },

  next(state): Array<Transition<NavigationModelState, NavigationAction>> {
    let transitions: Array<Transition<NavigationModelState, NavigationAction>> = []
    let current = state.history[state.currentIndex]

    if (!state.disposed) {
      if (state.opsLeft > 0) {
        // 1. Push or replace navigation to a new path
        for (let kind of ['push', 'replace'] as const) {
          let target: '/p1' | '/p2' = current.path === '/p1' ? '/p2' : '/p1'
          let id = state.nextNavId
          let replacesUnrendered = kind === 'push' && state.unrenderedIds.includes(current.id)
          let replacedHistory = kind === 'replace' || replacesUnrendered

          let nextHistory: ReadonlyArray<HistoryEntryModel>
          let nextIndex: number
          let nextEntryId = state.nextEntryId + 1
          let newEntryId = `id${state.nextEntryId}`

          if (replacedHistory) {
            nextHistory = replaceAtIndex(state.history, state.currentIndex, target, newEntryId)
            nextIndex = state.currentIndex
          } else {
            let newKey = `e${state.nextEntryId}`
            nextHistory = [
              ...state.history.slice(0, state.currentIndex + 1),
              { key: newKey, id: newEntryId, path: target },
            ]
            nextIndex = state.currentIndex + 1
          }
          let nextUnrenderedIds = addUnrendered(nextHistory, state.unrenderedIds, newEntryId)

          let nextNavs = setNav(abortActiveNav(state.navs, state.activeNavId), id, {
            phase: 'in_flight',
            kind,
            targetPath: target,
            replacedHistory,
            announced: true,
            resolveCalled: true,
            redirectedTo: null,
          })

          transitions.push({
            action: { type: 'navigate', kind, target },
            next: {
              ...state,
              history: nextHistory,
              currentIndex: nextIndex,
              nextEntryId,
              nextNavId: id + 1,
              opsLeft: state.opsLeft - 1,
              unrenderedIds: nextUnrenderedIds,
              needsFrameReload: true,
              activeNavId: id,
              navs: nextNavs,
              navEventCount: state.navEventCount + 1,
            },
          })
        }

        // 2. Back traversal when there is a previous history entry
        if (state.currentIndex > 0) {
          let prevEntry = state.history[state.currentIndex - 1]
          let isHashOnlyBack =
            stripHash(prevEntry.path) === stripHash(current.path) && !state.needsFrameReload

          if (isHashOnlyBack) {
            transitions.push({
              action: { type: 'navigateBack' },
              next: {
                ...state,
                currentIndex: state.currentIndex - 1,
                opsLeft: state.opsLeft - 1,
              },
            })
          } else {
            let id = state.nextNavId
            let nextNavs = setNav(abortActiveNav(state.navs, state.activeNavId), id, {
              phase: 'in_flight',
              kind: 'traverse',
              targetPath: prevEntry.path,
              replacedHistory: false,
              announced: true,
              resolveCalled: true,
              redirectedTo: null,
            })

            transitions.push({
              action: { type: 'navigateBack' },
              next: {
                ...state,
                currentIndex: state.currentIndex - 1,
                nextNavId: id + 1,
                opsLeft: state.opsLeft - 1,
                needsFrameReload: true,
                activeNavId: id,
                navs: nextNavs,
                navEventCount: state.navEventCount + 1,
              },
            })
          }
        }

        // 3. Same-document #hash navigation (skips frame reload iff !needsFrameReload)
        if (!current.path.includes('#')) {
          let hashTarget = `${current.path}#h`
          let newKey = `e${state.nextEntryId}`
          let newEntryId = `id${state.nextEntryId}`

          if (!state.needsFrameReload) {
            let nextHistory = [
              ...state.history.slice(0, state.currentIndex + 1),
              { key: newKey, id: newEntryId, path: hashTarget },
            ]
            transitions.push({
              action: { type: 'navigateHash' },
              next: {
                ...state,
                history: nextHistory,
                currentIndex: state.currentIndex + 1,
                nextEntryId: state.nextEntryId + 1,
                opsLeft: state.opsLeft - 1,
                unrenderedIds: pruneUnrendered(nextHistory, state.unrenderedIds),
              },
            })
          } else {
            let id = state.nextNavId
            let replacesUnrendered = state.unrenderedIds.includes(current.id)
            let nextHistory = replacesUnrendered
              ? replaceAtIndex(state.history, state.currentIndex, hashTarget, newEntryId)
              : [
                  ...state.history.slice(0, state.currentIndex + 1),
                  { key: newKey, id: newEntryId, path: hashTarget },
                ]
            let nextIndex = replacesUnrendered ? state.currentIndex : state.currentIndex + 1
            let nextUnrenderedIds = addUnrendered(nextHistory, state.unrenderedIds, newEntryId)

            let nextNavs = setNav(abortActiveNav(state.navs, state.activeNavId), id, {
              phase: 'in_flight',
              kind: 'hash',
              targetPath: hashTarget,
              replacedHistory: replacesUnrendered,
              announced: true,
              resolveCalled: true,
              redirectedTo: null,
            })

            transitions.push({
              action: { type: 'navigateHash' },
              next: {
                ...state,
                history: nextHistory,
                currentIndex: nextIndex,
                nextEntryId: state.nextEntryId + 1,
                nextNavId: id + 1,
                opsLeft: state.opsLeft - 1,
                unrenderedIds: nextUnrenderedIds,
                needsFrameReload: true,
                activeNavId: id,
                navs: nextNavs,
                navEventCount: state.navEventCount + 1,
              },
            })
          }
        }

        // 4. An earlier navigate listener calls event.preventDefault() while idle:
        //    Scoped to activeNavId === null because Chromium aborts an in-flight NavigateEvent
        //    before dispatching a prevented navigation, whereas Firefox and WebKit leave the
        //    in-flight NavigateEvent active. In all engines, Remix must ignore the prevented
        //    event without throwing, mutating history/needsFrameReload, or emitting rmx:navigation.
        if (state.activeNavId === null) {
          transitions.push({
            action: { type: 'preventedNavigate' },
            next: {
              ...state,
              opsLeft: state.opsLeft - 1,
            },
          })
        }

        // 5. rmx:navigation listener synchronously triggers a superseding navigation
        if (state.activeNavId === null) {
          let id1 = state.nextNavId
          let id2 = id1 + 1
          let target1 = current.path === '/p1' ? '/p2' : '/p1'
          let target2 = target1 === '/p1' ? '/p2' : '/p1'
          let replaces1 = state.unrenderedIds.includes(current.id)

          // Because nav1 has not committed yet, its push was not committed when nav2 fires synchronously
          // inside rmx:navigation (which runs during nav1's navigate event before nav1 commits); nav2
          // replaces/pushes from the original entry.
          let key2 = replaces1 ? current.key : `e${state.nextEntryId}`
          let entryId2 = `id${state.nextEntryId}`
          let finalHistory = replaces1
            ? replaceAtIndex(state.history, state.currentIndex, target2, entryId2)
            : [
                ...state.history.slice(0, state.currentIndex + 1),
                { key: key2, id: entryId2, path: target2 },
              ]
          let finalIndex = replaces1 ? state.currentIndex : state.currentIndex + 1
          let finalUnrenderedIds = addUnrendered(finalHistory, state.unrenderedIds, entryId2)

          let afterFirst = setNav(state.navs, id1, {
            phase: 'aborted',
            kind: 'push',
            targetPath: target1,
            replacedHistory: replaces1,
            announced: true,
            resolveCalled: false,
            redirectedTo: null,
          })
          let afterSecond = setNav(afterFirst, id2, {
            phase: 'in_flight',
            kind: 'push',
            targetPath: target2,
            replacedHistory: replaces1,
            announced: true,
            resolveCalled: true,
            redirectedTo: null,
          })

          transitions.push({
            action: { type: 'navListenerSupersede' },
            next: {
              ...state,
              history: finalHistory,
              currentIndex: finalIndex,
              nextEntryId: state.nextEntryId + 1,
              nextNavId: id2 + 1,
              opsLeft: state.opsLeft - 1,
              unrenderedIds: finalUnrenderedIds,
              needsFrameReload: true,
              activeNavId: id2,
              navs: afterSecond,
              navEventCount: state.navEventCount + 2,
            },
          })
        }
      }

      // 6. Settle or interrupt the active in-flight navigation
      if (state.activeNavId !== null) {
        let id = state.activeNavId
        let active = state.navs[id]
        if (active && active.phase === 'in_flight') {
          for (let redirect of ['none', 'path', 'hash'] as const) {
            if (redirect === 'hash' && current.path.includes('#')) continue
            let finalPath =
              redirect === 'none'
                ? active.targetPath
                : redirect === 'path'
                  ? '/redir'
                  : `${stripHash(active.targetPath)}#sec`
            let nextHistory =
              redirect === 'none'
                ? state.history
                : replaceAtIndex(
                    state.history,
                    state.currentIndex,
                    finalPath,
                    `id${state.nextEntryId}`,
                  )
            let nextEntryId = redirect === 'none' ? state.nextEntryId : state.nextEntryId + 1
            let nextUnrenderedIds = pruneUnrendered(
              nextHistory,
              state.unrenderedIds.filter((entryId) => entryId !== current.id),
            )

            transitions.push({
              action: { type: 'resolveActive', id, redirect },
              next: {
                ...state,
                history: nextHistory,
                nextEntryId,
                unrenderedIds: nextUnrenderedIds,
                needsFrameReload: false,
                activeNavId: null,
                navs: setNav(state.navs, id, {
                  ...active,
                  phase: 'resolved',
                  redirectedTo: redirect === 'none' ? null : finalPath,
                }),
                renderedPath: finalPath,
              },
            })
          }

          transitions.push({
            action: { type: 'rejectActive', id },
            next: {
              ...state,
              activeNavId: null,
              navs: setNav(state.navs, id, { ...active, phase: 'failed' }),
            },
          })

          transitions.push({
            action: { type: 'independentFrameReload', id },
            next: {
              ...state,
              activeNavId: null,
              navs: setNav(state.navs, id, { ...active, phase: 'aborted' }),
            },
          })
        }
      }

      // 7. Dispose the app runtime at any point
      transitions.push({
        action: { type: 'dispose' },
        next: {
          ...state,
          disposed: true,
          activeNavId: null,
          navs: abortActiveNav(state.navs, state.activeNavId),
        },
      })
    } else if (!state.testedPostDispose) {
      transitions.push({
        action: { type: 'navigateAfterDispose' },
        next: {
          ...state,
          testedPostDispose: true,
        },
      })
    }

    return transitions
  },

  invariants: {
    atMostOneActiveNavigation: (state) =>
      Object.values(state.navs).filter((nav) => nav.phase === 'in_flight').length <= 1,

    activeNavMatchesInFlight: (state) =>
      state.activeNavId === null
        ? Object.values(state.navs).every((nav) => nav.phase !== 'in_flight')
        : state.navs[state.activeNavId]?.phase === 'in_flight',

    historyIndexInBounds: (state) =>
      state.currentIndex >= 0 && state.currentIndex < state.history.length,

    needsReloadWheneverInFlight: (state) =>
      state.activeNavId === null || state.needsFrameReload === true,

    renderedPathWasResolved: (state) =>
      state.renderedPath === '/p0' ||
      Object.values(state.navs).some(
        (nav) =>
          nav.phase === 'resolved' && (nav.redirectedTo ?? nav.targetPath) === state.renderedPath,
      ),

    unrenderedIdsInHistory: (state) =>
      state.unrenderedIds.every((id) => state.history.some((entry) => entry.id === id)),

    needsReloadWhenCurrentUnrendered: (state) =>
      !state.unrenderedIds.includes(state.history[state.currentIndex].id) ||
      state.needsFrameReload === true,

    disposedHasNoActiveNav: (state) => !state.disposed || state.activeNavId === null,
  },

  liveness: {
    allNavigationsEventuallySettle: {
      kind: 'leadsTo',
      when: (state) => state.activeNavId !== null,
      eventually: (state) =>
        state.activeNavId === null &&
        Object.values(state.navs).every((nav) => nav.phase !== 'in_flight'),
    },
  },
}

// --- Deterministic browser replay driver against real run() + Chromium window.navigation ---

function htmlPage(label: string): string {
  return `<!doctype html><html><head></head><body><main>${label}</main></body></html>`
}

function redirectedHtmlResponse(label: string, redirectedUrl: string): Response {
  let response = new Response(htmlPage(label), {
    headers: { 'Content-Type': 'text/html' },
  })
  Object.defineProperties(response, {
    redirected: { value: true },
    url: { value: redirectedUrl },
  })
  return response
}

function toPathnameAndHash(url: string): string {
  let parsed = new URL(url, window.location.origin)
  return parsed.pathname + parsed.hash
}

interface LiveNavHandle {
  navEvent?: NavigationEvent
  announced: PromiseWithResolvers<void>
  resolveEntered: PromiseWithResolvers<void>
  finishedOutcome: PromiseWithResolvers<
    { ok: true; signal: AbortSignal } | { ok: false; error: unknown }
  >
  resolveCalled: boolean
  resolveDeferred: PromiseWithResolvers<string | Response>
}

async function replayNavigationTrace(
  trace: Array<TraceStep<NavigationModelState, NavigationAction>>,
  traceIndex: number,
  flushAnimationFrames: () => void,
): Promise<void> {
  if (toPathnameAndHash(window.location.href) !== '/p0') {
    window.history.replaceState(null, '', '/p0')
  }
  document.body.innerHTML = '<main>/p0</main>'
  let baselineSheets = document.adoptedStyleSheets.length
  let modelKeyToRealKey = new Map<string, string>([['e0', window.navigation.currentEntry!.key]])

  let isDisposed = false
  let navEventCount = 0
  let eventsAfterDispose = 0
  let resolveCallsAfterDispose = 0
  let preventNextNavigate = false
  let pendingNavSupersedeTarget: string | undefined

  let liveNavs = new Map<number, LiveNavHandle>()
  let currentExpectedNavId = 0
  let nextNavId = 1

  // Earlier listener registered BEFORE run() to simulate an app unsaved-changes guard
  let earlyGuardController = new AbortController()
  window.navigation.addEventListener(
    'navigate',
    (event) => {
      if (preventNextNavigate) {
        preventNextNavigate = false
        event.preventDefault()
      }
    },
    { signal: earlyGuardController.signal },
  )

  let app = run({
    loadModule: mock.fn(),
    resolveFrame(src) {
      if (isDisposed) {
        resolveCallsAfterDispose++
        return htmlPage('disposed')
      }
      if (src.includes('independent')) {
        return htmlPage(document.querySelector('main')?.textContent ?? '/p0')
      }
      let handle = liveNavs.get(currentExpectedNavId)
      if (handle) {
        handle.resolveCalled = true
        handle.resolveEntered.resolve()
        return handle.resolveDeferred.promise
      }
      return htmlPage(toPathnameAndHash(src))
    },
  })
  app.addEventListener('error', () => {})

  let navListenerController = new AbortController()
  window.addEventListener(
    'rmx:navigation',
    (event) => {
      if (isDisposed) {
        eventsAfterDispose++
        return
      }
      navEventCount++
      let id = currentExpectedNavId
      let handle = liveNavs.get(id)
      if (handle) {
        handle.navEvent = event
        handle.announced.resolve()
        void event.finished.then(
          (signal) => handle.finishedOutcome.resolve({ ok: true, signal }),
          (error) => handle.finishedOutcome.resolve({ ok: false, error }),
        )
      }
      if (pendingNavSupersedeTarget !== undefined) {
        let nextTarget = pendingNavSupersedeTarget
        pendingNavSupersedeTarget = undefined
        let nextId = nextNavId++
        let nextHandle = createLiveNavHandle()
        liveNavs.set(nextId, nextHandle)
        currentExpectedNavId = nextId
        failHandleOnReject(nextHandle, navigate(nextTarget, { history: 'push' }))
      }
    },
    { signal: navListenerController.signal },
  )

  function createLiveNavHandle(): LiveNavHandle {
    return {
      announced: Promise.withResolvers<void>(),
      resolveEntered: Promise.withResolvers<void>(),
      finishedOutcome: Promise.withResolvers<
        { ok: true; signal: AbortSignal } | { ok: false; error: unknown }
      >(),
      resolveCalled: false,
      resolveDeferred: Promise.withResolvers<string | Response>(),
    }
  }

  function failHandleOnReject(
    handle: LiveNavHandle,
    promise: Promise<unknown> | undefined,
    expectResolve = true,
  ): void {
    if (!promise) return
    void promise.catch((error) => {
      handle.announced.reject(error)
      if (expectResolve) handle.resolveEntered.reject(error)
    })
  }

  function disposeAll(): void {
    if (!isDisposed) {
      isDisposed = true
      app.dispose()
    }
    earlyGuardController.abort()
    navListenerController.abort()
  }

  let actionLog: string[] = []
  let errors: unknown[] = []
  let onError = (e: ErrorEvent) => errors.push(e.error)
  window.addEventListener('error', onError)

  try {
    await app.ready()

    for (let stepIdx = 1; stepIdx < trace.length; stepIdx++) {
      let { action, state } = trace[stepIdx]
      if (!action) continue
      let prevState = trace[stepIdx - 1].state
      actionLog.push(action.type)
      let ctx = `trace #${traceIndex} step ${stepIdx} (${actionLog.join(' -> ')})`

      switch (action.type) {
        case 'navigate': {
          let id = nextNavId++
          let handle = createLiveNavHandle()
          liveNavs.set(id, handle)
          currentExpectedNavId = id
          let prevActiveId = prevState.activeNavId

          failHandleOnReject(handle, navigate(action.target, { history: action.kind }))
          await handle.announced.promise
          await handle.resolveEntered.promise

          if (prevActiveId !== null) {
            let prevOutcome = await liveNavs.get(prevActiveId)!.finishedOutcome.promise
            assert.equal(prevOutcome.ok, true, `${ctx}: superseded nav should resolve`)
            if (prevOutcome.ok) {
              assert.equal(prevOutcome.signal.aborted, true, `${ctx}: superseded nav must abort`)
            }
          }
          break
        }

        case 'navigateBack': {
          let prevEntry = prevState.history[prevState.currentIndex - 1]
          let curEntry = prevState.history[prevState.currentIndex]
          let isHashOnlyBack =
            stripHash(prevEntry.path) === stripHash(curEntry.path) && !prevState.needsFrameReload

          if (isHashOnlyBack) {
            let t = window.navigation.back()
            void t.committed?.catch(() => {})
            await t.finished
          } else {
            let id = nextNavId++
            let handle = createLiveNavHandle()
            liveNavs.set(id, handle)
            currentExpectedNavId = id
            let prevActiveId = prevState.activeNavId

            let t = window.navigation.back()
            void t.committed?.catch(() => {})
            failHandleOnReject(handle, t.finished)
            await handle.announced.promise
            await handle.resolveEntered.promise

            if (prevActiveId !== null) {
              let prevOutcome = await liveNavs.get(prevActiveId)!.finishedOutcome.promise
              assert.equal(prevOutcome.ok, true, `${ctx}: superseded nav should resolve`)
              if (prevOutcome.ok) {
                assert.equal(prevOutcome.signal.aborted, true, `${ctx}: superseded nav must abort`)
              }
            }
          }
          break
        }

        case 'navigateHash': {
          let targetHash = `${prevState.history[prevState.currentIndex].path}#h`
          if (!prevState.needsFrameReload) {
            await navigate(targetHash, { history: 'push' })
          } else {
            let id = nextNavId++
            let handle = createLiveNavHandle()
            liveNavs.set(id, handle)
            currentExpectedNavId = id
            let prevActiveId = prevState.activeNavId

            failHandleOnReject(handle, navigate(targetHash, { history: 'push' }))
            await handle.announced.promise
            await handle.resolveEntered.promise

            if (prevActiveId !== null) {
              let prevOutcome = await liveNavs.get(prevActiveId)!.finishedOutcome.promise
              assert.equal(prevOutcome.ok, true, `${ctx}: superseded nav should resolve`)
              if (prevOutcome.ok) {
                assert.equal(prevOutcome.signal.aborted, true, `${ctx}: superseded nav must abort`)
              }
            }
          }
          break
        }

        case 'preventedNavigate': {
          preventNextNavigate = true
          await navigate('/blocked', { history: 'push' }).catch(() => {})
          break
        }

        case 'navListenerSupersede': {
          let currentPath = prevState.history[prevState.currentIndex].path
          let target1 = currentPath === '/p1' ? '/p2' : '/p1'
          let target2 = target1 === '/p1' ? '/p2' : '/p1'
          let id1 = nextNavId++
          let handle1 = createLiveNavHandle()
          liveNavs.set(id1, handle1)
          currentExpectedNavId = id1
          pendingNavSupersedeTarget = target2

          failHandleOnReject(handle1, navigate(target1, { history: 'push' }), false)
          await handle1.announced.promise
          let outcome1 = await handle1.finishedOutcome.promise
          assert.equal(outcome1.ok, true, `${ctx}: superseded nav1 should resolve`)
          if (outcome1.ok) {
            assert.equal(outcome1.signal.aborted, true, `${ctx}: superseded nav1 must abort`)
          }
          let handle2 = liveNavs.get(id1 + 1)!
          await handle2.announced.promise
          await handle2.resolveEntered.promise
          break
        }

        case 'resolveActive': {
          let handle = liveNavs.get(action.id)!
          let nav = state.navs[action.id]
          if (action.redirect === 'none') {
            handle.resolveDeferred.resolve(htmlPage(nav.targetPath))
          } else {
            let redirectedUrl = new URL(nav.redirectedTo!, window.location.origin).href
            handle.resolveDeferred.resolve(redirectedHtmlResponse(nav.redirectedTo!, redirectedUrl))
          }
          let outcome = await handle.finishedOutcome.promise
          assert.equal(outcome.ok, true, `${ctx}: resolved nav should resolve`)
          if (outcome.ok) {
            assert.equal(outcome.signal.aborted, false, `${ctx}: resolved nav must not be aborted`)
          }
          break
        }

        case 'rejectActive': {
          let handle = liveNavs.get(action.id)!
          handle.resolveDeferred.reject(new Error(`nav-${action.id}-failed`))
          let outcome = await handle.finishedOutcome.promise
          assert.equal(outcome.ok, false, `${ctx}: failed nav should reject`)
          break
        }

        case 'independentFrameReload': {
          let handle = liveNavs.get(action.id)!
          await app.frames.top.reload({ src: '/independent' })
          let outcome = await handle.finishedOutcome.promise
          assert.equal(outcome.ok, true, `${ctx}: frame-reload-interrupted nav should resolve`)
          if (outcome.ok) {
            assert.equal(outcome.signal.aborted, true, `${ctx}: interrupted nav must abort`)
          }
          break
        }

        case 'dispose': {
          isDisposed = true
          app.dispose()
          if (prevState.activeNavId !== null) {
            let outcome = await liveNavs.get(prevState.activeNavId)!.finishedOutcome.promise
            assert.equal(outcome.ok, true, `${ctx}: disposed nav should resolve`)
            if (outcome.ok) {
              assert.equal(outcome.signal.aborted, true, `${ctx}: disposed nav must abort`)
            }
          }
          break
        }

        case 'navigateAfterDispose': {
          // Intercept/prevent the browser's native full-page navigation after verifying Remix's listener is gone
          let guard = new AbortController()
          window.navigation.addEventListener(
            'navigate',
            (event) => {
              event.preventDefault()
            },
            { signal: guard.signal },
          )
          await navigate('/after-dispose', { history: 'replace' }).catch(() => {})
          guard.abort()
          break
        }
      }

      // Assert invariants after every step
      assert.deepEqual(errors, [], `${ctx}: unexpected uncaught window errors`)
      assert.equal(eventsAfterDispose, 0, `${ctx}: rmx:navigation fired after dispose`)
      assert.equal(resolveCallsAfterDispose, 0, `${ctx}: resolveFrame called after dispose`)
      assert.equal(navEventCount, state.navEventCount, `${ctx}: rmx:navigation count mismatch`)
      if (!state.disposed) {
        let modelEntry = state.history[state.currentIndex]
        let realKey = window.navigation.currentEntry!.key
        if (!modelKeyToRealKey.has(modelEntry.key)) {
          // A brand-new model history entry must have a distinct browser history entry key
          assert.ok(
            !Array.from(modelKeyToRealKey.values()).includes(realKey),
            `${ctx}: expected new browser history entry key for pushed entry ${modelEntry.key}`,
          )
          modelKeyToRealKey.set(modelEntry.key, realKey)
        }
        assert.equal(
          toPathnameAndHash(window.location.href),
          modelEntry.path,
          `${ctx}: browser URL mismatch`,
        )
        assert.equal(
          realKey,
          modelKeyToRealKey.get(modelEntry.key),
          `${ctx}: history entry key mismatch (unrenderedEntry replace / traversal check)`,
        )
        assert.equal(
          document.querySelector('main')?.textContent,
          state.renderedPath,
          `${ctx}: rendered DOM mismatch`,
        )
        if (action.type === 'resolveActive') {
          assert.equal(
            toPathnameAndHash(app.frames.top.src),
            modelEntry.path,
            `${ctx}: top frame src mismatch after resolve`,
          )
        }
      }

      // Verify per-navigation resolveFrame, announcement, destination, and navigationType parity
      for (let [rawId, rec] of Object.entries(state.navs)) {
        let handle = liveNavs.get(Number(rawId))
        assert.ok(handle, `${ctx}: missing live handle for nav ${rawId}`)
        assert.equal(
          handle.resolveCalled,
          rec.resolveCalled,
          `${ctx}: resolveCalled mismatch for nav ${rawId}`,
        )
        assert.equal(
          Boolean(handle.navEvent),
          rec.announced,
          `${ctx}: announced mismatch for nav ${rawId}`,
        )
        if (handle.navEvent) {
          assert.equal(
            toPathnameAndHash(handle.navEvent.to),
            rec.targetPath,
            `${ctx}: navEvent.to mismatch for nav ${rawId}`,
          )
          let expectedNavType: NavigationType =
            rec.kind === 'traverse' ? 'traverse' : rec.replacedHistory ? 'replace' : 'push'
          assert.equal(
            handle.navEvent.navigationType,
            expectedNavType,
            `${ctx}: navEvent.navigationType mismatch for nav ${rawId}`,
          )
        }
      }
    }
  } finally {
    window.removeEventListener('error', onError)
    disposeAll()
    // Flush scheduled scroll-style cleanup frames deterministically without waiting on real vsync
    flushAnimationFrames()
  }

  assert.equal(
    document.adoptedStyleSheets.length,
    baselineSheets,
    `trace #${traceIndex}: leaked scroll workaround stylesheets`,
  )
}

function classifyTransition(
  prev: NavigationModelState,
  action: NavigationAction,
): { actionClass: string; protocolClass: string } {
  let actionClass: string
  if (action.type === 'navigate') {
    actionClass = `navigate:${action.kind}`
  } else if (action.type === 'resolveActive') {
    actionClass = `resolveActive:${action.redirect}`
  } else if (action.type === 'navigateHash') {
    actionClass = prev.needsFrameReload ? 'navigateHash:reload' : 'navigateHash:skip'
  } else if (action.type === 'navigateBack') {
    let prevEntry = prev.history[prev.currentIndex - 1]
    let curEntry = prev.history[prev.currentIndex]
    let isHashOnly =
      stripHash(prevEntry.path) === stripHash(curEntry.path) && !prev.needsFrameReload
    actionClass = isHashOnly ? 'navigateBack:hash' : 'navigateBack:full'
  } else {
    actionClass = action.type
  }

  let prevActive = prev.activeNavId !== null ? 'active' : 'idle'
  let prevReload = prev.needsFrameReload ? 'dirty' : 'clean'
  let prevUnrendered = prev.unrenderedIds.includes(prev.history[prev.currentIndex].id)
    ? 'unrendered'
    : 'rendered'

  return {
    actionClass,
    protocolClass: `${prevActive}:${prevReload}:${prevUnrendered}:${actionClass}`,
  }
}

// Greedy weighted set-cover over transition-covering traces: covers 100% of reachable protocol
// transition classes (control state x action) while keeping total browser history mutations well
// under WebKit's 100-per-10s and Firefox's 100-per-30s history update rate limits.
function selectProtocolCoveringTraces(
  allTraces: Array<Array<TraceStep<NavigationModelState, NavigationAction>>>,
): {
  selected: Array<Array<TraceStep<NavigationModelState, NavigationAction>>>
  totalProtocolClasses: number
  coveredProtocolClasses: Set<string>
} {
  let traceClasses = allTraces.map((trace) => {
    let classes = new Set<string>()
    for (let stepIdx = 1; stepIdx < trace.length; stepIdx++) {
      let { protocolClass } = classifyTransition(trace[stepIdx - 1].state, trace[stepIdx].action!)
      classes.add(protocolClass)
    }
    return classes
  })

  let universe = new Set<string>()
  for (let classes of traceClasses) {
    for (let c of classes) universe.add(c)
  }

  let covered = new Set<string>()
  let selected: Array<Array<TraceStep<NavigationModelState, NavigationAction>>> = []
  let used = new Set<number>()

  while (covered.size < universe.size) {
    let bestIdx = -1
    let bestScore = -1
    for (let i = 0; i < allTraces.length; i++) {
      if (used.has(i)) continue
      let gain = 0
      for (let c of traceClasses[i]) {
        if (!covered.has(c)) gain++
      }
      if (gain === 0) continue
      // Prefer more newly covered protocol classes per trace step
      let score = gain / allTraces[i].length
      if (score > bestScore) {
        bestScore = score
        bestIdx = i
      }
    }
    if (bestIdx === -1) break
    used.add(bestIdx)
    selected.push(allTraces[bestIdx])
    for (let c of traceClasses[bestIdx]) covered.add(c)
  }

  return {
    selected,
    totalProtocolClasses: universe.size,
    coveredProtocolClasses: covered,
  }
}

describe('navigation formal model', () => {
  it('exhaustively verifies navigation safety invariants and liveness', () => {
    let result = checkModel(navigationModel)
    assert.equal(result.ok, true, `Unexpected violation: ${JSON.stringify(result.violation)}`)
    assert.ok(result.stats.distinctStates > 50)
  })

  it('replays 100% of reachable protocol transition classes against real run() and Navigation API', async (t) => {
    let getUnhandledRejections = trackUnhandledRejections(t)
    let result = checkModel(navigationModel)
    assert.equal(result.ok, true)

    let allTraces = extractTransitionCoveringTraces(result.graph)
    assert.ok(allTraces.length > 0)
    let {
      selected: traces,
      totalProtocolClasses,
      coveredProtocolClasses,
    } = selectProtocolCoveringTraces(allTraces)
    assert.equal(
      coveredProtocolClasses.size,
      totalProtocolClasses,
      'selected traces must cover 100% of reachable protocol transition classes',
    )

    let rafCallbacks: FrameRequestCallback[] = []
    t.mock.method(window, 'requestAnimationFrame', (callback: FrameRequestCallback) => {
      rafCallbacks.push(callback)
      return rafCallbacks.length
    })
    let flushAnimationFrames = () => {
      while (rafCallbacks.length > 0) {
        for (let cb of rafCallbacks.splice(0)) cb(0)
      }
    }

    let baseUrl = window.location.href
    let covered = new Set<string>()
    try {
      for (let i = 0; i < traces.length; i++) {
        for (let stepIdx = 1; stepIdx < traces[i].length; stepIdx++) {
          let { actionClass } = classifyTransition(
            traces[i][stepIdx - 1].state,
            traces[i][stepIdx].action!,
          )
          covered.add(actionClass)
        }
        await replayNavigationTrace(traces[i], i, flushAnimationFrames)
      }
    } finally {
      window.history.replaceState(null, '', baseUrl)
    }

    for (let required of [
      'navigate:push',
      'navigate:replace',
      'navigateBack:full',
      'navigateBack:hash',
      'navigateHash:skip',
      'navigateHash:reload',
      'preventedNavigate',
      'navListenerSupersede',
      'resolveActive:none',
      'resolveActive:path',
      'resolveActive:hash',
      'rejectActive',
      'independentFrameReload',
      'dispose',
      'navigateAfterDispose',
    ]) {
      assert.ok(covered.has(required), `Expected traces to cover "${required}"`)
    }
    assert.deepEqual(await getUnhandledRejections(), [])
  })

  it('ignores defaultPrevented navigate events without throwing or mutating needsFrameReload', async (t) => {
    let getUnhandledRejections = trackUnhandledRejections(t)
    let baseUrl = window.location.href
    window.history.replaceState(null, '', '/start')
    document.body.innerHTML = '<main>/start</main>'

    let guardController = new AbortController()
    let blockNext = false
    // Register BEFORE run() so this listener runs before Remix's navigate listener
    window.navigation.addEventListener(
      'navigate',
      (event) => {
        if (blockNext) {
          blockNext = false
          event.preventDefault()
        }
      },
      { signal: guardController.signal },
    )

    let resolveCalls = 0
    let app = run({
      loadModule: mock.fn(),
      resolveFrame(src) {
        resolveCalls++
        return htmlPage(toPathnameAndHash(src))
      },
    })

    let navEvents: NavigationEvent[] = []
    let uncaught: unknown[] = []
    let onError = (e: ErrorEvent) => uncaught.push(e.error)
    window.addEventListener('error', onError)
    window.addEventListener('rmx:navigation', (event) => navEvents.push(event), {
      signal: guardController.signal,
    })

    try {
      await app.ready()

      // Prevent a navigation while idle: must not throw InvalidStateError, dispatch rmx:navigation,
      // or flip needsFrameReload to true (verified by a subsequent #hash navigation not reloading)
      blockNext = true
      await navigate('/blocked', { history: 'push' }).catch(() => {})

      assert.deepEqual(uncaught, [], 'prevented navigate must not cause uncaught errors')
      assert.equal(navEvents.length, 0)
      assert.equal(resolveCalls, 0)

      // Subsequent same-document #hash change must still skip frame reload (needsFrameReload stayed false)
      await navigate('/start#section', { history: 'push' })
      assert.equal(resolveCalls, 0)
      assert.equal(navEvents.length, 0)
      assert.deepEqual(await getUnhandledRejections(), [])
    } finally {
      window.removeEventListener('error', onError)
      guardController.abort()
      app.dispose()
      window.history.replaceState(null, '', baseUrl)
    }
  })

  it('keeps a completed navigation event.finished non-aborted across navigate(), window.navigation.navigate(), and navigatesuccess', async (t) => {
    let getUnhandledRejections = trackUnhandledRejections(t)
    let baseUrl = window.location.href
    window.history.replaceState(null, '', '/start')
    document.body.innerHTML = '<main>/start</main>'

    let pendingB = Promise.withResolvers<string>()
    let pendingD = Promise.withResolvers<string>()
    let app = run({
      loadModule: mock.fn(),
      resolveFrame(src) {
        if (src.includes('/page-b')) return pendingB.promise
        if (src.includes('/page-d')) return pendingD.promise
        return htmlPage(toPathnameAndHash(src))
      },
    })

    let events: NavigationEvent[] = []
    let listenerController = new AbortController()
    window.addEventListener('rmx:navigation', (event) => events.push(event), {
      signal: listenerController.signal,
    })

    try {
      await app.ready()

      // 1. Direct window.navigation.navigate().finished immediately starting a follow-up navigation
      let direct = window.navigation.navigate('/page-a', {
        history: 'push',
        state: {
          target: undefined,
          src: '/page-a',
          resetScroll: 'after-transition',
          resetFocus: 'after-transition',
          $rmx: true,
        },
      })
      await direct.finished
      let secondNav = navigate('/page-b', { history: 'push' }).catch(() => {})

      assert.equal(events.length, 2)
      assert.equal(
        (await events[0].finished).aborted,
        false,
        'completed direct navigation must stay non-aborted when follow-up starts immediately',
      )

      pendingB.resolve(htmlPage('/page-b'))
      await secondNav

      // 2. Synchronous follow-up navigation fired from a navigatesuccess listener
      let chainedFromSuccess: Promise<void> | undefined
      window.navigation.addEventListener(
        'navigatesuccess',
        () => {
          chainedFromSuccess = navigate('/page-d', { history: 'push' }).catch(() => {})
        },
        { once: true, signal: listenerController.signal },
      )
      await navigate('/page-c', { history: 'push' })
      assert.ok(chainedFromSuccess !== undefined)
      assert.equal(
        (await events[2].finished).aborted,
        false,
        'completed navigation must stay non-aborted when navigatesuccess starts a follow-up',
      )

      pendingD.resolve(htmlPage('/page-d'))
      await chainedFromSuccess
      assert.deepEqual(await getUnhandledRejections(), [])
    } finally {
      listenerController.abort()
      app.dispose()
      window.history.replaceState(null, '', baseUrl)
    }
  })

  it('does not abort an active commit animation when a download link is clicked', async (t) => {
    let getUnhandledRejections = trackUnhandledRejections(t)
    let baseUrl = window.location.href
    window.history.replaceState(null, '', '/start')
    document.body.innerHTML = '<main>/start</main>'

    let commitStarted = Promise.withResolvers<void>()
    let finishAnimation = Promise.withResolvers<void>()
    let commitSignal: AbortSignal | undefined
    let app = run({
      loadModule: mock.fn(),
      resolveFrame(src, options) {
        return defaultResolveFrame(src, options, {
          async fetch() {
            return new Response(htmlPage('/animated'), {
              headers: { 'Content-Type': 'text/html' },
            })
          },
          async commit(commitFrame, { signal }) {
            commitSignal = signal
            await commitFrame()
            commitStarted.resolve()
            await finishAnimation.promise
          },
        })
      },
    })

    let cancelDownload = new AbortController()
    try {
      await app.ready()
      let navPromise = navigate('/animated', { history: 'push' })
      await commitStarted.promise
      assert.ok(commitSignal !== undefined)
      assert.equal(commitSignal.aborted, false)

      // Click a same-origin download link while post-swap commit animation is still running
      let downloadEventSeen = Promise.withResolvers<void>()
      window.navigation.addEventListener(
        'navigate',
        (event) => {
          if (event.downloadRequest != null) {
            event.preventDefault()
            downloadEventSeen.resolve()
          }
        },
        { signal: cancelDownload.signal },
      )
      let link = document.createElement('a')
      link.href = '/report.txt'
      link.download = 'report.txt'
      document.body.append(link)
      link.click()
      await downloadEventSeen.promise
      link.remove()

      assert.equal(
        commitSignal.aborted,
        false,
        'download link click must not abort active commit navigation signal',
      )
      finishAnimation.resolve()
      await navPromise
      assert.deepEqual(await getUnhandledRejections(), [])
    } finally {
      finishAnimation.resolve()
      cancelDownload.abort()
      app.dispose()
      window.history.replaceState(null, '', baseUrl)
    }
  })

  it('intercepts #hash redirects with matching scroll behavior, aborts when prevented, and rejects on handler failure', async (t) => {
    let getUnhandledRejections = trackUnhandledRejections(t)
    let baseUrl = window.location.href
    window.history.replaceState(null, '', '/start')
    document.body.innerHTML = '<main>/start</main>'

    let listenerController = new AbortController()
    let interceptedScrollOptions: Array<NavigationInterceptOptions['scroll']> = []
    let blockRedirect = false
    let failRedirect = false
    // Register BEFORE run() so we wrap event.intercept before Remix's navigate listener runs
    window.navigation.addEventListener(
      'navigate',
      (event) => {
        let dest = new URL(event.destination.url)
        if (dest.hash === '#manual' || dest.hash === '#auto' || dest.hash === '#cross') {
          let originalIntercept = event.intercept.bind(event)
          t.mock.method(event, 'intercept', (options?: NavigationInterceptOptions) => {
            interceptedScrollOptions.push(options?.scroll)
            return originalIntercept(options)
          })
        }
        if (blockRedirect && dest.pathname === '/blocked-redirect') {
          blockRedirect = false
          event.preventDefault()
        }
        if (failRedirect && dest.pathname === '/failing-redirect') {
          failRedirect = false
          event.intercept({
            async handler() {
              throw new Error('redirect handler failed')
            },
          })
        }
      },
      { signal: listenerController.signal },
    )

    let app = run({
      loadModule: mock.fn(),
      resolveFrame(src) {
        let url = new URL(src, window.location.origin)
        if (url.pathname === '/target-manual') {
          let redirectedUrl = new URL('/target-manual#manual', window.location.origin).href
          return redirectedHtmlResponse('/target-manual#manual', redirectedUrl)
        }
        if (url.pathname === '/target-auto') {
          let redirectedUrl = new URL('/target-auto#auto', window.location.origin).href
          return redirectedHtmlResponse('/target-auto#auto', redirectedUrl)
        }
        if (url.pathname === '/from-a') {
          let redirectedUrl = new URL('/to-b#cross', window.location.origin).href
          return redirectedHtmlResponse('/to-b#cross', redirectedUrl)
        }
        if (url.pathname === '/to-blocked') {
          let redirectedUrl = new URL('/blocked-redirect', window.location.origin).href
          return redirectedHtmlResponse('/blocked-redirect', redirectedUrl)
        }
        if (url.pathname === '/to-failing') {
          let redirectedUrl = new URL('/failing-redirect', window.location.origin).href
          return redirectedHtmlResponse('/failing-redirect', redirectedUrl)
        }
        return htmlPage(url.pathname)
      },
    })

    let navEvents: NavigationEvent[] = []
    window.addEventListener('rmx:navigation', (event) => navEvents.push(event), {
      signal: listenerController.signal,
    })

    try {
      await app.ready()

      // 1. resetScroll: 'manual' keeps redirect scroll: 'manual'
      await navigate('/target-manual', { history: 'push', resetScroll: 'manual' }).catch(() => {})
      assert.equal((await navEvents[0].finished).aborted, false)
      assert.equal(toPathnameAndHash(window.location.href), '/target-manual#manual')

      // 2. Default resetScroll: 'after-transition' preserves fragment scrolling on same-path #hash redirects
      await navigate('/target-auto', { history: 'push' }).catch(() => {})
      assert.equal((await navEvents[1].finished).aborted, false)
      assert.equal(toPathnameAndHash(window.location.href), '/target-auto#auto')

      // 3. Cross-path #hash redirect (/from-a -> /to-b#cross) also preserves fragment scrolling
      await navigate('/from-a', { history: 'push' }).catch(() => {})
      assert.equal((await navEvents[2].finished).aborted, false)
      assert.equal(toPathnameAndHash(window.location.href), '/to-b#cross')

      assert.deepEqual(interceptedScrollOptions, ['manual', 'after-transition', 'after-transition'])

      // 4. If a follow-up redirect navigation is prevented, event.finished resolves aborted with no unhandled rejection
      blockRedirect = true
      await navigate('/to-blocked', { history: 'push' }).catch(() => {})
      assert.equal(navEvents.length, 4)
      let blockedSignal = await navEvents[3].finished
      assert.equal(blockedSignal.aborted, true)

      // 5. If another listener's redirect intercept handler throws a non-AbortError, event.finished rejects with it
      failRedirect = true
      await navigate('/to-failing', { history: 'push' }).catch(() => {})
      assert.equal(navEvents.length, 5)
      await assert.rejects(navEvents[4].finished, /redirect handler failed/)

      assert.deepEqual(await getUnhandledRejections(), [])
    } finally {
      listenerController.abort()
      app.dispose()
      window.history.replaceState(null, '', baseUrl)
    }
  })

  it('does not leak navigation state when event.intercept() throws or legacy replace replay is prevented', async (t) => {
    let getUnhandledRejections = trackUnhandledRejections(t)
    let baseUrl = window.location.href
    window.history.replaceState(null, '', '/start')
    document.body.innerHTML = '<main>/start</main>'

    let listenerController = new AbortController()
    let throwNextIntercept = false
    let blockReplayedReplace = false
    let replayedReplaceBlocked = Promise.withResolvers<void>()
    window.navigation.addEventListener(
      'navigate',
      (event) => {
        if (throwNextIntercept) {
          throwNextIntercept = false
          t.mock.method(event, 'intercept', () => {
            event.preventDefault()
            throw new DOMException('Intercept failed', 'InvalidStateError')
          })
        } else if (blockReplayedReplace && event.navigationType === 'replace') {
          blockReplayedReplace = false
          event.preventDefault()
          replayedReplaceBlocked.resolve()
        }
      },
      { signal: listenerController.signal },
    )

    let resolveCalls = 0
    let app = run({
      loadModule: mock.fn(),
      resolveFrame(src) {
        resolveCalls++
        return htmlPage(toPathnameAndHash(src))
      },
    })

    let uncaught: unknown[] = []
    let onError = (e: ErrorEvent) => {
      e.preventDefault()
      uncaught.push(e.error)
    }
    window.addEventListener('error', onError)

    let precommitDescriptor = Object.getOwnPropertyDescriptor(
      window,
      'NavigationPrecommitController',
    )

    try {
      await app.ready()

      // 1. Throwing event.intercept() must not leave needsFrameReload stuck at true
      throwNextIntercept = true
      await navigate('/fail-intercept', { history: 'push' }).catch(() => {})
      assert.equal(uncaught.length, 1)
      assert.equal(resolveCalls, 0)

      // Subsequent same-document #hash change must still skip frame reload
      await navigate('/start#after-throw', { history: 'push' })
      assert.equal(resolveCalls, 0)

      // 2. Legacy HistoryReplacement fallback (no NavigationPrecommitController) when prevented
      //    must not trigger unhandled rejections or flip needsFrameReload
      Object.defineProperty(window, 'NavigationPrecommitController', {
        configurable: true,
        value: undefined,
      })
      blockReplayedReplace = true
      let link = document.createElement('a')
      link.href = '/legacy-replace'
      link.setAttribute('data-rmx-history', 'replace')
      document.body.append(link)
      link.click()
      await replayedReplaceBlocked.promise
      link.remove()
      assert.equal(blockReplayedReplace, false)

      await navigate('/start#after-legacy-prevent', { history: 'push' })
      assert.equal(resolveCalls, 0)
      assert.deepEqual(await getUnhandledRejections(), [])
    } finally {
      if (precommitDescriptor) {
        Object.defineProperty(window, 'NavigationPrecommitController', precommitDescriptor)
      } else {
        Reflect.deleteProperty(window, 'NavigationPrecommitController')
      }
      window.removeEventListener('error', onError)
      listenerController.abort()
      app.dispose()
      window.history.replaceState(null, '', baseUrl)
    }
  })
})
