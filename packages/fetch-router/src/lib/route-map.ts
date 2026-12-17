import { RoutePattern } from '@remix-run/route-pattern'
import type { CreateHrefArgs } from '@remix-run/route-pattern/href'
import { createHref } from '@remix-run/route-pattern/href'
import type { JoinPatterns } from '@remix-run/route-pattern/join'
import { joinPatterns } from '@remix-run/route-pattern/join'

import { routeBrand } from './request-methods.ts'
import type { RequestMethod } from './request-methods.ts'
import type { Simplify } from './type-utils.ts'

/**
 * A map of route names to {@link Route} objects or nested route maps.
 */
export interface RouteMap<pattern extends string = string> {
  /**
   * Named route or nested route map.
   */
  [name: string]: Route<RequestMethod | 'ANY', pattern> | RouteMap<pattern>
}

/**
 * A route definition that includes a request method and pattern.
 */
export class Route<
  method extends RequestMethod | 'ANY' = RequestMethod | 'ANY',
  pattern extends string = string,
> {
  readonly [routeBrand] = true

  /**
   * The HTTP method this route matches.
   */
  readonly method: method | 'ANY'

  /**
   * The parsed route-pattern AST. Useful for advanced consumers (e.g. matchers) that want to skip
   * re-parsing the source string.
   */
  readonly pattern: RoutePattern<pattern>

  /**
   * @param method The HTTP method this route matches
   * @param pattern The route-pattern source string or pre-parsed AST
   */
  constructor(method: method | 'ANY', pattern: pattern | RoutePattern<pattern>) {
    this.method = method
    this.pattern = typeof pattern === 'string' ? RoutePattern.parse(pattern) : pattern
  }

  /**
   * Build a URL href for this route using the given route params and href options.
   *
   * Parameter encoding and structural checks are best-effort hardening, not a substitute for
   * validating untrusted inputs.
   *
   * @param args Route params and href options
   * @returns The built URL href
   */
  href(...args: CreateHrefArgs<pattern>): string {
    return createHref(this.pattern, ...args)
  }
}

/**
 * Build a {@link Route} type from a request method and pattern.
 */
// oxfmt-ignore
export type BuildRoute<method extends RequestMethod | 'ANY', pattern extends string | RoutePattern> =
  pattern extends string ? Route<method, pattern> :
  pattern extends RoutePattern<infer source extends string> ? Route<method, source> :
  never

/**
 * Create a route map from a set of route definitions.
 *
 * @param defs The route definitions
 * @returns The route map
 */
export function createRoutes<const defs extends RouteDefs>(defs: defs): BuildRouteMap<'/', defs>
/**
 * Create a route map from a set of route definitions with a base pattern.
 *
 * @param base The base pattern for all routes
 * @param defs The route definitions
 * @returns The route map
 */
export function createRoutes<base extends string, const defs extends RouteDefs>(
  base: base | RoutePattern<base>,
  defs: defs,
): BuildRouteMap<base, defs>
export function createRoutes(baseOrDefs: any, defs?: RouteDefs): RouteMap {
  let baseIsPattern = typeof baseOrDefs === 'string' || baseOrDefs instanceof RoutePattern
  if (baseIsPattern) {
    let baseAst: RoutePattern =
      typeof baseOrDefs === 'string' ? RoutePattern.parse(baseOrDefs) : baseOrDefs
    return buildRouteMap(baseAst, defs!)
  }
  return buildRouteMap(RoutePattern.parse('/'), baseOrDefs)
}

function buildRouteMap<base extends string, defs extends RouteDefs>(
  base: RoutePattern<base>,
  defs: defs,
): BuildRouteMap<base, defs> {
  let routes: any = {}

  for (let key in defs) {
    let def = defs[key]

    if (def instanceof Route) {
      routes[key] = new Route(def.method, joinPatterns(base, def.pattern))
    } else if (typeof def === 'string') {
      routes[key] = new Route('ANY', joinPatterns(base, RoutePattern.parse(def)))
    } else if (def instanceof RoutePattern) {
      routes[key] = new Route('ANY', joinPatterns(base, def))
    } else if (typeof def === 'object' && def != null && 'pattern' in def) {
      let defPattern: RoutePattern =
        typeof def.pattern === 'string' ? RoutePattern.parse(def.pattern) : (def as any).pattern
      routes[key] = new Route((def as any).method ?? 'ANY', joinPatterns(base, defPattern))
    } else {
      routes[key] = buildRouteMap(base, def as any)
    }
  }

  return routes
}

// oxfmt-ignore
export type BuildRouteMap<base extends string, defs extends RouteDefs> = Simplify<{
  -readonly [name in keyof defs]: (
    defs[name] extends Route<infer method extends RequestMethod | 'ANY', infer pattern extends string> ? Route<method, JoinPatterns<base, pattern>> :
    defs[name] extends RouteDef ? BuildRouteWithBase<base, defs[name]> :
    defs[name] extends RouteDefs ? BuildRouteMap<base, defs[name]> :
    never
  )
}>

// oxfmt-ignore
type BuildRouteWithBase<base extends string, def extends RouteDef> =
  def extends string ? Route<'ANY', JoinPatterns<base, def>> :
  def extends RoutePattern<infer pattern extends string> ? Route<'ANY', JoinPatterns<base, pattern>> :
  def extends { method: infer method extends RequestMethod | 'ANY', pattern: infer pattern } ? (
    pattern extends string ? Route<method, JoinPatterns<base, pattern>> :
    pattern extends RoutePattern<infer source extends string> ? Route<method, JoinPatterns<base, source>> :
    never
  ) :
  never

/**
 * A map of route names to route definitions.
 */
export interface RouteDefs {
  /**
   * Named route definition or nested route definition map.
   */
  [name: string]: Route | RouteDef | RouteDefs
}

/**
 * A route definition that can be a string pattern, pre-parsed `RoutePattern`, or an object with
 * method and pattern.
 */
export type RouteDef<source extends string = string> =
  | source
  | RoutePattern<source>
  | { method?: RequestMethod; pattern: source | RoutePattern<source> }
