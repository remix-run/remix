import { createMultiMatcher } from '@remix-run/route-pattern/match'
import * as Specificity from '@remix-run/route-pattern/specificity'

import type { AnyMiddleware, MiddlewareContext } from './middleware.ts'
import type { RequestContext } from './request-context.ts'
import { createRouterCore } from './router-core.ts'
import type { AnyContext, MatchData, Router, RouterOptions } from './router-core.ts'

/**
 * Create a new router backed by full URL route pattern matching.
 *
 * @param options Options to configure the router
 * @returns The new router
 */
export function createRouter<
  context extends AnyContext = RequestContext,
  const middleware extends readonly AnyMiddleware[] = readonly AnyMiddleware[],
>(options?: RouterOptions<context, middleware>): Router<MiddlewareContext<middleware, context>> {
  return createRouterCore(options, {
    createMatcher: () => createMultiMatcher<MatchData>(),
    isEqualSpecificity: Specificity.equal,
    ignoreCase: false,
  })
}
