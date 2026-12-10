import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  checkModel,
  extractTransitionCoveringTraces,
} from '../../../../scripts/utils/model-checker.ts'
import type { Model, TraceStep, Transition } from '../../../../scripts/utils/model-checker.ts'
import type { Middleware } from './middleware.ts'
import { createRouter } from './router.ts'

// Formal state-machine model of fetch-router's cooperative request abort and middleware
// pipeline contract (decisions/011-cooperative-request-aborts.md).
//
// Models a 2-middleware + 1-handler chain (layers 0, 1, 2) with:
//   - Nondeterministic client disconnects at any point (including before router.fetch())
//   - Cooperative waiting: upstream layers never resume or settle while downstream is active
//   - HEAD-to-GET fallback body stripping once the GET route is matched
//   - At-most-once next() enforcement
//   - Streaming Response body lifecycle tracking

type LayerIndex = 0 | 1 | 2
type MiddlewareIndex = 0 | 1
type LayerState = 'not_entered' | 'running_pre' | 'awaiting_next' | 'running_post' | 'settled'
type ResponseStatus = 'live' | 'cancelled' | 'returned' | 'replaced' | 'abandoned_on_throw'

type Outcome =
  | { kind: 'Pending' }
  | { kind: 'Ok'; respId: number }
  | { kind: 'ErrAbort' }
  | { kind: 'ErrApp' }
  | { kind: 'ErrMissing' }

interface CooperativeAbortState {
  fetchStarted: boolean
  isHeadRequest: boolean
  headFallbackActive: boolean
  aborted: boolean
  routerOutcome: Outcome
  layerState: readonly [LayerState, LayerState, LayerState]
  layerOutcome: readonly [Outcome, Outcome, Outcome]
  enterCount: readonly [number, number, number]
  enteredWhileAborted: readonly [boolean, boolean, boolean]
  nextCalled: readonly [boolean, boolean]
  nextOutcome: readonly [Outcome, Outcome]
  duplicateNextTested: ReadonlyArray<MiddlewareIndex>
  nextRespId: number
  responses: Readonly<Record<number, ResponseStatus>>
}

type CooperativeAbortAction =
  | { type: 'abortRequest' }
  | { type: 'startFetch'; headRequest: boolean }
  | { type: 'middlewareCallNext'; layer: MiddlewareIndex }
  | { type: 'middlewareCallNextAgain'; layer: MiddlewareIndex }
  | { type: 'middlewareShortCircuitResponse'; layer: MiddlewareIndex }
  | { type: 'middlewareThrowPre'; layer: MiddlewareIndex }
  | { type: 'middlewareReturnVoidPre'; layer: MiddlewareIndex }
  | { type: 'handlerReturnResponse' }
  | { type: 'handlerThrowApp' }
  | { type: 'handlerObserveAbort' }
  | { type: 'middlewareResumeAfterNext'; layer: MiddlewareIndex }
  | { type: 'middlewarePassThrough'; layer: MiddlewareIndex }
  | { type: 'middlewareReturnVoidPost'; layer: MiddlewareIndex }
  | { type: 'middlewareReplaceResponse'; layer: MiddlewareIndex }
  | { type: 'middlewareThrowPost'; layer: MiddlewareIndex }
  | { type: 'routerFinalize' }
  | { type: 'done' }

const PENDING: Outcome = { kind: 'Pending' }
const ERR_ABORT: Outcome = { kind: 'ErrAbort' }
const ERR_APP: Outcome = { kind: 'ErrApp' }
const ERR_MISSING: Outcome = { kind: 'ErrMissing' }
const MIDDLEWARE_LAYERS: readonly MiddlewareIndex[] = [0, 1]
const ALL_LAYERS: readonly LayerIndex[] = [0, 1, 2]

const ABORT_REASON = new Error('Client disconnected')
const APP_ERROR = new Error('Downstream failure')
const RESP_ID_HEADER = 'x-resp-id'

