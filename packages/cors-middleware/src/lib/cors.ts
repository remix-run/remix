import type { Middleware, RequestContext } from '@remix-run/fetch-router'
import { Vary } from '@remix-run/headers/vary'

const defaultCorsMethods = ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE']

type OriginMatcher = string | RegExp | ReadonlyArray<string | RegExp>

/**
 * Return shape for a dynamic CORS origin resolver.
 */
export type CorsOriginResolverResult = '*' | string | boolean | null | undefined

/**
 * Resolves the allowed origin for a given request origin.
 */
export interface CorsOriginResolver {
  /**
   * Resolves the allowed origin for a request with an `Origin` header.
   */
  (
    origin: string,
    context: RequestContext,
  ): CorsOriginResolverResult | Promise<CorsOriginResolverResult>
}

/**
 * Accepted forms for configuring allowed CORS origins.
 */
export type CorsOrigin = OriginMatcher | boolean | CorsOriginResolver

/**
 * Return shape for a dynamic allowed-headers resolver.
 */
export type CorsAllowedHeadersResolverResult = readonly string[] | null | undefined

/**
 * Resolves the allowed request headers for a preflight request.
 */
export interface CorsAllowedHeadersResolver {
  /**
   * Resolves the request headers allowed by a preflight request.
   */
  (
    request: Request,
    context: RequestContext,
  ): CorsAllowedHeadersResolverResult | Promise<CorsAllowedHeadersResolverResult>
}

/**
 * Options for CORS middleware.
 */
export interface CorsOptions {
  /**
   * Allowed origins. Defaults to '*'.
   *
   * The implicit default is not reflected when credentials are enabled. Configure an explicit
   * origin policy for credentialed cross-origin requests.
   *
   * - `true` reflects the request Origin
   * - `false` disables CORS headers
   * - `'*'` allows all origins
   * - `string`/`RegExp`/array allow matching origins
   * - `function` allows dynamic origin checks
   */
  origin?: CorsOrigin

  /**
   * Allowed methods for preflight responses.
   *
   * @default ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE']
   */
  methods?: readonly string[]

  /**
   * Allowed request headers for preflight responses.
   *
   * Defaults to reflecting Access-Control-Request-Headers.
   */
  allowedHeaders?: readonly string[] | CorsAllowedHeadersResolver

  /**
   * Exposed response headers for non-preflight requests.
   */
  exposedHeaders?: readonly string[]

  /**
   * Include Access-Control-Allow-Credentials: true.
   *
   * @default false
   */
  credentials?: boolean

  /**
   * Access-Control-Max-Age value for preflight responses (seconds).
   */
  maxAge?: number

  /**
   * Continue to downstream handlers for preflight requests.
   *
   * @default false
   */
  preflightContinue?: boolean

  /**
   * Status code to use when short-circuiting preflight responses.
   *
   * @default 204
   */
  preflightStatusCode?: number

  /**
   * Include Access-Control-Allow-Private-Network: true when requested.
   *
   * @default false
   */
  allowPrivateNetwork?: boolean
}

type ResolvedAllowedHeaders = {
  headerValue: string | null
  varyOnRequestHeaders: boolean
}

/**
 * Middleware that adds CORS headers and handles CORS preflight requests.
 *
 * CORS is a browser enforcement mechanism: disallowed non-preflight requests still reach
 * downstream handlers unless you add separate authentication, authorization, or CSRF protection.
 *
 * @param options CORS options
 * @returns CORS middleware
 */
