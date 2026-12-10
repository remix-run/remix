import * as assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type * as http from 'node:http'
import * as http2 from 'node:http2'
import * as net from 'node:net'
import * as stream from 'node:stream'
import { describe, it } from 'node:test'

import {
  checkModel,
  extractTransitionCoveringTraces,
} from '../../../../scripts/utils/model-checker.ts'
import type { Model, TraceStep, Transition } from '../../../../scripts/utils/model-checker.ts'
import { FastResponse } from './fast-response.ts'
import { FastIncomingMessage } from './node-request.ts'
import type { NodeServerRequest, NodeServerResponse } from './request-abort.ts'
import {
  createInternalRequestListener,
  createRequest,
  createRequestListener,
  sendResponse,
} from './request-listener.ts'
import { serve } from './serve.ts'

// ============================================================================
// Model 1: Per-request lifecycle, response streaming, backpressure, errors,
//          aborts, and FastIncomingMessage direct body reads
// ============================================================================

type Method = 'GET' | 'HEAD' | 'POST'
type LifecyclePhase =
  | 'handler_running'
  | 'streaming'
  | 'draining'
  | 'error_handler_running'
  | 'error_streaming'
  | 'done'
type ReqBodyState = 'none' | 'unread' | 'reading_direct' | 'ended' | 'aborted'
type ResStreamState = 'none' | 'open' | 'finished' | 'cancelled' | 'errored'
type ErrorStreamState = 'none' | 'open' | 'finished' | 'cancelled'

interface RequestLifecycleState {
  method: Method
  phase: LifecyclePhase
  reqBody: ReqBodyState
  resStream: ResStreamState
  errorStream: ErrorStreamState
  wroteChunk: boolean
  headersSent: boolean
  resEnded: boolean
  resDestroyed: boolean
  resClosed: boolean
  signalAborted: boolean
  onErrorCalls: number
  onEndNotified: boolean
  onEndCalls: number
  writeHeadCalls: number
  endCalls: number
}

function withEndNotified(state: RequestLifecycleState): {
  onEndNotified: true
  onEndCalls: number
} {
  return state.onEndNotified
    ? { onEndNotified: true, onEndCalls: state.onEndCalls }
    : { onEndNotified: true, onEndCalls: state.onEndCalls + 1 }
}

type RequestLifecycleAction =
  | { type: 'startDirectRead' }
  | { type: 'reqBodyEnd' }
  | { type: 'reqBodyAbort' }
  | { type: 'reqBodyClose' }
  | { type: 'resolveBuffered' }
  | { type: 'resolveBufferedWhileReadingDirect' }
  | { type: 'resolveStream'; fast: boolean }
  | { type: 'resolveInvalidHeadStream' }
  | { type: 'throwAppError' }
  | { type: 'throwAbortError' }
  | { type: 'resCloseBeforeResolve' }
  | { type: 'streamChunkOk' }
  | { type: 'streamChunkBackpressure' }
  | { type: 'streamEnd' }
  | { type: 'streamError' }
  | { type: 'resWriteThrow' }
  | { type: 'resCloseDuringStream' }
  | { type: 'resDestroyDuringStream' }
  | { type: 'resDrain' }
  | { type: 'resCloseDuringDrain' }
  | { type: 'resDestroyDuringDrain' }
  | { type: 'onErrorResolveBuffered' }
  | { type: 'onErrorResolveStream' }
  | { type: 'onErrorThrow' }
  | { type: 'resCloseDuringOnError' }
  | { type: 'errorStreamEnd' }
  | { type: 'resCloseDuringErrorStream' }
  | { type: 'resCloseAfterFinish' }