function isActive(state: LayerState): boolean {
  return state === 'running_pre' || state === 'awaiting_next' || state === 'running_post'
}

function outcomeForError(isAborted: boolean, err: Outcome): Outcome {
  return isAborted ? ERR_ABORT : err
}

function setTuple3<t>(tuple: readonly [t, t, t], index: LayerIndex, value: t): readonly [t, t, t] {
  let copy: [t, t, t] = [tuple[0], tuple[1], tuple[2]]
  copy[index] = value
  return copy
}

function setTuple2<t>(tuple: readonly [t, t], index: MiddlewareIndex, value: t): readonly [t, t] {
  let copy: [t, t] = [tuple[0], tuple[1]]
  copy[index] = value
  return copy
}

function setResponseStatus(
  responses: Readonly<Record<number, ResponseStatus>>,
  id: number,
  status: ResponseStatus,
): Readonly<Record<number, ResponseStatus>> {
  return { ...responses, [id]: status }
}

function noAbandonedResponseOnAbort(state: Readonly<CooperativeAbortState>): boolean {
  if (!state.aborted || state.routerOutcome.kind === 'Pending') return true
  return Object.values(state.responses).every((status) => status !== 'abandoned_on_throw')
}

const cooperativeAbortModel: Model<CooperativeAbortState, CooperativeAbortAction> = {
  init(): CooperativeAbortState {
    return {
      fetchStarted: false,
      isHeadRequest: false,
      headFallbackActive: false,
      aborted: false,
      routerOutcome: PENDING,
      layerState: ['not_entered', 'not_entered', 'not_entered'],
      layerOutcome: [PENDING, PENDING, PENDING],
      enterCount: [0, 0, 0],
      enteredWhileAborted: [false, false, false],
      nextCalled: [false, false],
      nextOutcome: [PENDING, PENDING],
      duplicateNextTested: [],
      nextRespId: 1,
      responses: {},
    }
  },

  next(
    state: Readonly<CooperativeAbortState>,
  ): Array<Transition<CooperativeAbortState, CooperativeAbortAction>> {
    let transitions: Array<Transition<CooperativeAbortState, CooperativeAbortAction>> = []

    if (
      !state.aborted &&
      state.routerOutcome.kind === 'Pending' &&
      state.layerState[0] !== 'settled'
    ) {
      transitions.push({
        action: { type: 'abortRequest' },
        next: { ...state, aborted: true },
      })
    }

    if (!state.fetchStarted) {
      for (let headRequest of [false, true]) {
        if (state.aborted) {
          transitions.push({
            action: { type: 'startFetch', headRequest },
            next: {
              ...state,
              fetchStarted: true,
              isHeadRequest: headRequest,
              headFallbackActive: false,
              routerOutcome: ERR_ABORT,
            },
          })
        } else {
          transitions.push({
            action: { type: 'startFetch', headRequest },
            next: {
              ...state,
              fetchStarted: true,
              isHeadRequest: headRequest,
              headFallbackActive: false,
              layerState: setTuple3(state.layerState, 0, 'running_pre'),
              enterCount: setTuple3(state.enterCount, 0, state.enterCount[0] + 1),
              enteredWhileAborted: setTuple3(state.enteredWhileAborted, 0, state.aborted),
            },
          })
        }
      }
    }

    for (let layer of MIDDLEWARE_LAYERS) {
      let currentLayerState = state.layerState[layer]

      if (currentLayerState === 'running_pre') {
        if (!state.nextCalled[layer]) {
          let nextCalled = setTuple2(state.nextCalled, layer, true)
          if (state.aborted) {
            transitions.push({
              action: { type: 'middlewareCallNext', layer },
              next: {
                ...state,
                nextCalled,
                layerState: setTuple3(state.layerState, layer, 'awaiting_next'),
                nextOutcome: setTuple2(state.nextOutcome, layer, ERR_ABORT),
              },
            })
          } else {
            let nextLayer = (layer + 1) as LayerIndex
            let layerState = setTuple3(
              setTuple3(state.layerState, layer, 'awaiting_next'),
              nextLayer,
              'running_pre',
            )
            transitions.push({
              action: { type: 'middlewareCallNext', layer },
              next: {
                ...state,
                nextCalled,
                layerState,
                enterCount: setTuple3(state.enterCount, nextLayer, state.enterCount[nextLayer] + 1),
                enteredWhileAborted: setTuple3(state.enteredWhileAborted, nextLayer, state.aborted),
                headFallbackActive:
                  nextLayer === 2 && state.isHeadRequest ? true : state.headFallbackActive,
              },
            })
          }
        }

        {
          let respId = state.nextRespId
          let outcome: Outcome = state.aborted ? ERR_ABORT : { kind: 'Ok', respId }
          let respStatus: ResponseStatus = state.aborted ? 'cancelled' : 'live'
          transitions.push({
            action: { type: 'middlewareShortCircuitResponse', layer },
            next: {
              ...state,
              layerState: setTuple3(state.layerState, layer, 'settled'),
              layerOutcome: setTuple3(state.layerOutcome, layer, outcome),
              nextOutcome: layer > 0 ? setTuple2(state.nextOutcome, 0, outcome) : state.nextOutcome,
              nextRespId: respId + 1,
              responses: setResponseStatus(state.responses, respId, respStatus),
            },
          })
        }

        {
          let outcome = outcomeForError(state.aborted, ERR_APP)
          transitions.push({
            action: { type: 'middlewareThrowPre', layer },
            next: {
              ...state,
              layerState: setTuple3(state.layerState, layer, 'settled'),
              layerOutcome: setTuple3(state.layerOutcome, layer, outcome),
              nextOutcome: layer > 0 ? setTuple2(state.nextOutcome, 0, outcome) : state.nextOutcome,
            },
          })
        }

        {
          let outcome = outcomeForError(state.aborted, ERR_MISSING)
          transitions.push({
            action: { type: 'middlewareReturnVoidPre', layer },
            next: {
              ...state,
              layerState: setTuple3(state.layerState, layer, 'settled'),
              layerOutcome: setTuple3(state.layerOutcome, layer, outcome),
              nextOutcome: layer > 0 ? setTuple2(state.nextOutcome, 0, outcome) : state.nextOutcome,
            },
          })
        }
      }

      if (
        state.nextCalled[layer] &&
        (currentLayerState === 'awaiting_next' || currentLayerState === 'running_post') &&
        !state.duplicateNextTested.includes(layer)
      ) {
        let duplicateNextTested = [...state.duplicateNextTested, layer].sort((a, b) => a - b)
        transitions.push({
          action: { type: 'middlewareCallNextAgain', layer },
          next: { ...state, duplicateNextTested },
        })
      }

      if (currentLayerState === 'awaiting_next' && state.nextOutcome[layer].kind !== 'Pending') {
        transitions.push({
          action: { type: 'middlewareResumeAfterNext', layer },
          next: {
            ...state,
            layerState: setTuple3(state.layerState, layer, 'running_post'),
          },
        })
      }

      if (currentLayerState === 'running_post') {
        let down = state.nextOutcome[layer]

        {
          let outcome =
            down.kind === 'Ok'
              ? state.aborted
                ? ERR_ABORT
                : down
              : outcomeForError(state.aborted, down)
          let responses =
            down.kind === 'Ok' && state.aborted
              ? setResponseStatus(state.responses, down.respId, 'cancelled')
              : state.responses
          transitions.push({
            action: { type: 'middlewarePassThrough', layer },
            next: {
              ...state,
              layerState: setTuple3(state.layerState, layer, 'settled'),
              layerOutcome: setTuple3(state.layerOutcome, layer, outcome),
              nextOutcome: layer > 0 ? setTuple2(state.nextOutcome, 0, outcome) : state.nextOutcome,
              responses,
            },
          })
        }

        {
          let outcome =
            down.kind === 'Ok'
              ? state.aborted
                ? ERR_ABORT
                : down
              : outcomeForError(state.aborted, down)
          let responses =
            down.kind === 'Ok' && state.aborted
              ? setResponseStatus(state.responses, down.respId, 'cancelled')
              : state.responses
          transitions.push({
            action: { type: 'middlewareReturnVoidPost', layer },
            next: {
              ...state,
              layerState: setTuple3(state.layerState, layer, 'settled'),
              layerOutcome: setTuple3(state.layerOutcome, layer, outcome),
              nextOutcome: layer > 0 ? setTuple2(state.nextOutcome, 0, outcome) : state.nextOutcome,
              responses,
            },
          })
        }

        {
          let respId = state.nextRespId
          let outcome: Outcome = state.aborted ? ERR_ABORT : { kind: 'Ok', respId }
          let respStatus: ResponseStatus = state.aborted ? 'cancelled' : 'live'
          let withReplaced =
            down.kind === 'Ok'
              ? setResponseStatus(state.responses, down.respId, 'replaced')
              : state.responses
          transitions.push({
            action: { type: 'middlewareReplaceResponse', layer },
            next: {
              ...state,
              layerState: setTuple3(state.layerState, layer, 'settled'),
              layerOutcome: setTuple3(state.layerOutcome, layer, outcome),
              nextOutcome: layer > 0 ? setTuple2(state.nextOutcome, 0, outcome) : state.nextOutcome,
              nextRespId: respId + 1,
              responses: setResponseStatus(withReplaced, respId, respStatus),
            },
          })
        }

        {
          let outcome = outcomeForError(state.aborted, ERR_APP)
          let responses =
            down.kind === 'Ok'
              ? setResponseStatus(state.responses, down.respId, 'abandoned_on_throw')
              : state.responses
          transitions.push({
            action: { type: 'middlewareThrowPost', layer },
            next: {
              ...state,
              layerState: setTuple3(state.layerState, layer, 'settled'),
              layerOutcome: setTuple3(state.layerOutcome, layer, outcome),
              nextOutcome: layer > 0 ? setTuple2(state.nextOutcome, 0, outcome) : state.nextOutcome,
              responses,
            },
          })
        }
      }
    }

    if (state.layerState[2] === 'running_pre') {
      {
        let respId = state.nextRespId
        let outcome: Outcome = state.aborted ? ERR_ABORT : { kind: 'Ok', respId }
        let respStatus: ResponseStatus = state.aborted ? 'cancelled' : 'live'
        transitions.push({
          action: { type: 'handlerReturnResponse' },
          next: {
            ...state,
            layerState: setTuple3(state.layerState, 2, 'settled'),
            layerOutcome: setTuple3(state.layerOutcome, 2, outcome),
            nextOutcome: setTuple2(state.nextOutcome, 1, outcome),
            nextRespId: respId + 1,
            responses: setResponseStatus(state.responses, respId, respStatus),
          },
        })
      }

      {
        let outcome = outcomeForError(state.aborted, ERR_APP)
        transitions.push({
          action: { type: 'handlerThrowApp' },
          next: {
            ...state,
            layerState: setTuple3(state.layerState, 2, 'settled'),
            layerOutcome: setTuple3(state.layerOutcome, 2, outcome),
            nextOutcome: setTuple2(state.nextOutcome, 1, outcome),
          },
        })
      }

      if (state.aborted) {
        transitions.push({
          action: { type: 'handlerObserveAbort' },
          next: {
            ...state,
            layerState: setTuple3(state.layerState, 2, 'settled'),
            layerOutcome: setTuple3(state.layerOutcome, 2, ERR_ABORT),
            nextOutcome: setTuple2(state.nextOutcome, 1, ERR_ABORT),
          },
        })
      }
    }

    if (state.routerOutcome.kind === 'Pending' && state.layerState[0] === 'settled') {
      let top = state.layerOutcome[0]
      let finalOutcome: Outcome =
        top.kind === 'Ok' && state.headFallbackActive ? { kind: 'Ok', respId: 0 } : top
      let responses =
        top.kind === 'Ok'
          ? setResponseStatus(
              state.responses,
              top.respId,
              state.headFallbackActive ? 'cancelled' : 'returned',
            )
          : state.responses
      transitions.push({
        action: { type: 'routerFinalize' },
        next: {
          ...state,
          routerOutcome: finalOutcome,
          responses,
        },
      })
    }

    if (state.routerOutcome.kind !== 'Pending') {
      transitions.push({
        action: { type: 'done' },
        next: state,
      })
    }

    return transitions
  },

  invariants: {
    noNewWorkAfterAbort: (state) => ALL_LAYERS.every((i) => !state.enteredWhileAborted[i]),

    enterAtMostOnce: (state) => ALL_LAYERS.every((i) => state.enterCount[i] <= 1),

    abortReasonDominates: (state) =>
      state.routerOutcome.kind === 'Pending' ||
      !state.aborted ||
      state.routerOutcome.kind === 'ErrAbort',

    cooperativeCompletion: (state) =>
      (state.routerOutcome.kind === 'Pending' ||
        ALL_LAYERS.every((i) => !isActive(state.layerState[i]))) &&
      MIDDLEWARE_LAYERS.every(
        (i) =>
          (state.layerState[i] !== 'running_post' && state.layerState[i] !== 'settled') ||
          !isActive(state.layerState[i + 1]),
      ),

    noLeakedResponseBody: (state) =>
      state.routerOutcome.kind === 'Pending' ||
      Object.values(state.responses).every((status) => status !== 'live'),

    headFallbackCancelsBody: (state) => {
      if (!state.headFallbackActive || state.routerOutcome.kind === 'Pending') return true
      let okBodyless = state.routerOutcome.kind !== 'Ok' || state.routerOutcome.respId === 0
      return okBodyless && Object.values(state.responses).every((status) => status !== 'returned')
    },

    returnedResponseConsistent: (state) => {
      if (state.routerOutcome.kind !== 'Ok') return true
      if (state.headFallbackActive) return state.routerOutcome.respId === 0
      return state.responses[state.routerOutcome.respId] === 'returned'
    },
  },

  liveness: {
    eventuallySettles: {
      kind: 'eventually',
      predicate: (state) => state.routerOutcome.kind !== 'Pending',
    },
    startedFetchEventuallySettles: {
      kind: 'leadsTo',
      when: (state) => state.fetchStarted,
      eventually: (state) => state.routerOutcome.kind !== 'Pending',
    },
  },
}