export function cors(options: CorsOptions = {}): Middleware {
  let methods = normalizeMethodList(options.methods ?? defaultCorsMethods)
  let exposedHeaders = options.exposedHeaders ? normalizeHeaderList(options.exposedHeaders) : ''
  let allowCredentials = options.credentials ?? false
  let preflightContinue = options.preflightContinue ?? false
  let preflightStatusCode = options.preflightStatusCode ?? 204

  let configuredOrigin = options.origin

  function handleAllowedOrigin(
    context: RequestContext,
    next: () => Promise<Response>,
    requestOrigin: string,
    preflightRequest: boolean,
    allowedOrigin: string | '*' | null,
  ): Response | Promise<Response> {
    if (allowedOrigin == null) {
      if (preflightRequest && !preflightContinue) {
        return new Response(null, { status: 403 })
      }

      return next()
    }

    let allowOriginHeader = allowedOrigin
    if (allowCredentials && allowedOrigin === '*' && configuredOrigin !== undefined) {
      allowOriginHeader = requestOrigin
    }

    if (!preflightRequest) {
      return next().then((response) =>
        applySimpleCorsHeaders(response, allowOriginHeader, allowCredentials, exposedHeaders),
      )
    }

    return handlePreflight(context, next, allowOriginHeader)
  }

  async function handlePreflight(
    context: RequestContext,
    next: () => Promise<Response>,
    allowOriginHeader: string,
  ): Promise<Response> {
    let corsHeaders = new Headers()
    let vary = new Vary()

    corsHeaders.set('Access-Control-Allow-Origin', allowOriginHeader)

    if (allowOriginHeader !== '*') {
      vary.add('Origin')
    }

    if (allowCredentials) {
      corsHeaders.set('Access-Control-Allow-Credentials', 'true')
    }

    corsHeaders.set('Access-Control-Allow-Methods', methods)
    vary.add('Access-Control-Request-Method')

    let allowedHeaders = await resolveAllowedHeaders(context, options.allowedHeaders)
    if (allowedHeaders.headerValue != null) {
      corsHeaders.set('Access-Control-Allow-Headers', allowedHeaders.headerValue)
    }

    if (allowedHeaders.varyOnRequestHeaders) {
      vary.add('Access-Control-Request-Headers')
    }

    if (options.maxAge != null) {
      let maxAge = Math.max(0, Math.floor(options.maxAge))
      corsHeaders.set('Access-Control-Max-Age', String(maxAge))
    }

    if (options.allowPrivateNetwork) {
      vary.add('Access-Control-Request-Private-Network')

      if (context.headers.get('Access-Control-Request-Private-Network')?.toLowerCase() === 'true') {
        corsHeaders.set('Access-Control-Allow-Private-Network', 'true')
      }
    }

    if (!preflightContinue) {
      if (vary.size > 0) {
        corsHeaders.set('Vary', vary.toString())
      }

      return new Response(null, {
        status: preflightStatusCode,
        headers: corsHeaders,
      })
    }

    let response = await next()

    return withCorsHeaders(response, corsHeaders, vary)
  }

  return (context, next) => {
    let requestOrigin = context.headers.get('Origin')
    let preflightRequest = isPreflightRequest(context)

    if (requestOrigin == null) {
      if (preflightRequest && !preflightContinue) {
        return new Response(null, { status: preflightStatusCode })
      }

      return next()
    }

    if (typeof configuredOrigin !== 'function') {
      let allowedOrigin = resolveStaticAllowedOrigin(requestOrigin, configuredOrigin)
      return handleAllowedOrigin(context, next, requestOrigin, preflightRequest, allowedOrigin)
    }

    return Promise.resolve()
      .then(() => configuredOrigin(requestOrigin, context))
      .then((result) =>
        handleAllowedOrigin(
          context,
          next,
          requestOrigin,
          preflightRequest,
          normalizeResolvedOrigin(result, requestOrigin),
        ),
      )
  }
}

function isPreflightRequest(context: RequestContext): boolean {
  return context.method === 'OPTIONS' && context.headers.has('Access-Control-Request-Method')
}

function normalizeMethodList(methods: readonly string[]): string {
  let normalized: string[] = []

  for (let method of methods) {
    let value = method.trim().toUpperCase()
    if (value === '') {
      continue
    }

    if (normalized.includes(value)) {
      continue
    }

    normalized.push(value)
  }

  return normalized.join(', ')
}

function normalizeHeaderList(headerNames: readonly string[]): string {
  let normalized: string[] = []

  for (let headerName of headerNames) {
    let value = headerName.trim()
    if (value === '') {
      continue
    }

    let duplicate = normalized.some((existing) => existing.toLowerCase() === value.toLowerCase())
    if (duplicate) {
      continue
    }

    normalized.push(value)
  }

  return normalized.join(', ')
}

