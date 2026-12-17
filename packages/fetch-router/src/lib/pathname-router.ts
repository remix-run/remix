import { createPathnameMultiMatcher } from '@remix-run/route-pattern/match/pathname'
import type { Match, MatcherLimits, MatchParamMeta } from '@remix-run/route-pattern/match/pathname'

import type { AnyMiddleware, MiddlewareContext } from './middleware.ts'
import type { RequestContext } from './request-context.ts'
import { createRouterCore } from './router-core.ts'
import type { AnyContext, MatchData, Router, RouterOptions } from './router-core.ts'

/**
 * Options for creating a pathname-only router.
 */
export interface PathnameRouterOptions<
  context extends AnyContext = RequestContext,
  middleware extends readonly AnyMiddleware[] = readonly AnyMiddleware[],
> extends RouterOptions<context, middleware> {
  /**
   * When `true`, pathname matching is case-insensitive. Defaults to `false`.
   */
  ignoreCase?: boolean
  /**
   * Overrides for pathname matcher resource limits.
   */
  limits?: Partial<MatcherLimits>
}

function isEqualPathnameSpecificity(
  a: Match<string, MatchData>,
  b: Match<string, MatchData>,
): boolean {
  let aRanges: ReadonlyArray<MatchParamMeta> = a.paramsMeta.pathname
  let bRanges: ReadonlyArray<MatchParamMeta> = b.paramsMeta.pathname
  let aIndex = 0
  let bIndex = 0

  while (aIndex < aRanges.length || bIndex < bRanges.length) {
    let aRange = aRanges[aIndex]
    let bRange = bRanges[bIndex]

    if (aRange === undefined || bRange === undefined) return false

    let pos = aRange.begin < bRange.begin ? aRange.begin : bRange.begin
    if (pos < aRange.begin || pos < bRange.begin) return false
    if (aRange.type !== bRange.type) return false

    pos = aRange.end < bRange.end ? aRange.end : bRange.end
    if (pos >= aRange.end) aIndex += 1
    if (pos >= bRange.end) bIndex += 1
  }

  return true
}

/**
 * Create a lightweight router backed by pathname-only route matching.
 *
 * Avoids bundling full-URL hostname, protocol, port, punycode, search, and complex pattern
 * state-matching internals, making it well-suited for edge and serverless worker runtimes.
 *
 * @param options Options to configure the pathname router
 * @returns The new router
 */
export function createPathnameRouter<
  context extends AnyContext = RequestContext,
  const middleware extends readonly AnyMiddleware[] = readonly AnyMiddleware[],
>(
  options?: PathnameRouterOptions<context, middleware>,
): Router<MiddlewareContext<middleware, context>> {
  let ignoreCase = options?.ignoreCase ?? false
  let limits = options?.limits

  return createRouterCore(options, {
    createMatcher: () => createPathnameMultiMatcher<MatchData>({ ignoreCase, limits }),
    isEqualSpecificity: isEqualPathnameSpecificity,
    ignoreCase,
  })
}
