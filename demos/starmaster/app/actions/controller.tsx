import * as fs from 'node:fs'
import * as path from 'node:path'
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib'
import { createController } from 'remix/router'
import { Auth } from 'remix/middleware/auth'
import { Session } from 'remix/session'

import { getCollection } from '../data/catalog.ts'
import { users } from '../data/schema.ts'
import type { User } from '../data/schema.ts'
import { routes } from '../routes.ts'
import { NotFoundPage } from '../ui/not-found-page.tsx'
import { DEFERRED_STYLES } from '../ui/styles.ts'
import { assets } from '../utils/assets.ts'
import { getCartOwnerKey, getCartSummary } from '../utils/cart.ts'
import { parseImageSize, renderCatalogImageWebp } from '../utils/images.ts'
import { subscribeLive } from '../utils/live-bus.ts'
import { analyticsHub, telemetry } from '../utils/telemetry.ts'
import { AnalyticsPage } from './analytics-page.tsx'
import { ArchitecturePage } from './architecture-page.tsx'
import { CollectionPage } from './collection-page.tsx'
import { HomePage } from './home.tsx'

const FAVICON_SVG = fs.readFileSync(
  path.join(import.meta.dirname, '../../public/favicon.svg'),
  'utf8',
)

const DEFERRED_CSS_RAW = Buffer.from(DEFERRED_STYLES, 'utf8')
const DEFERRED_CSS_BR = brotliCompressSync(DEFERRED_CSS_RAW, {
  params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
})
const DEFERRED_CSS_GZ = gzipSync(DEFERRED_CSS_RAW, { level: 9 })

// Pre-compressed immutable asset cache for fingerprinted /assets/* responses in production
const compressedAssetCache = new Map<
  string,
  { contentType: string; br: Uint8Array; gz: Uint8Array; raw: Uint8Array; cacheControl: string }
>()