// --- Deterministic step-by-step replay driver against real createRouter() ---

type MiddlewarePreCommand =
  | { kind: 'callNext' }
  | { kind: 'shortCircuitResponse'; respId: number }
  | { kind: 'throwPre' }
  | { kind: 'returnVoidPre' }

type MiddlewarePostCommand =
  | { kind: 'passThrough' }
  | { kind: 'returnVoidPost' }
  | { kind: 'replaceResponse'; respId: number }
  | { kind: 'throwPost' }

type HandlerCommand =
  | { kind: 'returnResponse'; respId: number }
  | { kind: 'throwApp' }
  | { kind: 'observeAbort' }

type SettledResult = { ok: true; response: Response } | { ok: false; error: unknown }

function assertSettledMatchesOutcome(
  actual: SettledResult,
  expected: Outcome,
  context: string,
): void {
  if (expected.kind === 'Ok') {
    assert.equal(actual.ok, true, `${context}: expected Response Ok(${expected.respId}), got error`)
    if (!actual.ok) return
    if (expected.respId === 0) {
      assert.equal(actual.response.body, null, `${context}: expected HEAD fallback body === null`)
    } else {
      assert.equal(
        actual.response.headers.get(RESP_ID_HEADER),
        String(expected.respId),
        `${context}: expected response id ${expected.respId}`,
      )
    }
    return
  }

  assert.equal(actual.ok, false, `${context}: expected rejection ${expected.kind}, got Response`)
  if (actual.ok) return

  if (expected.kind === 'ErrAbort') {
    assert.equal(actual.error, ABORT_REASON, `${context}: expected ABORT_REASON`)
  } else if (expected.kind === 'ErrApp') {
    assert.equal(actual.error, APP_ERROR, `${context}: expected APP_ERROR`)
  } else if (expected.kind === 'ErrMissing') {
    assert.ok(actual.error instanceof Error, `${context}: expected Error for missing return`)
    assert.match(actual.error.message, /Middleware must return a Response or call next\(\)/)
  } else {
    throw new Error(`${context}: unexpected Pending outcome`)
  }
}

