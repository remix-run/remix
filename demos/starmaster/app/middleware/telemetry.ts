import { Auth } from 'remix/middleware/auth'
import { Session } from 'remix/session'
import type { Middleware } from 'remix/router'

import { getCatalogStats, getCollections } from '../data/catalog.ts'
import type { User } from '../data/schema.ts'
import { runWithDbTiming } from '../db.ts'
import { shellStateKey, type ShellState } from '../ui/shell-context.ts'
import { getCartOwnerKey, getCartSummary } from '../utils/cart.ts'
import { telemetry } from '../utils/telemetry.ts'
import { databaseContext } from './database.ts'

export type { ShellState }

function readCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null
  let parts = cookieHeader.split(';')
  for (let part of parts) {
    let eq = part.indexOf('=')
    if (eq === -1) continue
    let k = part.slice(0, eq).trim()
    if (k === name) return part.slice(eq + 1).trim()
  }
  return null
}

export function loadShellState(): Middleware<{ key: typeof shellStateKey; value: ShellState }> {
  return async (context, next) => {
    let authState = context.get(Auth)
    let user = authState?.ok ? (authState.identity as User) : null
    let session = context.get(Session)
    let guestToken =
      typeof session?.get('cartToken') === 'string' ? (session.get('cartToken') as string) : null
    let ownerKey = getCartOwnerKey(user, guestToken)

    let cartCount = 0
    if (ownerKey) {
      let db = context.get(databaseContext)
      if (db) {
        let summary = await getCartSummary(db, ownerKey)
        cartCount = summary.itemCount
      }
    }

    let tabId = readCookieValue(context.request.headers.get('Cookie'), 'tab_id') ?? ''

    context.set(shellStateKey, {
      user,
      cartCount,
      ownerKey,
      pathname: context.url.pathname,
      tabId,
      collections: getCollections(),
      stats: getCatalogStats(),
    })

    return next()
  }
}

export function recordTelemetry(): Middleware {
  return async (context, next) => {
    let start = performance.now()
    let pathname = context.url.pathname
    let { result: response, timing } = await runWithDbTiming(() => next())
    let duration = performance.now() - start

    let contentType = response.headers.get('Content-Type') ?? ''
    let existingTabId = readCookieValue(context.request.headers.get('Cookie'), 'tab_id')
    let newTabId: string | null = null

    if (pathname.startsWith('/img/')) {
      telemetry.recordLatency('image', duration)
    } else if (
      pathname.startsWith('/assets/') ||
      pathname === '/favicon.svg' ||
      pathname === '/favicon.ico' ||
      pathname.startsWith('/styles.css')
    ) {
      telemetry.recordLatency('static', duration)
    } else if (pathname.startsWith('/api/')) {
      telemetry.recordLatency('api', duration)
    } else if (pathname === '/live' || pathname === '/analytics/stream') {
      telemetry.recordLatency('sse', duration)
    } else if (
      contentType.includes('text/html') &&
      response.status >= 200 &&
      response.status < 300
    ) {
      telemetry.recordLatency('page', duration)
      let tabId = existingTabId
      if (!tabId) {
        tabId = crypto.randomUUID().replace(/-/g, '')
        newTabId = tabId
      }
      telemetry.recordPageView(tabId, pathname)
    }

    let serverTiming = `total;dur=${duration.toFixed(2)}, db;dur=${timing.dbMs.toFixed(2)}, queries;desc="${timing.queries}"`

    if (response.status < 500) {
      try {
        if (!response.headers.has('Server-Timing')) {
          response.headers.set('Server-Timing', serverTiming)
        }
        if (newTabId) {
          response.headers.append(
            'Set-Cookie',
            `tab_id=${newTabId}; Max-Age=604800; Path=/; SameSite=Lax`,
          )
        }
      } catch {
        let headers = new Headers(response.headers)
        if (!headers.has('Server-Timing')) headers.set('Server-Timing', serverTiming)
        if (newTabId) {
          headers.append('Set-Cookie', `tab_id=${newTabId}; Max-Age=604800; Path=/; SameSite=Lax`)
        }
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        })
      }
    }

    return response
  }
}
