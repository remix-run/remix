import type { RequestHandler } from './controller.ts'
import { getRejectionReason, throwIfRequestAborted } from './request-abort.ts'
import type {
  ContextEntries,
  ContextEntry,
  ContextWithEntries,
  ContextWithEntry,
  RequestContext,
} from './request-context.ts'

/**
 * A middleware of any context transform.
 */
export type AnyMiddleware = Middleware<ContextTransform>

type ContextTransform =
  | ContextEntry
  | ContextEntries
  | (<context extends RequestContext<any, any>>(context: context) => RequestContext<any, any>)

type EmptyContextTransform = readonly []

declare const contextTransform: unique symbol

type TransformOf<middleware> =
  middleware extends Middleware<infer transform> ? transform : EmptyContextTransform

type ContextWithTransform<
  context extends RequestContext<any, any>,
  transform,
> = transform extends ContextEntries
  ? ContextWithEntries<context, transform>
  : transform extends ContextEntry
    ? ContextWithEntry<context, transform>
    : transform extends {
          <inputContext extends context>(context: inputContext): infer output
        }
      ? output extends RequestContext<any, any>
        ? output
        : context
      : context

/**
 * Resolves the request-context type produced by a middleware tuple.
 *
 * Conditional entries like `...(isDev ? [logger()] : [])` may not run, so their values are not
 * added to the context. Plain arrays, which have no known order, resolve to the base context.
 */
export type MiddlewareContext<
  middleware extends readonly AnyMiddleware[],
  context extends RequestContext<any, any> = RequestContext,
> = middleware extends readonly [
  infer first extends AnyMiddleware,
  ...infer rest extends readonly AnyMiddleware[],
]
  ? MiddlewareContext<rest, ContextWithTransform<context, TransformOf<first>>>
  : middleware extends readonly [
        ...infer init extends readonly AnyMiddleware[],
        infer last extends AnyMiddleware,
      ]
    ? ContextWithTransform<MiddlewareContext<init, context>, TransformOf<last>>
    : context

/**
 * A special kind of request handler that either returns a response or passes control
 * to the next middleware or request handler in the chain.
 *
 * @param context The request context
 * @param next A function that invokes the next middleware or request handler in the chain
 * @returns A response to short-circuit the chain, or the response from `next()` to continue
 *
 * The generic describes the context effect this middleware has. Use a `{ key, value }` object for
 * middleware that provides one context value, add a `property` field to install a direct context
 * property, or use {@link ContextEntries} for multiple values.
 */
export type Middleware<transform extends ContextTransform = EmptyContextTransform> = ((
  context: RequestContext<any>,
  next: NextFunction,
) => Response | Promise<Response>) & {
  /**
   * Type-only metadata that carries the middleware's declared context effect.
   */
  readonly [contextTransform]?: transform | undefined
}

/**
 * Creates a reusable middleware chain while preserving its exact tuple type.
 *
 * Prefer plain inline arrays for `middleware` options on routers, controllers, and actions. Use
 * this helper when a middleware chain is stored in a variable and its exact type must be preserved,
 * such as when deriving {@link MiddlewareContext} from the chain, exporting the chain for reuse, or
 * returning it from a factory.
 *
 * @param middleware The middleware functions to run in order.
 * @returns The middleware chain with its tuple type preserved.
 */
export function createMiddleware<const middleware extends readonly AnyMiddleware[]>(
  ...middleware: middleware
): middleware {
  return middleware
}

/**
 * A function that invokes the next middleware or handler in the chain.
 *
 * @returns The response from the downstream handler
 */
export type NextFunction = () => Promise<Response>

const noop = () => {}

// Cancels a downstream response left behind when middleware throws or aborts after calling next()
function cancelAbandonedResponse(
  promise: Promise<Response> | undefined,
  reason: unknown,
  excluded?: unknown,
): void {
  if (promise === undefined) return
  void promise
    .then((response) => {
      if (
        response instanceof Response &&
        response !== excluded &&
        response.body !== null &&
        !response.body.locked
      ) {
        return response.body.cancel(reason)
      }
    })
    .catch(noop)
}

