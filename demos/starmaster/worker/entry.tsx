import { createCookie } from 'remix/cookie'
import { asyncContext } from 'remix/middleware/async-context'
import { csp } from 'remix/middleware/csp'
import { formData } from 'remix/middleware/form-data'
import { methodOverride } from 'remix/middleware/method-override'
import { render } from 'remix/middleware/render'
import { session } from 'remix/middleware/session'
import { redirect } from 'remix/response/redirect'
import { createRouter, type Middleware } from 'remix/router'
import { Session } from 'remix/session'
import { createCookieSessionStorage } from 'remix/session-storage/cookie'

import { AnalyticsPage } from '../app/actions/analytics-page.tsx'
import { ArchitecturePage } from '../app/actions/architecture-page.tsx'
import { CollectionPage } from '../app/actions/collection-page.tsx'
import { HomePage } from '../app/actions/home.tsx'
import { OrderPage } from '../app/actions/order/order-page.tsx'
import { OrderHistoryPage } from '../app/actions/order-history/order-history-page.tsx'
import { CategoryPage } from '../app/actions/products/category-page.tsx'
import { ProductPage } from '../app/actions/products/product-page.tsx'
import { SubcategoryPage } from '../app/actions/products/subcategory-page.tsx'
import { WishlistPage } from '../app/actions/wishlist/wishlist-page.tsx'
import type { User } from '../app/data/schema.ts'
import { securityHeaders } from '../app/middleware/security.ts'
import { NotFoundPage } from '../app/ui/not-found-page.tsx'
import { scriptEntryKey, shellStateKey, type ShellState } from '../app/ui/shell-context.ts'
import { telemetry } from '../app/utils/telemetry.ts'
import {
  addToCartD1,
  countUsersD1,
  createUserD1,
  createWishlistColumnD1,
  deleteWishlistColumnD1,
  findUserByIdD1,
  findUserByUsernameD1,
  getCartD1,
  getCategoryTreeD1,
  getOrdersD1,
  getProductsBySubcategoryD1,
  getProductWithRelatedD1,
  getStatsFromTaxonomy,
  getSubcategoryD1,
  getTaxonomy,
  getWishlistBoardD1,
  isProductSavedD1,
  mergeGuestCartD1,
  moveWishlistItemD1,
  placeOrderD1,
  renameWishlistColumnD1,
  searchCatalogD1,
  toggleWishlistD1,
  updateCartQuantityD1,
  verifyPasswordWeb,
  type D1Database,
  type RequestTiming,
} from './d1-store.ts'

declare const __ENTRY_SCRIPT_HREF__: string
const ENTRY_SCRIPT_HREF =
  typeof __ENTRY_SCRIPT_HREF__ === 'string' ? __ENTRY_SCRIPT_HREF__ : '/assets/entry.js'

export interface Env {
  DB: D1Database
  ASSETS: { fetch(request: Request | string): Promise<Response> }
  SESSION_SECRET?: string
}

function wantsJson(request: Request): boolean {
  return (request.headers.get('Accept') ?? '').includes('application/json')
}

function normalizeUsername(value: string): string {
  return value.trim().toLowerCase()
}

function getSafeReturnTo(returnTo: string | null | undefined, fallback = '/'): string {
  if (!returnTo || !returnTo.startsWith('/') || returnTo.startsWith('//')) {
    return fallback
  }
  return returnTo
}

function readCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null
  for (let part of cookieHeader.split(';')) {
    let eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim()
  }
  return null
}

