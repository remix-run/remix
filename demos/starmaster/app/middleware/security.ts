import type { Middleware } from 'remix/router'

const MAX_BODY_BYTES = 64 * 1024
const AUTH_WINDOW_MS = 60_000
const AUTH_MAX_ATTEMPTS = 25

const authRateBuckets = new Map<string, { count: number; resetAt: number }>()

export function securityHeaders(): Middleware {
  return async (context, next) => {
    let pathname = context.url.pathname

    // Enforce 64 KB body limit on mutating requests (matching live StarMaster)
    if (context.request.method !== 'GET' && context.request.method !== 'HEAD') {
      let contentLength = Number(context.request.headers.get('Content-Length') ?? '0')
      if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
        return new Response('Payload Too Large', { status: 413 })
      }
    }

    // In-memory IP rate limit on auth endpoints (disabled in test env)
    if (
      process.env.NODE_ENV !== 'test' &&
      context.request.method === 'POST' &&
      (pathname === '/auth/login' || pathname === '/auth/signup')
    ) {
      let ip = context.request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() || 'local'
      let now = Date.now()
      let bucket = authRateBuckets.get(ip)
      if (!bucket || now > bucket.resetAt) {
        bucket = { count: 1, resetAt: now + AUTH_WINDOW_MS }
        authRateBuckets.set(ip, bucket)
      } else {
        bucket.count++
        if (bucket.count > AUTH_MAX_ATTEMPTS) {
          let retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))
          return Response.json(
            { ok: false, error: 'Too many login attempts. Please try again later.' },
            {
              status: 429,
              headers: { 'Retry-After': String(retryAfter) },
            },
          )
        }
      }
    }

    let response = await next()
    let isStatic =
      pathname.startsWith('/img/') ||
      pathname.startsWith('/assets/') ||
      pathname === '/favicon.svg' ||
      pathname === '/favicon.ico' ||
      pathname.startsWith('/styles.css')

    if (isStatic) return response

    let applyHeaders = (headers: Headers) => {
      headers.set('Cross-Origin-Opener-Policy', 'same-origin')
      headers.set('Cross-Origin-Resource-Policy', 'same-origin')
      headers.set('Origin-Agent-Cluster', '?1')
      headers.set('Referrer-Policy', 'no-referrer')
      headers.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains')
      headers.set('X-Content-Type-Options', 'nosniff')
      headers.set('X-Dns-Prefetch-Control', 'off')
      headers.set('X-Download-Options', 'noopen')
      headers.set('X-Frame-Options', 'SAMEORIGIN')
      headers.set('X-Permitted-Cross-Domain-Policies', 'none')
      headers.set('X-XSS-Protection', '0')
    }

    try {
      applyHeaders(response.headers)
      return response
    } catch {
      let headers = new Headers(response.headers)
      applyHeaders(headers)
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }
  }
}