const requestLifecycleModel: Model<RequestLifecycleState, RequestLifecycleAction> = {
  initStates(): RequestLifecycleState[] {
    return (['GET', 'HEAD', 'POST'] as const).map((method) => ({
      method,
      phase: 'handler_running',
      reqBody: method === 'POST' ? 'unread' : 'none',
      resStream: 'none',
      errorStream: 'none',
      wroteChunk: false,
      headersSent: false,
      resEnded: false,
      resDestroyed: false,
      resClosed: false,
      signalAborted: false,
      onErrorCalls: 0,
      onEndNotified: false,
      onEndCalls: 0,
      writeHeadCalls: 0,
      endCalls: 0,
    }))
  },

  next(state): Array<Transition<RequestLifecycleState, RequestLifecycleAction>> {
    let transitions: Array<Transition<RequestLifecycleState, RequestLifecycleAction>> = []

    if (state.phase === 'handler_running') {
      // Request body direct-read transitions for POST
      if (state.reqBody === 'unread' && !state.resClosed) {
        transitions.push({
          action: { type: 'startDirectRead' },
          next: { ...state, reqBody: 'reading_direct' },
        })
      }

      if (state.reqBody === 'reading_direct') {
        transitions.push({
          action: { type: 'reqBodyEnd' },
          next: { ...state, reqBody: 'ended' },
        })
        transitions.push({
          action: { type: 'reqBodyAbort' },
          next: { ...state, reqBody: 'aborted', signalAborted: true },
        })
        transitions.push({
          action: { type: 'reqBodyClose' },
          next: { ...state, reqBody: 'aborted', signalAborted: true },
        })
        // Handler responds early while direct body read is still pending, triggering req._dump()
        if (!state.resClosed && !state.signalAborted) {
          transitions.push({
            action: { type: 'resolveBufferedWhileReadingDirect' },
            next: {
              ...state,
              phase: 'done',
              reqBody: 'aborted',
              headersSent: true,
              resEnded: true,
              writeHeadCalls: state.writeHeadCalls + 1,
              endCalls: state.endCalls + 1,
              ...withEndNotified(state),
            },
          })
        }
        return transitions
      }

      // Client disconnects before handler settles
      if (!state.resClosed) {
        transitions.push({
          action: { type: 'resCloseBeforeResolve' },
          next: {
            ...state,
            resClosed: true,
            signalAborted: true,
            ...withEndNotified(state),
          },
        })
      }

      // Handler throws the request's abort error
      if (state.signalAborted) {
        transitions.push({
          action: { type: 'throwAbortError' },
          next: {
            ...state,
            phase: 'done',
            ...withEndNotified(state),
          },
        })
      }

      // Handler resolves with a buffered response
      transitions.push({
        action: { type: 'resolveBuffered' },
        next:
          state.resClosed || state.signalAborted
            ? { ...state, phase: 'done', ...withEndNotified(state) }
            : {
                ...state,
                phase: 'done',
                headersSent: true,
                resEnded: true,
                writeHeadCalls: state.writeHeadCalls + 1,
                endCalls: state.endCalls + 1,
                ...withEndNotified(state),
              },
      })

      // Handler resolves with a streaming Response or FastResponse(ReadableStream)
      for (let fast of [false, true]) {
        if (state.resClosed || state.signalAborted) {
          transitions.push({
            action: { type: 'resolveStream', fast },
            next: {
              ...state,
              phase: 'done',
              resStream: 'cancelled',
              ...withEndNotified(state),
            },
          })
        } else if (state.method === 'HEAD') {
          transitions.push({
            action: { type: 'resolveStream', fast },
            next: {
              ...state,
              phase: 'done',
              resStream: 'cancelled',
              headersSent: true,
              resEnded: true,
              writeHeadCalls: state.writeHeadCalls + 1,
              endCalls: state.endCalls + 1,
              ...withEndNotified(state),
            },
          })
        } else if (state.method === 'GET') {
          transitions.push({
            action: { type: 'resolveStream', fast },
            next: {
              ...state,
              phase: 'streaming',
              resStream: 'open',
              headersSent: true,
              writeHeadCalls: state.writeHeadCalls + 1,
            },
          })
        }
      }

      // writeHead throws before streaming (e.g., invalid header character); stream must be cancelled
      if (state.method === 'GET' && !state.resClosed && !state.signalAborted) {
        transitions.push({
          action: { type: 'resolveInvalidHeadStream' },
          next: {
            ...state,
            phase: 'error_handler_running',
            resStream: 'cancelled',
            onErrorCalls: state.onErrorCalls + 1,
          },
        })
      }

      // Handler throws a genuine application error (even if res already closed)
      if (state.method === 'GET') {
        transitions.push({
          action: { type: 'throwAppError' },
          next: {
            ...state,
            phase: 'error_handler_running',
            onErrorCalls: state.onErrorCalls + 1,
          },
        })
      }
    } else if (state.phase === 'streaming') {
      if (!state.wroteChunk) {
        transitions.push({
          action: { type: 'streamChunkOk' },
          next: { ...state, wroteChunk: true },
        })
        transitions.push({
          action: { type: 'streamChunkBackpressure' },
          next: { ...state, phase: 'draining', wroteChunk: true },
        })
        transitions.push({
          action: { type: 'resWriteThrow' },
          next: {
            ...state,
            phase: 'done',
            resStream: 'cancelled',
            resDestroyed: true,
            onErrorCalls: state.onErrorCalls + 1,
            ...withEndNotified(state),
          },
        })
      }

      transitions.push({
        action: { type: 'streamEnd' },
        next: {
          ...state,
          phase: 'done',
          resStream: 'finished',
          resEnded: true,
          endCalls: state.endCalls + 1,
          ...withEndNotified(state),
        },
      })

      transitions.push({
        action: { type: 'streamError' },
        next: {
          ...state,
          phase: 'done',
          resStream: 'errored',
          resDestroyed: true,
          onErrorCalls: state.onErrorCalls + 1,
          ...withEndNotified(state),
        },
      })

      transitions.push({
        action: { type: 'resCloseDuringStream' },
        next: {
          ...state,
          phase: 'done',
          resStream: 'cancelled',
          resClosed: true,
          signalAborted: true,
          ...withEndNotified(state),
        },
      })

      transitions.push({
        action: { type: 'resDestroyDuringStream' },
        next: {
          ...state,
          phase: 'done',
          resStream: 'cancelled',
          resDestroyed: true,
          resClosed: true,
          signalAborted: true,
          ...withEndNotified(state),
        },
      })
    } else if (state.phase === 'draining') {
      transitions.push({
        action: { type: 'resDrain' },
        next: { ...state, phase: 'streaming' },
      })
      transitions.push({
        action: { type: 'resCloseDuringDrain' },
        next: {
          ...state,
          phase: 'done',
          resStream: 'cancelled',
          resClosed: true,
          signalAborted: true,
          ...withEndNotified(state),
        },
      })
      transitions.push({
        action: { type: 'resDestroyDuringDrain' },
        next: {
          ...state,
          phase: 'done',
          resStream: 'cancelled',
          resDestroyed: true,
          resClosed: true,
          signalAborted: true,
          ...withEndNotified(state),
        },
      })
    } else if (state.phase === 'error_handler_running') {
      if (!state.resClosed) {
        transitions.push({
          action: { type: 'resCloseDuringOnError' },
          next: {
            ...state,
            resClosed: true,
            signalAborted: true,
            ...withEndNotified(state),
          },
        })
      }

      transitions.push({
        action: { type: 'onErrorResolveBuffered' },
        next:
          state.resClosed || state.signalAborted || state.headersSent
            ? { ...state, phase: 'done', ...withEndNotified(state) }
            : {
                ...state,
                phase: 'done',
                headersSent: true,
                resEnded: true,
                writeHeadCalls: state.writeHeadCalls + 1,
                endCalls: state.endCalls + 1,
                ...withEndNotified(state),
              },
      })

      transitions.push({
        action: { type: 'onErrorResolveStream' },
        next:
          state.resClosed || state.signalAborted || state.headersSent
            ? {
                ...state,
                phase: 'done',
                errorStream: 'cancelled',
                ...withEndNotified(state),
              }
            : {
                ...state,
                phase: 'error_streaming',
                errorStream: 'open',
                headersSent: true,
                writeHeadCalls: state.writeHeadCalls + 1,
              },
      })

      transitions.push({
        action: { type: 'onErrorThrow' },
        next:
          state.resClosed || state.signalAborted || state.headersSent
            ? { ...state, phase: 'done', ...withEndNotified(state) }
            : {
                ...state,
                phase: 'done',
                headersSent: true,
                resEnded: true,
                writeHeadCalls: state.writeHeadCalls + 1,
                endCalls: state.endCalls + 1,
                ...withEndNotified(state),
              },
      })
    } else if (state.phase === 'error_streaming') {
      transitions.push({
        action: { type: 'errorStreamEnd' },
        next: {
          ...state,
          phase: 'done',
          errorStream: 'finished',
          resEnded: true,
          endCalls: state.endCalls + 1,
          ...withEndNotified(state),
        },
      })
      transitions.push({
        action: { type: 'resCloseDuringErrorStream' },
        next: {
          ...state,
          phase: 'done',
          errorStream: 'cancelled',
          resClosed: true,
          signalAborted: true,
          ...withEndNotified(state),
        },
      })
    } else if (state.phase === 'done' && state.resEnded && !state.resClosed) {
      transitions.push({
        action: { type: 'resCloseAfterFinish' },
        next: { ...state, resClosed: true },
      })
    }

    return transitions
  },

  invariants: {
    onEndAtMostOnce: (state) => state.onEndCalls <= 1,
    noDoubleEnd: (state) => state.endCalls <= 1,
    noSecondWriteHead: (state) => state.writeHeadCalls <= 1,
    onEndCalledWhenDone: (state) => state.phase !== 'done' || state.onEndCalls === 1,
    noLeakedPrimaryStreamWhenDone: (state) =>
      state.phase !== 'done' ||
      state.resStream === 'none' ||
      state.resStream === 'finished' ||
      state.resStream === 'cancelled' ||
      state.resStream === 'errored',
    noLeakedErrorStreamWhenDone: (state) =>
      state.phase !== 'done' ||
      state.errorStream === 'none' ||
      state.errorStream === 'finished' ||
      state.errorStream === 'cancelled',
    directReadSettledWhenDone: (state) =>
      state.phase !== 'done' || state.reqBody !== 'reading_direct',
    noAbortAfterCleanFinish: (state) => !state.resEnded || !state.signalAborted,
    abortedOnPrematureClose: (state) => !state.resClosed || state.resEnded || state.signalAborted,
    headNeverStreamsBody: (state) => state.method !== 'HEAD' || state.phase !== 'streaming',
  },

  liveness: {
    eventuallyDone: {
      kind: 'eventually',
      predicate: (state) => state.phase === 'done' && state.onEndCalls === 1,
    },
  },
}