function createWorkerRouter(env: Env, timing: RequestTiming) {
  let cookie = createCookie('starmaster-session', {
    secrets: [env.SESSION_SECRET || 'starmaster-cf-worker-demo-secret'],
    httpOnly: true,
    sameSite: 'Lax',
    secure: true,
    maxAge: 2592000,
    path: '/',
  })
  let storage = createCookieSessionStorage()

  let loadWorkerShell: Middleware<{ key: typeof shellStateKey; value: ShellState }> = async (
    context,
    next,
  ) => {
    context.set(scriptEntryKey, {
      href: ENTRY_SCRIPT_HREF,
      importMap: {},
    })

    let pathname = context.url.pathname
    // Skip taxonomy + auth shell work on API / healthz / image endpoints unless needed
    let needsShell =
      !pathname.startsWith('/img/') &&
      !pathname.startsWith('/assets/') &&
      !pathname.startsWith('/api/') &&
      !pathname.startsWith('/healthz') &&
      pathname !== '/live' &&
      pathname !== '/analytics/stream'

    if (needsShell) {
      let snap = await getTaxonomy(env.DB, timing)
      let sess = context.get(Session) as Session | undefined
      let authData = sess?.get('auth') as { userId?: number } | undefined
      let user: User | null =
        authData?.userId && Number.isInteger(authData.userId)
          ? await findUserByIdD1(env.DB, timing, authData.userId)
          : null
      let rawToken = sess?.get('cartToken')
      let guestToken = typeof rawToken === 'string' ? rawToken : null
      let ownerKey = user ? `user:${user.id}` : guestToken ? `guest:${guestToken}` : null
      let cartCount = ownerKey ? (await getCartD1(env.DB, timing, ownerKey)).itemCount : 0
      let tabId = readCookieValue(context.request.headers.get('Cookie'), 'tab_id') ?? ''

      context.set(shellStateKey, {
        user,
        cartCount,
        ownerKey,
        pathname,
        tabId,
        collections: snap.collections,
        stats: getStatsFromTaxonomy(snap),
      })
    }

    return next()
  }

  let router = createRouter({
    middleware: [
      securityHeaders(),
      formData(),
      methodOverride(),
      session(cookie, storage),
      asyncContext(),
      csp({
        policy({ nonce }) {
          return {
            defaultSrc: ["'self'"],
            fontSrc: ["'self'"],
            scriptSrc: ["'self'", "'inline-speculation-rules'", `'nonce-${nonce}'`],
            styleSrc: ["'self'", `'nonce-${nonce}'`],
            styleSrcAttr: ["'unsafe-inline'"],
            imgSrc: ["'self'", 'data:'],
            connectSrc: ["'self'"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            frameAncestors: ["'self'"],
          }
        },
      }),
      loadWorkerShell,
      render(),
    ],
  })

  function readSession(raw: unknown): Session {
    if (!(raw instanceof Session)) {
      throw new Error('Expected session() middleware')
    }
    return raw
  }

  async function resolveUser(rawSess: unknown): Promise<User | null> {
    let sess = rawSess instanceof Session ? rawSess : undefined
    let authData = sess?.get('auth') as { userId?: number } | undefined
    if (!authData?.userId || !Number.isInteger(authData.userId)) return null
    return findUserByIdD1(env.DB, timing, authData.userId)
  }

  function resolveOwnerKey(
    user: User | null,
    rawSess: unknown,
    createIfMissing = false,
  ): string | null {
    if (user) return `user:${user.id}`
    let sess = rawSess instanceof Session ? rawSess : undefined
    let rawToken = sess?.get('cartToken')
    let token = typeof rawToken === 'string' ? rawToken : null
    if (!token && createIfMissing && sess) {
      token = crypto.randomUUID()
      sess.set('cartToken', token)
    }
    return token ? `guest:${token}` : null
  }

  // Health & Perf
  router.get(
    '/healthz',
    () =>
      new Response('ok', {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
      }),
  )

  router.get('/healthz/perf', () =>
    Response.json(
      { metrics: telemetry.getPercentiles() },
      { headers: { 'Cache-Control': 'no-store' } },
    ),
  )

  // Image size aliasing (/img/40/* -> /img/48/*, /img/96/* -> /img/256/*) via Workers Static Assets
  router.get('/img/:size/*key', async ({ params, url }) => {
    let mappedSize = params.size === '40' || params.size === '48' ? '48' : '256'
    let assetUrl = new URL(`/img/${mappedSize}/${params.key}`, url.origin)
    let assetRes = await env.ASSETS.fetch(new Request(assetUrl))
    if (assetRes.ok) {
      let headers = new Headers(assetRes.headers)
      headers.set('Content-Type', 'image/webp')
      headers.set('Cache-Control', 'public, max-age=31536000, immutable')
      return new Response(assetRes.body, { status: 200, headers })
    }
    return new Response('Image not found', { status: 404 })
  })

  // Catalog pages
  router.get('/', ({ render }) =>
    render(<HomePage />, { headers: { 'Cache-Control': 'private, no-cache' } }),
  )

  router.get('/architecture', ({ render }) =>
    render(<ArchitecturePage />, { headers: { 'Cache-Control': 'private, no-cache' } }),
  )

  router.get('/analytics', async ({ render }) => {
    let registeredUsers = await countUsersD1(env.DB, timing)
    let snap = telemetry.snapshot(registeredUsers, { recordSample: false })
    return render(<AnalyticsPage snapshot={snap} />, {
      headers: { 'Cache-Control': 'private, no-cache' },
    })
  })

  router.get('/analytics/stream', async ({ request }) => {
    let encoder = new TextEncoder()
    let registeredUsers = await countUsersD1(env.DB, timing)
    telemetry.incrementSse()

    let stream = new ReadableStream({
      start(controller) {
        let closed = false
        let push = () => {
          if (closed) return
          try {
            let snap = telemetry.snapshot(registeredUsers, { recordSample: true })
            controller.enqueue(encoder.encode(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`))
          } catch {
            // Closed
          }
        }
        push()
        let timer = setInterval(push, 2000)
        request.signal.addEventListener('abort', () => {
          closed = true
          clearInterval(timer)
          telemetry.decrementSse()
          try {
            controller.close()
          } catch {}
        })
      },
    })

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
      },
    })
  })

  router.get('/live', async ({ request, url, get }) => {
    if (!url.searchParams.get('topics')) {
      return new Response('Missing topics parameter', { status: 400 })
    }
    let sess = get(Session)
    let user = await resolveUser(sess)
    let ownerKey = resolveOwnerKey(user, sess, false)
    let summary = await getCartD1(env.DB, timing, ownerKey)
    let encoder = new TextEncoder()
    telemetry.incrementSse()

    let stream = new ReadableStream({
      start(controller) {
        let closed = false
        controller.enqueue(
          encoder.encode(
            `event: cart\ndata: ${JSON.stringify({
              itemCount: summary.itemCount,
              subtotalCents: summary.subtotalCents,
            })}\n\n`,
          ),
        )
        let ping = setInterval(() => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(': ping\n\n'))
          } catch {}
        }, 25_000)
        request.signal.addEventListener('abort', () => {
          closed = true
          clearInterval(ping)
          telemetry.decrementSse()
          try {
            controller.close()
          } catch {}
        })
      },
    })

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
      },
    })
  })

  // Product routes
  router.get('/products/:category', async ({ params, render }) => {
    let snap = await getTaxonomy(env.DB, timing)
    let category = snap.categoryBySlug.get(decodeURIComponent(params.category))
    if (!category) {
      return render(
        <NotFoundPage
          message="Category not found"
          description="The category you requested could not be found on StarMaster."
        />,
        { status: 404, headers: { 'Cache-Control': 'private, no-cache' } },
      )
    }
    let sections = await getCategoryTreeD1(env.DB, timing, category)
    return render(<CategoryPage category={category} sections={sections} />, {
      headers: { 'Cache-Control': 'private, no-cache' },
    })
  })

  router.get('/products/:category/:subcategory', async ({ params, render }) => {
    let snap = await getTaxonomy(env.DB, timing)
    let sub = await getSubcategoryD1(env.DB, timing, snap, params.category, params.subcategory)
    if (!sub) {
      return render(
        <NotFoundPage
          message="Subcategory not found"
          description="The subcategory you requested could not be found on StarMaster."
        />,
        { status: 404, headers: { 'Cache-Control': 'private, no-cache' } },
      )
    }
    let products = await getProductsBySubcategoryD1(env.DB, timing, sub)
    return render(<SubcategoryPage subcategory={sub} products={products} />, {
      headers: { 'Cache-Control': 'private, no-cache' },
    })
  })

  router.get('/products/:category/:subcategory/:product', async ({ params, render, get }) => {
    let snap = await getTaxonomy(env.DB, timing)
    let found = await getProductWithRelatedD1(
      env.DB,
      timing,
      snap,
      params.category,
      params.subcategory,
      params.product,
    )
    if (!found) {
      return render(
        <NotFoundPage
          message="Product not found"
          description="The product you requested could not be found on StarMaster."
        />,
        { status: 404, headers: { 'Cache-Control': 'private, no-cache' } },
      )
    }
    let user = get(shellStateKey)?.user ?? null
    let isSaved = user ? await isProductSavedD1(env.DB, timing, user.id, found.product.slug) : false
    return render(
      <ProductPage
        product={found.product}
        related={found.related}
        isLoggedIn={user !== null}
        isSaved={isSaved}
      />,
      { headers: { 'Cache-Control': 'private, no-cache' } },
    )
  })

  // Cart & Order
  router.get('/order', async ({ render, get }) => {
    let shell = get(shellStateKey)
    let summary = await getCartD1(env.DB, timing, shell.ownerKey)
    return render(<OrderPage items={summary.items} user={shell.user} />, {
      headers: { 'Cache-Control': 'private, no-cache' },
    })
  })

  router.post('/order', async ({ request, get }) => {
    let sess = get(Session)
    let user = await resolveUser(sess)
    if (!user) {
      return wantsJson(request)
        ? Response.json({ ok: false, error: 'Sign in required' }, { status: 401 })
        : redirect('/order')
    }
    let order = await placeOrderD1(env.DB, timing, user.id)
    if (!order) {
      return wantsJson(request)
        ? Response.json({ ok: false, error: 'Cart is empty' }, { status: 400 })
        : redirect('/order')
    }
    return wantsJson(request)
      ? Response.json({ ok: true, orderId: order.id, poNumber: order.poNumber })
      : redirect('/order-history')
  })

  // Order History
  router.get('/order-history', async ({ url, request, render, get }) => {
    let sess = get(Session)
    let user = wantsJson(request) ? await resolveUser(sess) : (get(shellStateKey)?.user ?? null)
    let rawPage = Number.parseInt(url.searchParams.get('page') ?? '1', 10)
    let page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1
    let data = user
      ? await getOrdersD1(env.DB, timing, user.id, page, 5)
      : { orders: [], totalCount: 0, page: 1, totalPages: 1 }

    if (wantsJson(request)) {
      return Response.json(data, { headers: { 'Cache-Control': 'no-store' } })
    }
    return render(
      <OrderHistoryPage
        user={user}
        orders={data.orders}
        totalCount={data.totalCount}
        page={data.page}
        totalPages={data.totalPages}
      />,
      { headers: { 'Cache-Control': 'private, no-cache' } },
    )
  })

  // Wishlist
  router.get('/wishlist', async ({ request, render, get }) => {
    let sess = get(Session)
    let user = wantsJson(request) ? await resolveUser(sess) : (get(shellStateKey)?.user ?? null)
    let columns = user ? await getWishlistBoardD1(env.DB, timing, user.id) : []
    if (wantsJson(request)) {
      return Response.json({ columns }, { headers: { 'Cache-Control': 'no-store' } })
    }
    return render(<WishlistPage user={user} columns={columns} />, {
      headers: { 'Cache-Control': 'private, no-cache' },
    })
  })

  router.post('/wishlist/toggle', async ({ request, get }) => {
    let user = await resolveUser(get(Session))
    if (!user) {
      return wantsJson(request)
        ? Response.json({ ok: false, error: 'Sign in required' }, { status: 401 })
        : redirect('/wishlist')
    }
    let slug = get(FormData)?.get('productSlug')?.toString() ?? ''
    let snap = await getTaxonomy(env.DB, timing)
    let res = await toggleWishlistD1(env.DB, timing, snap, user.id, slug)
    if (!res) return Response.json({ ok: false, error: 'Product not found' }, { status: 404 })
    return wantsJson(request)
      ? Response.json({ ok: true, saved: res.saved })
      : redirect(request.headers.get('Referer') || '/wishlist')
  })

  router.post('/wishlist/move', async ({ request, get }) => {
    let user = await resolveUser(get(Session))
    if (!user) return Response.json({ ok: false, error: 'Sign in required' }, { status: 401 })
    let fd = get(FormData)
    let itemId = Number(fd?.get('itemId'))
    let targetListId = Number(fd?.get('targetListId'))
    let rawPos = fd?.get('position')?.toString()
    let pos = rawPos !== undefined && rawPos !== '' ? Number(rawPos) : undefined
    let ok =
      Number.isInteger(itemId) && Number.isInteger(targetListId)
        ? await moveWishlistItemD1(env.DB, timing, user.id, itemId, targetListId, pos)
        : false
    return wantsJson(request) ? Response.json({ ok }) : redirect('/wishlist')
  })

  router.post('/wishlist/lists', async ({ request, get }) => {
    let user = await resolveUser(get(Session))
    if (!user) return Response.json({ ok: false, error: 'Sign in required' }, { status: 401 })
    let name = get(FormData)?.get('name')?.toString() ?? ''
    let list = await createWishlistColumnD1(env.DB, timing, user.id, name)
    if (!list) return Response.json({ ok: false, error: 'List name required' }, { status: 400 })
    return wantsJson(request) ? Response.json({ ok: true, list }) : redirect('/wishlist')
  })

  router.post('/wishlist/lists/rename', async ({ request, get }) => {
    let user = await resolveUser(get(Session))
    if (!user) return Response.json({ ok: false, error: 'Sign in required' }, { status: 401 })
    let fd = get(FormData)
    let listId = Number(fd?.get('listId'))
    let name = fd?.get('name')?.toString() ?? ''
    let ok = Number.isInteger(listId)
      ? await renameWishlistColumnD1(env.DB, timing, user.id, listId, name)
      : false
    return wantsJson(request) ? Response.json({ ok }) : redirect('/wishlist')
  })

  router.delete('/wishlist/lists/:listId', async ({ params, request, get }) => {
    let user = await resolveUser(get(Session))
    if (!user) return Response.json({ ok: false, error: 'Sign in required' }, { status: 401 })
    let listId = Number(params.listId)
    let ok = Number.isInteger(listId)
      ? await deleteWishlistColumnD1(env.DB, timing, user.id, listId)
      : false
    return wantsJson(request) ? Response.json({ ok }) : redirect('/wishlist')
  })

  // Auth
  router.post('/auth/login', async ({ request, get }) => {
    let fd = get(FormData)
    let returnTo = getSafeReturnTo(fd?.get('returnTo')?.toString())
    let username = normalizeUsername(fd?.get('username')?.toString() ?? '')
    let password = fd?.get('password')?.toString() ?? ''
    let user = username ? await findUserByUsernameD1(env.DB, timing, username) : null
    if (!user || !(await verifyPasswordWeb(password, user.password_hash))) {
      return wantsJson(request)
        ? Response.json({ ok: false, error: 'Invalid username or password.' }, { status: 400 })
        : redirect(returnTo)
    }
    let sess = readSession(get(Session))
    let rawToken = sess.get('cartToken')
    let guestToken = typeof rawToken === 'string' ? rawToken : null
    await mergeGuestCartD1(env.DB, timing, guestToken, user.id)
    sess.unset('cartToken')
    sess.set('auth', { userId: user.id })
    return wantsJson(request)
      ? Response.json({ ok: true, username: user.username, redirectTo: returnTo })
      : redirect(returnTo)
  })

  router.post('/auth/signup', async ({ request, get }) => {
    let fd = get(FormData)
    let returnTo = getSafeReturnTo(fd?.get('returnTo')?.toString())
    let username = normalizeUsername(fd?.get('username')?.toString() ?? '')
    let password = fd?.get('password')?.toString() ?? ''

    if (username.length < 2 || username.length > 50 || !/^[a-z0-9._-]+$/.test(username)) {
      let error = 'Username must be 2–50 characters (letters, numbers, ., _, -).'
      return wantsJson(request)
        ? Response.json({ ok: false, error }, { status: 400 })
        : redirect(returnTo)
    }
    if (password.length < 8 || password.length > 100) {
      let error = 'Password must be 8–100 characters.'
      return wantsJson(request)
        ? Response.json({ ok: false, error }, { status: 400 })
        : redirect(returnTo)
    }

    let existing = await findUserByUsernameD1(env.DB, timing, username)
    if (existing) {
      let error = 'That username is already taken.'
      return wantsJson(request)
        ? Response.json({ ok: false, error }, { status: 409 })
        : redirect(returnTo)
    }

    let user = await createUserD1(env.DB, timing, username, password)
    let sess = readSession(get(Session))
    let rawToken = sess.get('cartToken')
    let guestToken = typeof rawToken === 'string' ? rawToken : null
    await mergeGuestCartD1(env.DB, timing, guestToken, user.id)
    sess.unset('cartToken')
    sess.set('auth', { userId: user.id })
    return wantsJson(request)
      ? Response.json({ ok: true, username: user.username, redirectTo: returnTo })
      : redirect(returnTo)
  })

  router.post('/auth/logout', ({ get }) => {
    let sess = readSession(get(Session))
    sess.unset('auth')
    return redirect('/')
  })

  // API
  router.get('/api/search', async ({ url }) => {
    let q = url.searchParams.get('q') ?? ''
    let snap = await getTaxonomy(env.DB, timing)
    let results = await searchCatalogD1(env.DB, timing, snap, q, 10)
    return Response.json(
      { query: q, results },
      { headers: { 'Cache-Control': 'private, max-age=15' } },
    )
  })

  router.get('/api/cart', async ({ get }) => {
    let sess = get(Session)
    let user = await resolveUser(sess)
    let ownerKey = resolveOwnerKey(user, sess, false)
    let summary = await getCartD1(env.DB, timing, ownerKey)
    return Response.json(summary, { headers: { 'Cache-Control': 'no-store' } })
  })

  router.post('/api/cart/add', async ({ url, request, get }) => {
    let sess = get(Session)
    let user = await resolveUser(sess)
    let slug =
      url.searchParams.get('productSlug') ?? get(FormData)?.get('productSlug')?.toString() ?? ''
    if (!slug) return Response.json({ ok: false, error: 'Missing productSlug' }, { status: 400 })
    let ownerKey = resolveOwnerKey(user, sess, true)!
    let snap = await getTaxonomy(env.DB, timing)
    let res = await addToCartD1(env.DB, timing, snap, ownerKey, slug)
    if (!res) return Response.json({ ok: false, error: 'Product not found' }, { status: 404 })
    return wantsJson(request) ? Response.json({ ok: true, ...res }) : redirect('/order')
  })

  router.post('/api/cart/update', async ({ request, get }) => {
    let sess = get(Session)
    let user = await resolveUser(sess)
    let ownerKey = resolveOwnerKey(user, sess, false)
    if (!ownerKey) return Response.json({ ok: true, itemCount: 0, subtotalCents: 0 })
    let fd = get(FormData)
    let slug = fd?.get('productSlug')?.toString() ?? ''
    let qty = Number.parseInt(fd?.get('quantity')?.toString() ?? '0', 10)
    let summary = await updateCartQuantityD1(
      env.DB,
      timing,
      ownerKey,
      slug,
      Number.isFinite(qty) ? qty : 0,
    )
    return wantsJson(request) ? Response.json({ ok: true, ...summary }) : redirect('/order')
  })

  router.post('/api/cart/remove', async ({ request, get }) => {
    let sess = get(Session)
    let user = await resolveUser(sess)
    let ownerKey = resolveOwnerKey(user, sess, false)
    if (!ownerKey) return Response.json({ ok: true, itemCount: 0, subtotalCents: 0 })
    let slug = get(FormData)?.get('productSlug')?.toString() ?? ''
    let summary = await updateCartQuantityD1(env.DB, timing, ownerKey, slug, 0)
    return wantsJson(request) ? Response.json({ ok: true, ...summary }) : redirect('/order')
  })

  // Collection catch-all & styled 404
  router.get('/:collection', async ({ params, render }) => {
    let snap = await getTaxonomy(env.DB, timing)
    let collection = snap.collectionBySlug.get(decodeURIComponent(params.collection))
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
  })

  router.get('/*rest', ({ url, render }) => {
    if (url.pathname.startsWith('/api/')) return new Response('Not Found', { status: 404 })
    return render(<NotFoundPage />, {
      status: 404,
      headers: { 'Cache-Control': 'private, no-cache' },
    })
  })

  return router
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let start = performance.now()
    let timing: RequestTiming = { queries: 0, dbMs: 0 }
    let router = createWorkerRouter(env, timing)
    let response = await router.fetch(request)
    let totalMs = performance.now() - start

    let url = new URL(request.url)
    let ct = response.headers.get('Content-Type') ?? ''
    let existingTabId = readCookieValue(request.headers.get('Cookie'), 'tab_id')
    let newTabId: string | null = null

    if (ct.includes('text/html') && response.status >= 200 && response.status < 300) {
      telemetry.recordLatency('page', totalMs)
      let tabId = existingTabId ?? crypto.randomUUID().replace(/-/g, '')
      if (!existingTabId) newTabId = tabId
      telemetry.recordPageView(tabId, url.pathname)
    } else if (url.pathname.startsWith('/api/')) {
      telemetry.recordLatency('api', totalMs)
    }

    let headers = new Headers(response.headers)
    headers.set(
      'Server-Timing',
      `total;dur=${totalMs.toFixed(2)}, db;dur=${timing.dbMs.toFixed(2)}, queries;desc="${timing.queries}"`,
    )
    if (newTabId) {
      headers.append(
        'Set-Cookie',
        `tab_id=${newTabId}; Max-Age=604800; Path=/; Secure; SameSite=Lax`,
      )
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  },
}