export default createController(routes, {
  actions: {
    async assets({ request }) {
      let url = new URL(request.url)
      let acceptEncoding = request.headers.get('Accept-Encoding') ?? ''
      let isProd = process.env.NODE_ENV === 'production'

      if (isProd) {
        let cached = compressedAssetCache.get(url.pathname)
        if (cached) {
          let useBr = acceptEncoding.includes('br')
          let useGz = !useBr && acceptEncoding.includes('gzip')
          let body = useBr ? cached.br : useGz ? cached.gz : cached.raw
          let headers = new Headers({
            'Content-Type': cached.contentType,
            'Cache-Control': cached.cacheControl,
            Vary: 'Accept-Encoding',
          })
          if (useBr) headers.set('Content-Encoding', 'br')
          else if (useGz) headers.set('Content-Encoding', 'gzip')
          return new Response(new Uint8Array(body), { status: 200, headers })
        }
      }

      let assetResponse = await assets.fetch(request)
      if (!assetResponse) return new Response('Not found', { status: 404 })

      if (
        isProd &&
        assetResponse.status === 200 &&
        !assetResponse.headers.has('Content-Encoding') &&
        (assetResponse.headers.get('Cache-Control') ?? '').includes('immutable')
      ) {
        let raw = new Uint8Array(await assetResponse.arrayBuffer())
        let br = new Uint8Array(
          brotliCompressSync(raw, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
          }),
        )
        let gz = new Uint8Array(gzipSync(raw, { level: 9 }))
        let contentType = assetResponse.headers.get('Content-Type') ?? 'application/javascript'
        let cacheControl =
          assetResponse.headers.get('Cache-Control') ?? 'public, max-age=31536000, immutable'
        compressedAssetCache.set(url.pathname, { contentType, br, gz, raw, cacheControl })

        let useBr = acceptEncoding.includes('br')
        let useGz = !useBr && acceptEncoding.includes('gzip')
        let body = useBr ? br : useGz ? gz : raw
        let headers = new Headers({
          'Content-Type': contentType,
          'Cache-Control': cacheControl,
          Vary: 'Accept-Encoding',
        })
        if (useBr) headers.set('Content-Encoding', 'br')
        else if (useGz) headers.set('Content-Encoding', 'gzip')
        return new Response(new Uint8Array(body), { status: 200, headers })
      }

      return assetResponse
    },

    stylesCss({ request }) {
      let ae = request.headers.get('Accept-Encoding') ?? ''
      let useBr = ae.includes('br')
      let useGz = !useBr && ae.includes('gzip')
      let body = useBr ? DEFERRED_CSS_BR : useGz ? DEFERRED_CSS_GZ : DEFERRED_CSS_RAW
      let headers = new Headers({
        'Content-Type': 'text/css; charset=utf-8',
        'Cache-Control': 'public, max-age=31536000, immutable',
        Vary: 'Accept-Encoding',
      })
      if (useBr) headers.set('Content-Encoding', 'br')
      else if (useGz) headers.set('Content-Encoding', 'gzip')
      return new Response(new Uint8Array(body), { status: 200, headers })
    },

    faviconIco() {
      return new Response(FAVICON_SVG, {
        status: 200,
        headers: {
          'Content-Type': 'image/svg+xml',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      })
    },

    healthz() {
      return new Response('ok', {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      })
    },

    healthzPerf({ request, url }) {
      let requiredToken = process.env.PERF_TOKEN
      if (process.env.NODE_ENV === 'production' && requiredToken) {
        let authHeader = request.headers.get('Authorization')
        let bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
        let queryToken = url.searchParams.get('token')
        if (bearer !== requiredToken && queryToken !== requiredToken) {
          return new Response('Unauthorized', {
            status: 401,
            headers: { 'Cache-Control': 'no-store' },
          })
        }
      }
      return Response.json(
        { metrics: telemetry.getPercentiles() },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    },

    async img({ params }) {
      let size = parseImageSize(params.size)
      if (!size) return new Response('Invalid image size', { status: 400 })
      let bytes = await renderCatalogImageWebp(decodeURIComponent(params.key), size)
      return new Response(new Uint8Array(bytes), {
        headers: {
          'Content-Type': 'image/webp',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      })
    },

    home({ render }) {
      return render(<HomePage />, {
        headers: { 'Cache-Control': 'private, no-cache' },
      })
    },

    architecture({ render }) {
      return render(<ArchitecturePage />, {
        headers: { 'Cache-Control': 'private, no-cache' },
      })
    },

    async analytics({ db, render }) {
      let registeredUsers = await db.count(users)
      let snapshot = telemetry.snapshot(registeredUsers, { recordSample: false })
      return render(<AnalyticsPage snapshot={snapshot} />, {
        headers: { 'Cache-Control': 'private, no-cache' },
      })
    },

    async analyticsStream({ db, request }) {
      let encoder = new TextEncoder()
      let registeredUsers = await db.count(users)

      let stream = new ReadableStream({
        start(controller) {
          let closed = false
          let sendSnapshot = (snap: ReturnType<typeof telemetry.snapshot>) => {
            if (closed) return
            try {
              controller.enqueue(
                encoder.encode(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`),
              )
            } catch {
              // Stream closed
            }
          }

          let unsubscribe = analyticsHub.subscribe(() => db.count(users), sendSnapshot)
          sendSnapshot(telemetry.snapshot(registeredUsers, { recordSample: false }))

          request.signal.addEventListener('abort', () => {
            if (closed) return
            closed = true
            unsubscribe()
            try {
              controller.close()
            } catch {
              // Already closed
            }
          })
        },
      })

      return new Response(stream, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        },
      })
    },

    async live({ db, request, url, get }) {
      let topicsParam = url.searchParams.get('topics')
      if (!topicsParam) {
        return new Response('Missing topics parameter', { status: 400 })
      }
      let topics = new Set(topicsParam.split(',').map((t) => t.trim()))

      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      let session = get(Session)
      let guestToken =
        typeof session?.get('cartToken') === 'string' ? (session.get('cartToken') as string) : null
      let ownerKey = getCartOwnerKey(user, guestToken)
      let initial = await getCartSummary(db, ownerKey)
      let encoder = new TextEncoder()
      telemetry.incrementSse()

      let stream = new ReadableStream({
        start(controller) {
          let closed = false
          if (topics.has('cart.badge') || topics.has('cart.lines')) {
            controller.enqueue(
              encoder.encode(
                `event: cart\ndata: ${JSON.stringify({
                  itemCount: initial.itemCount,
                  subtotalCents: initial.subtotalCents,
                })}\n\n`,
              ),
            )
          }

          let unsubscribe = ownerKey
            ? subscribeLive(ownerKey, (event) => {
                if (closed) return
                try {
                  if (
                    event.type === 'cart' &&
                    (topics.has('cart.badge') || topics.has('cart.lines'))
                  ) {
                    controller.enqueue(
                      encoder.encode(
                        `event: cart\ndata: ${JSON.stringify({
                          itemCount: event.itemCount,
                          subtotalCents: event.subtotalCents,
                        })}\n\n`,
                      ),
                    )
                  } else if (event.type === 'orders' && topics.has('orders.history')) {
                    controller.enqueue(
                      encoder.encode(
                        `event: orders\ndata: ${JSON.stringify({
                          orderId: event.orderId,
                          poNumber: event.poNumber,
                        })}\n\n`,
                      ),
                    )
                  } else if (event.type === 'wishlist' && topics.has('wishlist.board')) {
                    controller.enqueue(encoder.encode(`event: wishlist\ndata: {}\n\n`))
                  }
                } catch {
                  // Stream closed
                }
              })
            : () => {}

          let keepAlive = setInterval(() => {
            if (closed) return
            try {
              controller.enqueue(encoder.encode(': ping\n\n'))
            } catch {
              // Stream closed
            }
          }, 25_000)

          request.signal.addEventListener('abort', () => {
            if (closed) return
            closed = true
            clearInterval(keepAlive)
            unsubscribe()
            telemetry.decrementSse()
            try {
              controller.close()
            } catch {
              // Already closed
            }
          })
        },
      })

      return new Response(stream, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        },
      })
    },

    collection({ params, render }) {
      let collection = getCollection(params.collection)
      if (!collection) {
        return render(
          <NotFoundPage
            message="Collection not found"
            description="The collection you requested could not be found on StarMaster."
          />,
          { status: 404, headers: { 'Cache-Control': 'private, no-cache' } },
        )
      }
      return render(<CollectionPage collection={collection} />, {
        headers: { 'Cache-Control': 'private, no-cache' },
      })
    },

    notFound({ url, render }) {
      if (url.pathname.startsWith('/api/')) {
        return new Response('Not Found', { status: 404 })
      }
      return render(<NotFoundPage />, {
        status: 404,
        headers: { 'Cache-Control': 'private, no-cache' },
      })
    },
  },
})