// ============================================================================
// Model 2: serve() connection tracking & graceful / forced shutdown
// ============================================================================

type ConnSlotState = 'absent' | 'speculative' | 'active_req' | 'idle_keepalive' | 'closed'
type ServerState = 'listening' | 'draining' | 'stopped'

interface ServeShutdownState {
  server: ServerState
  conns: readonly [ConnSlotState, ConnSlotState]
  pendingRequests: number
}

type ServeShutdownAction =
  | { type: 'openSpeculative'; slot: 0 | 1 }
  | { type: 'startRequest'; slot: 0 | 1 }
  | { type: 'finishRequest'; slot: 0 | 1 }
  | { type: 'clientDisconnect'; slot: 0 | 1 }
  | { type: 'gracefulStop' }
  | { type: 'forceStop' }

function setSlot(
  conns: readonly [ConnSlotState, ConnSlotState],
  slot: 0 | 1,
  value: ConnSlotState,
): readonly [ConnSlotState, ConnSlotState] {
  return slot === 0 ? [value, conns[1]] : [conns[0], value]
}

function maybeStop(state: ServeShutdownState): ServeShutdownState {
  if (state.server === 'draining' && state.conns.every((c) => c === 'absent' || c === 'closed')) {
    return { ...state, server: 'stopped' }
  }
  return state
}

const serveShutdownModel: Model<ServeShutdownState, ServeShutdownAction> = {
  init(): ServeShutdownState {
    return {
      server: 'listening',
      conns: ['absent', 'absent'],
      pendingRequests: 0,
    }
  },

  next(state): Array<Transition<ServeShutdownState, ServeShutdownAction>> {
    let transitions: Array<Transition<ServeShutdownState, ServeShutdownAction>> = []

    if (state.server === 'stopped') return transitions

    // Connection & request actions (symmetry-break opening slot 1 after slot 0 is non-absent)
    for (let slot of [0, 1] as const) {
      let c = state.conns[slot]

      if (c === 'absent' && state.server === 'listening') {
        if (slot === 0 || state.conns[0] !== 'absent') {
          transitions.push({
            action: { type: 'openSpeculative', slot },
            next: { ...state, conns: setSlot(state.conns, slot, 'speculative') },
          })
        }
      }

      if ((c === 'speculative' || c === 'idle_keepalive') && state.server === 'listening') {
        transitions.push({
          action: { type: 'startRequest', slot },
          next: {
            ...state,
            conns: setSlot(state.conns, slot, 'active_req'),
            pendingRequests: state.pendingRequests + 1,
          },
        })
      }

      if (c === 'active_req') {
        let nextConn: ConnSlotState = state.server === 'listening' ? 'idle_keepalive' : 'closed'
        transitions.push({
          action: { type: 'finishRequest', slot },
          next: maybeStop({
            ...state,
            conns: setSlot(state.conns, slot, nextConn),
            pendingRequests: state.pendingRequests - 1,
          }),
        })
      }

      if (c === 'speculative' || c === 'idle_keepalive' || c === 'active_req') {
        transitions.push({
          action: { type: 'clientDisconnect', slot },
          next: maybeStop({
            ...state,
            conns: setSlot(state.conns, slot, 'closed'),
            pendingRequests: c === 'active_req' ? state.pendingRequests - 1 : state.pendingRequests,
          }),
        })
      }
    }

    // Graceful stop: closes speculative & idle keep-alive sockets immediately, waits for active_req
    if (state.server === 'listening') {
      let nextConns: [ConnSlotState, ConnSlotState] = [
        state.conns[0] === 'speculative' || state.conns[0] === 'idle_keepalive'
          ? 'closed'
          : state.conns[0],
        state.conns[1] === 'speculative' || state.conns[1] === 'idle_keepalive'
          ? 'closed'
          : state.conns[1],
      ]
      transitions.push({
        action: { type: 'gracefulStop' },
        next: maybeStop({
          ...state,
          server: 'draining',
          conns: nextConns,
        }),
      })
    }

    // Force stop (from listening or escalating from draining): closes all open sockets immediately
    if (state.server === 'listening' || state.server === 'draining') {
      let nextConns: [ConnSlotState, ConnSlotState] = [
        state.conns[0] === 'absent' ? 'absent' : 'closed',
        state.conns[1] === 'absent' ? 'absent' : 'closed',
      ]
      transitions.push({
        action: { type: 'forceStop' },
        next: {
          server: 'stopped',
          conns: nextConns,
          pendingRequests: 0,
        },
      })
    }

    return transitions
  },

  invariants: {
    pendingNonNegative: (state) => state.pendingRequests >= 0,
    pendingMatchesActiveConns: (state) =>
      state.pendingRequests === state.conns.filter((c) => c === 'active_req').length,
    stoppedHasNoOpenSockets: (state) =>
      state.server !== 'stopped' || state.conns.every((c) => c === 'absent' || c === 'closed'),
    stoppedHasZeroPending: (state) => state.server !== 'stopped' || state.pendingRequests === 0,
    drainingHasNoSpeculativeOrIdle: (state) =>
      state.server !== 'draining' ||
      state.conns.every((c) => c !== 'speculative' && c !== 'idle_keepalive'),
  },

  liveness: {
    stopEventuallyCompletes: {
      kind: 'leadsTo',
      when: (state) => state.server === 'draining',
      eventually: (state) => state.server === 'stopped' && state.pendingRequests === 0,
    },
  },
}