export function runMiddleware(
  middleware: AnyMiddleware[],
  context: RequestContext<any, any>,
  handler: RequestHandler<any>,
): Promise<Response> {
  let signal = context.request.signal
  let index = -1

  // Waits for downstream work to settle, then rejects with the abort reason if the request aborted
  function settleAndCheckAbort(promise: Promise<Response>): Promise<Response> {
    return promise.then(
      (response) => {
        throwIfRequestAborted(signal, response)
        return response
      },
      (error) => {
        throw getRejectionReason(signal, error)
      },
    )
  }

  function dispatch(i: number): Response | Promise<Response> {
    if (i <= index) throw new Error('next() called multiple times')
    index = i

    throwIfRequestAborted(signal)

    let fn = middleware[i]
    if (!fn) {
      let result = handler(context)
      if (result instanceof Response) {
        throwIfRequestAborted(signal, result)
        return result
      }

      return settleAndCheckAbort(Promise.resolve(result))
    }

    let nextPromise: Promise<Response> | undefined
    let next: NextFunction = () => {
      if (nextPromise !== undefined) {
        return Promise.reject(new Error('next() called multiple times'))
      }

      try {
        let result = dispatch(i + 1)
        if (result instanceof Promise) {
          // Mark handled immediately so middleware that calls next() and later short-circuits
          // or throws cannot trigger an unhandled rejection
          result.then(undefined, noop)
          nextPromise = result
        } else {
          nextPromise = Promise.resolve(result)
        }
      } catch (error) {
        nextPromise = Promise.reject(getRejectionReason(signal, error))
        nextPromise.then(undefined, noop)
      }

      return nextPromise
    }

    let result: Response | Promise<Response>
    try {
      result = fn(context, next)
    } catch (error) {
      let reason = getRejectionReason(signal, error)
      cancelAbandonedResponse(nextPromise, reason, signal.aborted ? undefined : error)
      throw reason
    }

    if (result instanceof Response) {
      if (signal.aborted) {
        cancelAbandonedResponse(nextPromise, signal.reason, result)
      }
      throwIfRequestAborted(signal, result)
      return result
    }

    // Direct passthrough (`return next()`): downstream checks for aborts when it settles, but it
    // may have settled before an abort that happened while this middleware was running
    if (result === nextPromise && nextPromise !== undefined) {
      return signal.aborted ? settleAndCheckAbort(nextPromise) : nextPromise
    }

    let then: unknown
    if (result instanceof Promise) {
      then = result.then
    } else if (result != null) {
      try {
        then = (result as PromiseLike<Response>).then
      } catch (error) {
        let reason = getRejectionReason(signal, error)
        cancelAbandonedResponse(nextPromise, reason, signal.aborted ? undefined : error)
        throw reason
      }
    }

    if (typeof then === 'function') {
      let promise = result instanceof Promise ? result : Promise.resolve(result)
      return promise.then(
        (response) => {
          if (response instanceof Response) {
            if (signal.aborted) {
              cancelAbandonedResponse(nextPromise, signal.reason, response)
            }
            throwIfRequestAborted(signal, response)
            return response
          }
          if (nextPromise !== undefined) {
            return signal.aborted ? settleAndCheckAbort(nextPromise) : nextPromise
          }
          throwIfRequestAborted(signal)
          throw new Error('Middleware must return a Response or call next()')
        },
        (error) => {
          let reason = getRejectionReason(signal, error)
          cancelAbandonedResponse(nextPromise, reason, signal.aborted ? undefined : error)
          throw reason
        },
      )
    }

    if (nextPromise !== undefined) {
      return signal.aborted ? settleAndCheckAbort(nextPromise) : nextPromise
    }

    throwIfRequestAborted(signal)
    throw new Error('Middleware must return a Response or call next()')
  }

  try {
    let result = dispatch(0)
    return result instanceof Promise ? result : Promise.resolve(result)
  } catch (error) {
    return Promise.reject(getRejectionReason(signal, error))
  }
}