function formatAction(action: CooperativeAbortAction): string {
  if ('layer' in action) return `${action.type}(${action.layer})`
  if (action.type === 'startFetch') return `startFetch(${action.headRequest ? 'HEAD' : 'GET'})`
  return action.type
}

async function replayModelTrace(
  trace: Array<TraceStep<CooperativeAbortState, CooperativeAbortAction>>,
  traceIndex: number,
): Promise<void> {
  let controller = new AbortController()
  let enterCounts = [0, 0, 0]
  let entered = [
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
  ]
  let mwPre = [
    Promise.withResolvers<MiddlewarePreCommand>(),
    Promise.withResolvers<MiddlewarePreCommand>(),
  ]
  let mwPost = [
    Promise.withResolvers<MiddlewarePostCommand>(),
    Promise.withResolvers<MiddlewarePostCommand>(),
  ]
  let nextSettled = [Promise.withResolvers<SettledResult>(), Promise.withResolvers<SettledResult>()]
  let handlerCmd = Promise.withResolvers<HandlerCommand>()
  let duplicateNext: Array<(() => Promise<Response>) | undefined> = [undefined, undefined]

  let cancelledReasons = new Map<number, unknown>()
  let cancelledSignals = new Map<number, PromiseWithResolvers<unknown>>()
  let createdRespIds = new Set<number>()
  let nextRespId = 1

  function createTrackedResponse(expectedId: number): Response {
    let id = nextRespId++
    assert.equal(id, expectedId, `trace ${traceIndex}: response ID drift`)
    createdRespIds.add(id)
    let cancelled = Promise.withResolvers<unknown>()
    cancelledSignals.set(id, cancelled)
    let stream = new ReadableStream({
      cancel(reason) {
        cancelledReasons.set(id, reason)
        cancelled.resolve(reason)
      },
    })
    return new Response(stream, {
      headers: { [RESP_ID_HEADER]: String(id) },
    })
  }

  function createLayerMiddleware(layer: 0 | 1): Middleware {
    return async (_context, next) => {
      enterCounts[layer] += 1
      entered[layer].resolve()

      let pre = await mwPre[layer].promise
      if (pre.kind === 'shortCircuitResponse') {
        return createTrackedResponse(pre.respId)
      }
      if (pre.kind === 'throwPre') {
        throw APP_ERROR
      }
      if (pre.kind === 'returnVoidPre') {
        return undefined as unknown as Response
      }

      let nextPromise = next()
      duplicateNext[layer] = () => next()

      let downResult: SettledResult
      try {
        let response = await nextPromise
        downResult = { ok: true, response }
      } catch (error) {
        downResult = { ok: false, error }
      }
      nextSettled[layer].resolve(downResult)

      let post = await mwPost[layer].promise
      if (post.kind === 'passThrough') {
        if (downResult.ok) return downResult.response
        throw downResult.error
      }
      if (post.kind === 'returnVoidPost') {
        return undefined as unknown as Response
      }
      if (post.kind === 'replaceResponse') {
        return createTrackedResponse(post.respId)
      }
      throw APP_ERROR
    }
  }

  let router = createRouter({
    middleware: [createLayerMiddleware(0), createLayerMiddleware(1)],
  })

  router.get('/test', async ({ request }) => {
    enterCounts[2] += 1
    entered[2].resolve()

    let cmd = await handlerCmd.promise
    if (cmd.kind === 'returnResponse') {
      return createTrackedResponse(cmd.respId)
    }
    if (cmd.kind === 'observeAbort') {
      if (request.signal.aborted) {
        throw request.signal.reason
      }
      await new Promise<never>((_, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason), {
          once: true,
        })
      })
    }
    throw APP_ERROR
  })

  let routerSettled = Promise.withResolvers<SettledResult>()
  let isRouterSettled = false
  let actionLog: string[] = []

  for (let stepIdx = 1; stepIdx < trace.length; stepIdx++) {
    let { action, state } = trace[stepIdx]
    if (!action) continue
    actionLog.push(formatAction(action))
    let ctx = `trace #${traceIndex} step ${stepIdx} (${actionLog.join(' -> ')})`

    switch (action.type) {
      case 'abortRequest': {
        controller.abort(ABORT_REASON)
        assert.equal(isRouterSettled, false, `${ctx}: router settled before active work completed`)
        break
      }

      case 'startFetch': {
        let promise = router.fetch('https://remix.run/test', {
          method: action.headRequest ? 'HEAD' : 'GET',
          signal: controller.signal,
        })
        void promise.then(
          (response) => {
            isRouterSettled = true
            routerSettled.resolve({ ok: true, response })
          },
          (error) => {
            isRouterSettled = true
            routerSettled.resolve({ ok: false, error })
          },
        )

        if (state.aborted) {
          let result = await routerSettled.promise
          assertSettledMatchesOutcome(result, state.routerOutcome, ctx)
          assert.deepEqual(enterCounts, [0, 0, 0], `${ctx}: pre-aborted fetch entered a layer`)
        } else {
          await entered[0].promise
          assert.deepEqual(enterCounts, [1, 0, 0], `${ctx}: layer 0 should have entered once`)
        }
        break
      }

      case 'middlewareCallNext': {
        let { layer } = action
        mwPre[layer].resolve({ kind: 'callNext' })
        if (state.aborted) {
          let result = await nextSettled[layer].promise
          assertSettledMatchesOutcome(result, { kind: 'ErrAbort' }, ctx)
          assert.equal(
            enterCounts[layer + 1],
            0,
            `${ctx}: layer ${layer + 1} entered after request aborted`,
          )
        } else {
          await entered[layer + 1].promise
          assert.equal(enterCounts[layer + 1], 1, `${ctx}: layer ${layer + 1} should enter once`)
        }
        break
      }

      case 'middlewareCallNextAgain': {
        let { layer } = action
        let beforeNextLayerCount = enterCounts[layer + 1]
        await assert.rejects(async () => {
          await duplicateNext[layer]!()
        }, /next\(\) called multiple times/)
        assert.equal(
          enterCounts[layer + 1],
          beforeNextLayerCount,
          `${ctx}: duplicate next() re-entered layer ${layer + 1}`,
        )
        break
      }

      case 'middlewareShortCircuitResponse': {
        let { layer } = action
        mwPre[layer].resolve({ kind: 'shortCircuitResponse', respId: nextRespId })
        if (layer > 0) await nextSettled[layer - 1].promise
        break
      }

      case 'middlewareThrowPre': {
        let { layer } = action
        mwPre[layer].resolve({ kind: 'throwPre' })
        if (layer > 0) await nextSettled[layer - 1].promise
        break
      }

      case 'middlewareReturnVoidPre': {
        let { layer } = action
        mwPre[layer].resolve({ kind: 'returnVoidPre' })
        if (layer > 0) await nextSettled[layer - 1].promise
        break
      }

      case 'handlerReturnResponse': {
        handlerCmd.resolve({ kind: 'returnResponse', respId: nextRespId })
        await nextSettled[1].promise
        break
      }

      case 'handlerThrowApp': {
        handlerCmd.resolve({ kind: 'throwApp' })
        await nextSettled[1].promise
        break
      }

      case 'handlerObserveAbort': {
        handlerCmd.resolve({ kind: 'observeAbort' })
        await nextSettled[1].promise
        break
      }

      case 'middlewareResumeAfterNext': {
        let { layer } = action
        let downResult = await nextSettled[layer].promise
        assertSettledMatchesOutcome(downResult, state.nextOutcome[layer], `${ctx} (next() outcome)`)
        break
      }

      case 'middlewarePassThrough': {
        let { layer } = action
        mwPost[layer].resolve({ kind: 'passThrough' })
        if (layer > 0) await nextSettled[layer - 1].promise
        break
      }

      case 'middlewareReturnVoidPost': {
        let { layer } = action
        mwPost[layer].resolve({ kind: 'returnVoidPost' })
        if (layer > 0) await nextSettled[layer - 1].promise
        break
      }

      case 'middlewareReplaceResponse': {
        let { layer } = action
        mwPost[layer].resolve({ kind: 'replaceResponse', respId: nextRespId })
        if (layer > 0) await nextSettled[layer - 1].promise
        break
      }

      case 'middlewareThrowPost': {
        let { layer } = action
        mwPost[layer].resolve({ kind: 'throwPost' })
        if (layer > 0) await nextSettled[layer - 1].promise
        break
      }

      case 'routerFinalize': {
        let finalResult = await routerSettled.promise
        assertSettledMatchesOutcome(finalResult, state.routerOutcome, `${ctx} (router outcome)`)
        assert.deepEqual(enterCounts, [...state.enterCount], `${ctx}: enterCount mismatch`)

        for (let [rawId, expectedStatus] of Object.entries(state.responses)) {
          let id = Number(rawId)
          assert.ok(createdRespIds.has(id), `${ctx}: missing tracked response ${id}`)
          if (expectedStatus === 'cancelled') {
            let reason = await cancelledSignals.get(id)!.promise
            if (state.aborted) {
              assert.equal(reason, ABORT_REASON, `${ctx}: response ${id} cancel reason`)
            }
          } else {
            assert.equal(
              cancelledReasons.has(id),
              false,
              `${ctx}: response ${id} (${expectedStatus}) should not have been cancelled`,
            )
          }
        }
        break
      }

      case 'done':
        break
    }
  }
}