// ============================================================================
// Deterministic replay drivers
// ============================================================================

interface ControlledStream {
  stream: ReadableStream<Uint8Array>
  enqueue(bytes: Uint8Array): void
  close(): void
  error(err: Error): void
  pullEntered: PromiseWithResolvers<void>
  cancelled: PromiseWithResolvers<void>
  isCancelled: () => boolean
  isPulled: () => boolean
}

function createControlledStream(): ControlledStream {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  let cancelled = Promise.withResolvers<void>()
  let cancelledFlag = false
  let pulledFlag = false

  let handle: ControlledStream = {
    stream: undefined as unknown as ReadableStream<Uint8Array>,
    enqueue(bytes) {
      controller.enqueue(bytes)
    },
    close() {
      controller.close()
    },
    error(err) {
      controller.error(err)
    },
    pullEntered: Promise.withResolvers<void>(),
    cancelled,
    isCancelled: () => cancelledFlag,
    isPulled: () => pulledFlag,
  }

  handle.stream = new ReadableStream<Uint8Array>(
    {
      start(c) {
        controller = c
      },
      pull() {
        pulledFlag = true
        handle.pullEntered.resolve()
      },
      cancel() {
        cancelledFlag = true
        cancelled.resolve()
      },
    },
    { highWaterMark: 0 },
  )

  return handle
}

interface MockHarnessRes extends EventEmitter {
  req: NodeServerRequest
  headersSent: boolean
  writableFinished: boolean
  destroyed: boolean
  closed: boolean
  writableHighWaterMark: number
  writeHeadCalls: number
  endCalls: number
  destroyCalls: number
  nextWriteReturn: boolean
  throwOnWriteHead: Error | null
  throwOnWrite: Error | null
  writeInvoked: PromiseWithResolvers<void>
  writeHead(status: number, statusText?: unknown, headers?: unknown): this
  write(chunk: unknown): boolean
  end(chunk?: unknown): this
  destroy(error?: Error): this
  hasHeader(name: string): boolean
  getHeader(name: string): unknown
  removeHeader(name: string): void
  socket: {
    writableLength: number
    remoteAddress: string
    remoteFamily: string
    remotePort: number
  }
}

function createHarnessRes(req: NodeServerRequest): MockHarnessRes {
  let writeInvoked = Promise.withResolvers<void>()
  let emitter = new EventEmitter() as MockHarnessRes

  emitter.req = req
  emitter.headersSent = false
  emitter.writableFinished = false
  emitter.destroyed = false
  emitter.closed = false
  emitter.writableHighWaterMark = 16_384
  emitter.writeHeadCalls = 0
  emitter.endCalls = 0
  emitter.destroyCalls = 0
  emitter.nextWriteReturn = true
  emitter.throwOnWriteHead = null
  emitter.throwOnWrite = null
  emitter.writeInvoked = writeInvoked
  emitter.socket = {
    writableLength: 0,
    remoteAddress: '127.0.0.1',
    remoteFamily: 'IPv4',
    remotePort: 54321,
  }

  emitter.hasHeader = () => false
  emitter.getHeader = () => undefined
  emitter.removeHeader = () => {}

  emitter.writeHead = function () {
    if (emitter.throwOnWriteHead !== null) {
      let err = emitter.throwOnWriteHead
      emitter.throwOnWriteHead = null
      throw err
    }
    emitter.writeHeadCalls++
    emitter.headersSent = true
    return emitter
  }

  emitter.write = function () {
    emitter.writeInvoked.resolve()
    if (emitter.throwOnWrite !== null) {
      let err = emitter.throwOnWrite
      emitter.throwOnWrite = null
      throw err
    }
    return emitter.nextWriteReturn
  }

  emitter.end = function () {
    emitter.endCalls++
    emitter.writableFinished = true
    emitter.emit('finish')
    return emitter
  }

  emitter.destroy = function () {
    emitter.destroyCalls++
    emitter.destroyed = true
    return emitter
  }

  return emitter
}