function resolveStaticAllowedOrigin(
  requestOrigin: string,
  configuredOrigin: Exclude<CorsOrigin, CorsOriginResolver> | undefined,
): string | '*' | null {
  let origin = configuredOrigin ?? '*'

  if (origin === true) {
    return requestOrigin
  }

  if (origin === false) {
    return null
  }

  if (typeof origin === 'string') {
    if (origin === '*') {
      return '*'
    }

    return origin === requestOrigin ? requestOrigin : null
  }

  if (origin instanceof RegExp) {
    return matchesOriginPattern(origin, requestOrigin) ? requestOrigin : null
  }

  for (let allowed of origin) {
    if (allowed === '*') {
      return '*'
    }

    if (typeof allowed === 'string' && allowed === requestOrigin) {
      return requestOrigin
    }

    if (allowed instanceof RegExp && matchesOriginPattern(allowed, requestOrigin)) {
      return requestOrigin
    }
  }

  return null
}

function matchesOriginPattern(pattern: RegExp, requestOrigin: string): boolean {
  if (pattern.global || pattern.sticky) {
    let normalizedPattern = new RegExp(pattern.source, pattern.flags)
    return normalizedPattern.test(requestOrigin)
  }

  return pattern.test(requestOrigin)
}

function normalizeResolvedOrigin(
  resolved: CorsOriginResolverResult,
  requestOrigin: string,
): string | '*' | null {
  if (resolved == null || resolved === false) {
    return null
  }

  if (resolved === true) {
    return requestOrigin
  }

  if (resolved === '*') {
    return '*'
  }

  return resolved
}

async function resolveAllowedHeaders(
  context: RequestContext,
  configuredAllowedHeaders: readonly string[] | CorsAllowedHeadersResolver | undefined,
): Promise<ResolvedAllowedHeaders> {
  if (Array.isArray(configuredAllowedHeaders)) {
    let headerValue = normalizeHeaderList(configuredAllowedHeaders)

    return {
      headerValue: headerValue === '' ? null : headerValue,
      varyOnRequestHeaders: false,
    }
  }

  if (typeof configuredAllowedHeaders === 'function') {
    let resolved = await configuredAllowedHeaders(context.request, context)
    if (resolved != null) {
      let headerValue = normalizeHeaderList(resolved)

      return {
        headerValue: headerValue === '' ? null : headerValue,
        varyOnRequestHeaders: true,
      }
    }

    let requestedHeaders = context.headers.get('Access-Control-Request-Headers')
    if (requestedHeaders == null || requestedHeaders.trim() === '') {
      return {
        headerValue: null,
        varyOnRequestHeaders: true,
      }
    }

    return {
      headerValue: requestedHeaders,
      varyOnRequestHeaders: true,
    }
  }

  let requestedHeaders = context.headers.get('Access-Control-Request-Headers')
  if (requestedHeaders == null || requestedHeaders.trim() === '') {
    return {
      headerValue: null,
      varyOnRequestHeaders: false,
    }
  }

  return {
    headerValue: requestedHeaders,
    varyOnRequestHeaders: true,
  }
}

function applySimpleCorsHeaders(
  response: Response,
  allowOriginHeader: string,
  allowCredentials: boolean,
  exposedHeaders: string,
): Response {
  let responseHeaders = new Headers(response.headers)
  responseHeaders.set('Access-Control-Allow-Origin', allowOriginHeader)

  if (allowCredentials) {
    responseHeaders.set('Access-Control-Allow-Credentials', 'true')
  }

  if (exposedHeaders !== '') {
    responseHeaders.set('Access-Control-Expose-Headers', exposedHeaders)
  }

  if (allowOriginHeader !== '*') {
    let responseVary = Vary.from(responseHeaders.get('Vary'))
    responseVary.add('Origin')
    responseHeaders.set('Vary', responseVary.toString())
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  })
}

function withCorsHeaders(response: Response, corsHeaders: Headers, vary: Vary): Response {
  let responseHeaders = new Headers(response.headers)

  for (let [headerName, headerValue] of corsHeaders) {
    responseHeaders.set(headerName, headerValue)
  }

  if (vary.size > 0) {
    let responseVary = Vary.from(responseHeaders.get('Vary'))
    vary.forEach((headerName) => responseVary.add(headerName))
    responseHeaders.set('Vary', responseVary.toString())
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  })
}