describe('cooperative request abort formal model', () => {
  it('exhaustively verifies all safety invariants and temporal liveness', () => {
    let result = checkModel(cooperativeAbortModel)

    assert.equal(result.ok, true, `Unexpected violation: ${JSON.stringify(result.violation)}`)
    assert.equal(result.stats.distinctStates, 1388)
    assert.equal(1 + result.stats.totalTransitions, 2686)
    assert.equal(result.stats.maxDepth + 1, 13)
  })

  it('finds the shortest counterexample for noAbandonedResponseOnAbort', () => {
    let result = checkModel({
      ...cooperativeAbortModel,
      invariants: {
        ...cooperativeAbortModel.invariants,
        noAbandonedResponseOnAbort,
      },
      liveness: undefined,
    })

    assert.equal(result.ok, false)
    assert.equal(result.violation?.kind, 'safety')
    if (result.violation?.kind !== 'safety') return

    assert.equal(result.violation.property, 'noAbandonedResponseOnAbort')
    let actions = result.violation.trace.slice(1).map((step) => formatAction(step.action!))

    assert.equal(actions.length, 7)
    assert.equal(actions[actions.length - 2], 'middlewareThrowPost(0)')
    assert.equal(actions[actions.length - 1], 'routerFinalize')
  })

  it('replays 100% of reachable transitions against real createRouter()', async () => {
    let result = checkModel(cooperativeAbortModel)
    assert.equal(result.ok, true)

    let traces = extractTransitionCoveringTraces(result.graph)
    assert.ok(traces.length > 0)

    for (let i = 0; i < traces.length; i++) {
      await replayModelTrace(traces[i], i)
    }
  })
})