async function replayRequestLifecycleTrace(
  trace: Array<TraceStep<RequestLifecycleState, RequestLifecycleAction>>,
  traceIndex: number,
): Promise<void> {
  let initState = trace[0].state
  let socket = new net.Socket()
  let req = new FastIncomingMessage(socket)
  req.httpVersionMajor = 1
  req.method = initState.method
  req.url = '/test'
  req.headers =
    initState.method === 'POST'
      ? { host: 'localhost', 'content-length': '5' }
      : { host: 'localhost' }

  let res = createHarnessRes(req)
  let handlerStarted = Promise.withResolvers<void>()
  let handlerDeferred = Promise.withResolvers<Response>()
  let capturedRequest!: Request
  let directReadPromise: Promise<string> | undefined
  let directReadOutcome: PromiseWithResolvers<{ ok: boolean; value?: string; error?: unknown }> =
    Promise.withResolvers()

  let primaryStream: ControlledStream | undefined
  let errorStream: ControlledStream | undefined
  let onErrorEntered = Promise.withResolvers<void>()
  let onErrorDeferred = Promise.withResolvers<Response | void>()
  let onErrorCalls = 0
  let onEndCalls = 0

  let listener = createInternalRequestListener(
    (request) => {
      capturedRequest = request
      handlerStarted.resolve()
      return handlerDeferred.promise
    },
    {
      onError() {
        onErrorCalls++
        onErrorEntered.resolve()
        return onErrorDeferred.promise
      },
    },
    {
      onRequestEnd() {
        onEndCalls++
      },
    },
  )

  let listenerPromise = Promise.resolve(listener(req, res as unknown as http.ServerResponse))
  await handlerStarted.promise

  let actionLog: string[] = []
  try {
    for (let stepIdx = 1; stepIdx < trace.length; stepIdx++) {
      let { action, state } = trace[stepIdx]
      if (!action) continue
      actionLog.push(action.type)
      let ctx = `trace #${traceIndex} (${initState.method}) step ${stepIdx} (${actionLog.join(' -> ')})`

      switch (action.type) {
        case 'startDirectRead': {
          directReadPromise = capturedRequest.text()
          void directReadPromise.then(
            (value) => directReadOutcome.resolve({ ok: true, value }),
            (error) => directReadOutcome.resolve({ ok: false, error }),
          )
          break
        }

        case 'reqBodyEnd': {
          req.push(Buffer.from('hello'))
          req.push(null)
          let outcome = await directReadOutcome.promise
          assert.equal(outcome.ok, true, `${ctx}: direct body read should resolve`)
          assert.equal(outcome.value, 'hello')
          break
        }

        case 'reqBodyAbort': {
          req.emit('aborted')
          let outcome = await directReadOutcome.promise
          assert.equal(outcome.ok, false, `${ctx}: direct body read should reject on abort`)
          break
        }

        case 'reqBodyClose': {
          req.emit('close')
          let outcome = await directReadOutcome.promise
          assert.equal(outcome.ok, false, `${ctx}: direct body read should reject on close`)
          break
        }

        case 'resolveBufferedWhileReadingDirect': {
          handlerDeferred.resolve(new FastResponse('early'))
          await listenerPromise
          // Simulate Node's resOnFinish dumping the unread incoming message body
          req._dump()
          let outcome = await directReadOutcome.promise
          assert.equal(outcome.ok, false, `${ctx}: _dump() must settle pending direct read`)
          break
        }

        case 'resCloseBeforeResolve': {
          res.closed = true
          res.emit('close')
          break
        }

        case 'throwAbortError': {
          handlerDeferred.reject(capturedRequest.signal.reason)
          await listenerPromise
          break
        }

        case 'resolveBuffered': {
          handlerDeferred.resolve(new FastResponse('ok'))
          await listenerPromise
          break
        }

        case 'resolveStream': {
          primaryStream = createControlledStream()
          let response = action.fast
            ? new FastResponse(primaryStream.stream)
            : new Response(primaryStream.stream)
          handlerDeferred.resolve(response)
          if (state.phase === 'streaming') {
            await primaryStream.pullEntered.promise
          } else {
            await listenerPromise
            await primaryStream.cancelled.promise
          }
          break
        }

        case 'resolveInvalidHeadStream': {
          primaryStream = createControlledStream()
          res.throwOnWriteHead = new TypeError('Invalid character in header content')
          handlerDeferred.resolve(new Response(primaryStream.stream))
          await onErrorEntered.promise
          await primaryStream.cancelled.promise
          break
        }

        case 'throwAppError': {
          handlerDeferred.reject(new Error('app failure'))
          await onErrorEntered.promise
          break
        }

        case 'streamChunkOk': {
          res.nextWriteReturn = true
          res.writeInvoked = Promise.withResolvers<void>()
          primaryStream!.pullEntered = Promise.withResolvers<void>()
          primaryStream!.enqueue(new Uint8Array([1, 2, 3]))
          await res.writeInvoked.promise
          await primaryStream!.pullEntered.promise
          break
        }

        case 'streamChunkBackpressure': {
          res.nextWriteReturn = false
          res.writeInvoked = Promise.withResolvers<void>()
          primaryStream!.enqueue(new Uint8Array([4, 5, 6]))
          await res.writeInvoked.promise
          // Flush microtasks so writeResponseBody reaches waitForDrainOrClose
          await Promise.resolve()
          break
        }

        case 'resWriteThrow': {
          res.throwOnWrite = new Error('write boom')
          primaryStream!.enqueue(new Uint8Array([7, 8, 9]))
          await listenerPromise
          await onErrorEntered.promise
          onErrorDeferred.resolve(undefined)
          await primaryStream!.cancelled.promise
          break
        }

        case 'streamEnd': {
          primaryStream!.close()
          await listenerPromise
          break
        }

        case 'streamError': {
          primaryStream!.error(new Error('stream failure'))
          await listenerPromise
          await onErrorEntered.promise
          onErrorDeferred.resolve(undefined)
          break
        }

        case 'resCloseDuringStream': {
          res.closed = true
          res.emit('close')
          await listenerPromise
          await primaryStream!.cancelled.promise
          break
        }

        case 'resDestroyDuringStream': {
          res.destroy()
          primaryStream!.enqueue(new Uint8Array([9]))
          await listenerPromise
          await primaryStream!.cancelled.promise
          break
        }

        case 'resDrain': {
          primaryStream!.pullEntered = Promise.withResolvers<void>()
          res.emit('drain')
          await primaryStream!.pullEntered.promise
          break
        }

        case 'resCloseDuringDrain': {
          res.closed = true
          res.emit('close')
          await listenerPromise
          await primaryStream!.cancelled.promise
          break
        }

        case 'resDestroyDuringDrain': {
          res.destroy()
          res.emit('drain')
          await listenerPromise
          await primaryStream!.cancelled.promise
          break
        }

        case 'resCloseDuringOnError': {
          res.closed = true
          res.emit('close')
          break
        }

        case 'onErrorResolveBuffered': {
          onErrorDeferred.resolve(new Response('err', { status: 500 }))
          await listenerPromise
          break
        }

        case 'onErrorResolveStream': {
          errorStream = createControlledStream()
          onErrorDeferred.resolve(new Response(errorStream.stream, { status: 500 }))
          if (state.phase === 'error_streaming') {
            await errorStream.pullEntered.promise
          } else {
            await listenerPromise
            await errorStream.cancelled.promise
          }
          break
        }

        case 'onErrorThrow': {
          let originalConsoleError = console.error
          console.error = () => {}
          try {
            onErrorDeferred.reject(new Error('onError failed'))
            await listenerPromise
          } finally {
            console.error = originalConsoleError
          }
          break
        }

        case 'errorStreamEnd': {
          errorStream!.close()
          await listenerPromise
          break
        }

        case 'resCloseDuringErrorStream': {
          res.closed = true
          res.emit('close')
          await listenerPromise
          await errorStream!.cancelled.promise
          break
        }

        case 'resCloseAfterFinish': {
          res.closed = true
          res.emit('close')
          break
        }
      }

      // Verify state parity after every transition
      assert.equal(onEndCalls, state.onEndCalls, `${ctx}: onEndCalls mismatch`)
      assert.equal(res.writeHeadCalls, state.writeHeadCalls, `${ctx}: writeHeadCalls mismatch`)
      assert.equal(res.endCalls, state.endCalls, `${ctx}: endCalls mismatch`)
      assert.equal(onErrorCalls, state.onErrorCalls, `${ctx}: onErrorCalls mismatch`)
      assert.equal(
        capturedRequest.signal.aborted,
        state.signalAborted,
        `${ctx}: request.signal.aborted mismatch`,
      )
      if (state.resStream === 'cancelled') {
        assert.equal(primaryStream!.isCancelled(), true, `${ctx}: primary stream must be cancelled`)
      }
      if (state.errorStream === 'cancelled') {
        assert.equal(errorStream!.isCancelled(), true, `${ctx}: error stream must be cancelled`)
      }
    }
  } finally {
    socket.destroy()
  }
}

async function replayServeShutdownTrace(
  trace: Array<TraceStep<ServeShutdownState, ServeShutdownAction>>,
  traceIndex: number,
): Promise<void> {
  interface SlotHandle {
    socket: net.Socket
    closed: PromiseWithResolvers<void>
    responseDone?: PromiseWithResolvers<void>
    serverResClosed?: PromiseWithResolvers<void>
    reqEntered?: PromiseWithResolvers<void>
    reqAborted?: PromiseWithResolvers<void>
    reqRelease?: PromiseWithResolvers<Response>
  }

  let slots: [SlotHandle | undefined, SlotHandle | undefined] = [undefined, undefined]

  let server = await serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      let slot = Number(new URL(request.url).searchParams.get('slot')) as 0 | 1
      let handle = slots[slot]!
      request.signal.addEventListener('abort', () => handle.reqAborted?.resolve(), { once: true })
      handle.reqEntered!.resolve()
      return handle.reqRelease!.promise
    },
  })

  // Track server-side res 'close' per slot so finishRequest waits for pendingRequests to decrement
  // deterministically even when the client read callback fires before server socket write completion.
  server.server.on('request', (req, res) => {
    let slot = Number(new URL(req.url ?? '/', 'http://localhost').searchParams.get('slot')) as 0 | 1
    let handle = slots[slot]
    if (handle?.serverResClosed !== undefined) {
      let gate = handle.serverResClosed
      res.once('close', () => gate.resolve())
    }
  })

  let stopPromise: Promise<void> | undefined
  let actionLog: string[] = []

  try {
    for (let stepIdx = 1; stepIdx < trace.length; stepIdx++) {
      let { action, state } = trace[stepIdx]
      if (!action) continue
      actionLog.push(action.type)
      let ctx = `serve trace #${traceIndex} step ${stepIdx} (${actionLog.join(' -> ')})`

      switch (action.type) {
        case 'openSpeculative': {
          let connected = Promise.withResolvers<void>()
          let closed = Promise.withResolvers<void>()
          let serverAccepted = Promise.withResolvers<void>()
          server.server.once('connection', () => serverAccepted.resolve())
          let socket = net.connect({ port: server.port, host: '127.0.0.1' }, () =>
            connected.resolve(),
          )
          socket.on('error', () => {})
          socket.once('close', () => closed.resolve())
          await Promise.all([connected.promise, serverAccepted.promise])
          slots[action.slot] = { socket, closed }
          break
        }

        case 'startRequest': {
          let handle = slots[action.slot]!
          handle.reqEntered = Promise.withResolvers<void>()
          handle.reqAborted = Promise.withResolvers<void>()
          handle.reqRelease = Promise.withResolvers<Response>()
          handle.responseDone = Promise.withResolvers<void>()
          handle.serverResClosed = Promise.withResolvers<void>()
          let received = ''
          let onData = (chunk: Buffer) => {
            received += chunk.toString('utf8')
            if (received.includes('\r\n\r\nok')) {
              handle.socket.removeListener('data', onData)
              handle.responseDone!.resolve()
            }
          }
          handle.socket.on('data', onData)
          handle.socket.write(
            `GET /?slot=${action.slot} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n`,
          )
          await handle.reqEntered.promise
          break
        }

        case 'finishRequest': {
          let handle = slots[action.slot]!
          handle.reqRelease!.resolve(new FastResponse('ok'))
          await Promise.all([handle.responseDone!.promise, handle.serverResClosed!.promise])
          if (state.conns[action.slot] === 'closed') {
            await handle.closed.promise
          }
          break
        }

        case 'clientDisconnect': {
          let handle = slots[action.slot]!
          let prevConn = trace[stepIdx - 1].state.conns[action.slot]
          handle.socket.destroy()
          await handle.closed.promise
          if (prevConn === 'active_req') {
            await handle.reqAborted!.promise
          }
          break
        }

        case 'gracefulStop': {
          stopPromise = server.stop(false)
          if (state.server === 'stopped') {
            await stopPromise
          } else {
            // Wait for any speculative or idle keep-alive slots to close
            for (let s of [0, 1] as const) {
              let prevConn = trace[stepIdx - 1].state.conns[s]
              if (prevConn === 'speculative' || prevConn === 'idle_keepalive') {
                await slots[s]!.closed.promise
              }
            }
          }
          break
        }

        case 'forceStop': {
          stopPromise = server.stop(true)
          await stopPromise
          for (let s of [0, 1] as const) {
            if (slots[s] !== undefined) await slots[s]!.closed.promise
          }
          break
        }
      }

      assert.equal(
        server.pendingRequests,
        state.pendingRequests,
        `${ctx}: pendingRequests mismatch`,
      )
    }

    if (stopPromise !== undefined) {
      await stopPromise
    }
  } finally {
    for (let s of [0, 1] as const) {
      slots[s]?.socket.destroy()
    }
    await server.stop(true)
  }
}

// ============================================================================
// Tests
// ============================================================================

describe('node-fetch-server formal models', () => {
  it('exhaustively verifies request/response lifecycle safety invariants and liveness', () => {
    let result = checkModel(requestLifecycleModel)
    assert.equal(result.ok, true, `Unexpected violation: ${JSON.stringify(result.violation)}`)
    assert.ok(result.stats.distinctStates > 30)
  })

  it('replays 100% of reachable request/response lifecycle transitions against real createInternalRequestListener', async () => {
    let result = checkModel(requestLifecycleModel)
    assert.equal(result.ok, true)

    let traces = extractTransitionCoveringTraces(result.graph)
    assert.ok(traces.length > 0)

    let covered = new Set<string>()
    for (let i = 0; i < traces.length; i++) {
      for (let stepIdx = 1; stepIdx < traces[i].length; stepIdx++) {
        let act = traces[i][stepIdx].action!
        covered.add(act.type === 'resolveStream' ? `resolveStream:${act.fast}` : act.type)
      }
      await replayRequestLifecycleTrace(traces[i], i)
    }

    for (let required of [
      'startDirectRead',
      'reqBodyEnd',
      'reqBodyAbort',
      'reqBodyClose',
      'resolveBufferedWhileReadingDirect',
      'resolveBuffered',
      'resolveStream:false',
      'resolveStream:true',
      'resolveInvalidHeadStream',
      'throwAppError',
      'throwAbortError',
      'resCloseBeforeResolve',
      'streamChunkOk',
      'streamChunkBackpressure',
      'streamEnd',
      'streamError',
      'resWriteThrow',
      'resCloseDuringStream',
      'resDestroyDuringStream',
      'resDrain',
      'resCloseDuringDrain',
      'resDestroyDuringDrain',
      'onErrorResolveBuffered',
      'onErrorResolveStream',
      'onErrorThrow',
      'resCloseDuringOnError',
      'errorStreamEnd',
      'resCloseDuringErrorStream',
      'resCloseAfterFinish',
    ]) {
      assert.ok(covered.has(required), `Expected traces to cover "${required}"`)
    }
  })

  it('exhaustively verifies serve() shutdown safety invariants and liveness', () => {
    let result = checkModel(serveShutdownModel)
    assert.equal(result.ok, true, `Unexpected violation: ${JSON.stringify(result.violation)}`)
    assert.ok(result.stats.distinctStates > 20)
  })

  it('replays 100% of reachable serve() shutdown transitions against real TCP sockets', async () => {
    let result = checkModel(serveShutdownModel)
    assert.equal(result.ok, true)

    let traces = extractTransitionCoveringTraces(result.graph)
    assert.ok(traces.length > 0)

    for (let i = 0; i < traces.length; i++) {
      await replayServeShutdownTrace(traces[i], i)
    }
  })

  it('cancels standard Response ReadableStream bodies on HEAD requests and sendResponse() on destroyed responses', async () => {
    let socket = new net.Socket()
    try {
      let req = new FastIncomingMessage(socket)
      req.httpVersionMajor = 1
      req.method = 'HEAD'
      req.url = '/'
      req.headers = { host: 'localhost' }
      let res = createHarnessRes(req)

      let headStream = createControlledStream()
      await sendResponse(res as unknown as NodeServerResponse, new Response(headStream.stream))
      await headStream.cancelled.promise
      assert.equal(headStream.isCancelled(), true)
      assert.equal(res.endCalls, 1)

      let req2 = new FastIncomingMessage(socket)
      req2.httpVersionMajor = 1
      req2.method = 'GET'
      req2.url = '/'
      req2.headers = { host: 'localhost' }
      let res2 = createHarnessRes(req2)
      res2.destroy()

      let destroyedStream = createControlledStream()
      await sendResponse(
        res2 as unknown as NodeServerResponse,
        new Response(destroyedStream.stream),
      )
      await destroyedStream.cancelled.promise
      assert.equal(destroyedStream.isCancelled(), true)
      assert.equal(destroyedStream.isPulled(), false)
      assert.equal(res2.writeHeadCalls, 0)
    } finally {
      socket.destroy()
    }
  })

  it('cancels streaming error Response returned by onError after headers are already sent', async () => {
    let socket = new net.Socket()
    try {
      let req = new FastIncomingMessage(socket)
      req.httpVersionMajor = 1
      req.method = 'GET'
      req.url = '/'
      req.headers = { host: 'localhost' }
      let res = createHarnessRes(req)

      let primary = createControlledStream()
      let fallback = createControlledStream()
      let listener = createRequestListener(() => new Response(primary.stream), {
        onError: () => new Response(fallback.stream, { status: 500 }),
      })

      let done = Promise.resolve(listener(req, res as unknown as http.ServerResponse))
      await primary.pullEntered.promise
      primary.error(new Error('mid-stream failure'))
      await done
      await fallback.cancelled.promise
      assert.equal(fallback.isCancelled(), true)
    } finally {
      socket.destroy()
    }
  })

  it('absorbs late req errors after request.body.cancel() and respects synchronous backpressure pause in pull()', async () => {
    let socket = new net.Socket()
    try {
      let rawReq = new stream.PassThrough()
      let req = rawReq as unknown as http.IncomingMessage
      req.socket = socket
      req.httpVersionMajor = 1
      req.method = 'POST'
      req.url = '/upload'
      req.headers = { host: 'localhost', 'content-length': '100' }
      let res = createHarnessRes(req)

      let request = createRequest(req, res as unknown as NodeServerResponse)
      let reader = request.body!.getReader()
      let firstRead = reader.read()
      rawReq.write(Buffer.from('chunk-1'))
      let chunk = await firstRead
      assert.equal(Buffer.from(chunk.value!).toString('utf8'), 'chunk-1')

      // Consumer cancels the stream early; a subsequent socket error on req must not crash Node
      await reader.cancel()
      assert.doesNotThrow(() => req.emit('error', new Error('ECONNRESET after cancel')))

      // Synchronous data emission during pull() must not be immediately undone by req.resume()
      let paused = false
      let resumedAfterPause = false
      let rawSyncReq = new stream.Readable({
        read() {},
      })
      let syncReq = rawSyncReq as unknown as http.IncomingMessage
      syncReq.socket = socket
      syncReq.httpVersionMajor = 1
      syncReq.method = 'POST'
      syncReq.url = '/backpressure'
      syncReq.headers = { host: 'localhost', 'content-length': '10' }
      let origOn = rawSyncReq.on.bind(rawSyncReq)
      rawSyncReq.on = function (event: string | symbol, listener: (...args: unknown[]) => void) {
        let result = origOn(event, listener)
        if (event === 'data') {
          listener(Buffer.from('sync-chunk'))
        }
        return result
      } as typeof rawSyncReq.on
      rawSyncReq.pause = function () {
        paused = true
        return rawSyncReq
      }
      rawSyncReq.resume = function () {
        if (paused) resumedAfterPause = true
        return rawSyncReq
      }

      let res2 = createHarnessRes(syncReq)
      let req2 = createRequest(syncReq, res2 as unknown as NodeServerResponse)
      let reader2 = req2.body!.getReader()
      let read2 = await reader2.read()
      assert.equal(Buffer.from(read2.value!).toString('utf8'), 'sync-chunk')
      assert.equal(paused, true)
      assert.equal(resumedAfterPause, false)
      await reader2.cancel()
    } finally {
      socket.destroy()
    }
  })

  it('rejects pending FastIncomingMessage direct body read when server responds early over real HTTP', async (t) => {
    let bodyReadPromise: Promise<string> | undefined
    let bodyReadSettled = Promise.withResolvers<{ ok: boolean; error?: unknown }>()

    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        bodyReadPromise = request.text()
        void bodyReadPromise.then(
          () => bodyReadSettled.resolve({ ok: true }),
          (error) => bodyReadSettled.resolve({ ok: false, error }),
        )
        // Respond immediately before the client sends the rest of the POST body
        return new FastResponse('Unauthorized', { status: 401 })
      },
    })
    t.after(() => server.stop(true))

    let socket = net.connect({ port: server.port, host: '127.0.0.1' })
    socket.on('error', () => {})
    t.after(() => socket.destroy())
    let responseReceived = Promise.withResolvers<string>()
    let buf = ''
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      if (buf.includes('Unauthorized')) {
        responseReceived.resolve(buf)
      }
    })
    socket.write(
      'POST /upload HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 1000\r\nConnection: close\r\n\r\npart',
    )

    let raw = await responseReceived.promise
    assert.ok(raw.includes('401'))
    let outcome = await bodyReadSettled.promise
    assert.equal(outcome.ok, false)
    assert.equal((outcome.error as { name?: string })?.name, 'AbortError')
  })

  it('handles already-closed HTTP/2 responses in sendResponse() and createRequestListener() without hanging or leaking streams', async (t) => {
    let closedStreamChecked = Promise.withResolvers<void>()
    let sendResponseDone = Promise.withResolvers<void>()
    let listenerDone = Promise.withResolvers<void>()
    let signalWasAborted = false
    let bodyStream = createControlledStream()
    let listenerStream = createControlledStream()

    let h2Server = http2.createServer((req, res) => {
      let path = req.url ?? '/'
      res.once('close', () => {
        if (path === '/send') {
          void sendResponse(res, new Response(bodyStream.stream)).then(() =>
            sendResponseDone.resolve(),
          )
        } else if (path === '/listener') {
          let listener = createRequestListener((request) => {
            signalWasAborted = request.signal.aborted
            return new Response(listenerStream.stream)
          })
          void Promise.resolve(
            listener(req as unknown as http.IncomingMessage, res as unknown as http.ServerResponse),
          ).then(() => listenerDone.resolve())
        }
        closedStreamChecked.resolve()
      })
    })
    await new Promise<void>((resolve) => h2Server.listen(0, '127.0.0.1', resolve))
    t.after(() => new Promise<void>((resolve) => h2Server.close(() => resolve())))

    let port = (h2Server.address() as net.AddressInfo).port
    let client = http2.connect(`http://127.0.0.1:${port}`)
    t.after(() => client.destroy())

    // 1. sendResponse() on an already-closed HTTP/2 stream must cancel the stream without pulling
    let h2Req1 = client.request({ ':path': '/send', ':method': 'GET' })
    h2Req1.on('error', () => {})
    h2Req1.end()
    h2Req1.close(http2.constants.NGHTTP2_CANCEL)
    await sendResponseDone.promise
    await bodyStream.cancelled.promise
    assert.equal(bodyStream.isCancelled(), true)
    assert.equal(bodyStream.isPulled(), false)

    // 2. createRequestListener() on an already-closed HTTP/2 stream must see request.signal.aborted
    let h2Req2 = client.request({ ':path': '/listener', ':method': 'GET' })
    h2Req2.on('error', () => {})
    h2Req2.end()
    h2Req2.close(http2.constants.NGHTTP2_CANCEL)
    await listenerDone.promise
    await listenerStream.cancelled.promise
    assert.equal(signalWasAborted, true)
    assert.equal(listenerStream.isCancelled(), true)
    assert.equal(listenerStream.isPulled(), false)
  })

  it('does not swallow another request abort error on a healthy connection or deadlock serve().stop()', async (t) => {
    let req1Aborted = Promise.withResolvers<unknown>()
    let req1Entered = Promise.withResolvers<void>()
    let onErrorCalls = 0

    let server = await serve({
      port: 0,
      hostname: '127.0.0.1',
      onError() {
        onErrorCalls++
        return new Response('shared error', { status: 500 })
      },
      async fetch(request) {
        let pathname = new URL(request.url).pathname
        if (pathname === '/first') {
          req1Entered.resolve()
          try {
            await request.text()
            return new Response('unexpected')
          } catch (error) {
            req1Aborted.resolve(error)
            throw error
          }
        }
        // Reject a healthy second request with the first request's abort error
        throw await req1Aborted.promise
      },
    })
    t.after(() => server.stop(true))

    let s1 = net.connect({ port: server.port, host: '127.0.0.1' })
    s1.on('error', () => {})
    await new Promise<void>((resolve) => s1.once('connect', resolve))
    s1.write('POST /first HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 100\r\n\r\nhi')
    await req1Entered.promise
    s1.destroy()

    let res2 = await fetch(`${server.url.origin}/second`)
    assert.equal(res2.status, 500)
    assert.equal(await res2.text(), 'shared error')
    assert.equal(onErrorCalls, 1)

    // Graceful stop must complete cleanly with zero pendingRequests
    await server.stop(false)
    assert.equal(server.pendingRequests, 0)
  })

  it('closes lifecycle when a buffered FastResponse drain is interrupted and cancels single-chunk Content-Length streams on end() throw', async () => {
    let socket = new net.Socket()
    try {
      // 1. Sync FastResponse hitting backpressure drain -> res.destroy() aborts signal & notifies onEnd
      let req1 = new FastIncomingMessage(socket)
      req1.httpVersionMajor = 1
      req1.method = 'GET'
      req1.url = '/'
      req1.headers = { host: 'localhost' }
      let res1 = createHarnessRes(req1)
      res1.writableHighWaterMark = 2
      res1.nextWriteReturn = false

      let capturedSignal!: AbortSignal
      let onEndCalls = 0
      let listener1 = createInternalRequestListener(
        (request) => {
          capturedSignal = request.signal
          return new FastResponse('buffered-body')
        },
        undefined,
        {
          onRequestEnd() {
            onEndCalls++
          },
        },
      )

      let drainDone = Promise.resolve(listener1(req1, res1 as unknown as http.ServerResponse))
      await res1.writeInvoked.promise
      res1.destroy()
      res1.emit('drain')
      await drainDone
      assert.equal(capturedSignal.aborted, true)
      assert.equal(onEndCalls, 1)
      assert.equal(res1.endCalls, 0)

      // 2. Single-chunk Content-Length fast path where res.end(chunk) throws must cancel the stream
      let req2 = new FastIncomingMessage(socket)
      req2.httpVersionMajor = 1
      req2.method = 'GET'
      req2.url = '/'
      req2.headers = { host: 'localhost' }
      let res2 = createHarnessRes(req2)
      res2.end = function () {
        throw new Error('end boom')
      }
      let singleChunkStream = createControlledStream()
      let onErrorCalled = Promise.withResolvers<void>()
      let listener2 = createRequestListener(
        () =>
          new Response(singleChunkStream.stream, {
            headers: { 'Content-Length': '3' },
          }),
        {
          onError() {
            onErrorCalled.resolve()
          },
        },
      )

      let done2 = Promise.resolve(listener2(req2, res2 as unknown as http.ServerResponse))
      await singleChunkStream.pullEntered.promise
      singleChunkStream.enqueue(new Uint8Array([1, 2, 3]))
      await done2
      await onErrorCalled.promise
      await singleChunkStream.cancelled.promise
      assert.equal(singleChunkStream.isCancelled(), true)
      assert.equal(res2.destroyCalls, 1)
    } finally {
      socket.destroy()
    }
  })
})
