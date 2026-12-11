import * as assert from 'remix/assert'
import { createCookie } from 'remix/cookie'
import { createMemorySessionStorage } from 'remix/session-storage/memory'
import { beforeEach, describe, it } from 'remix/test'

import { resetDatabaseForTest } from './data/setup.ts'
import { createStarMasterRouter } from './router.ts'

function extractCookieHeader(response: Response): string {
  let setCookies = response.headers.getSetCookie?.() ?? []
  let sessionLine = setCookies.find((c) => c.startsWith('starmaster-test-session='))
  if (sessionLine) return sessionLine.split(';')[0]
  let single = response.headers.get('Set-Cookie')
  if (!single) return ''
  return single.split(';')[0]
}

function createTestRouter() {
  return createStarMasterRouter({
    sessionCookie: createCookie('starmaster-test-session', {
      secrets: ['test-secret'],
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
    }),
    sessionStorage: createMemorySessionStorage(),
  })
}

describe('StarMaster router', () => {
  beforeEach(async () => {
    await resetDatabaseForTest()
  })

  it('renders homepage with inline critical CSS, security headers, CSP nonce, and Server-Timing', async () => {
    let router = createTestRouter()
    let response = await router.fetch(new Request('http://localhost/'))

    assert.equal(response.status, 200)
    assert.ok(response.headers.get('Content-Type')?.includes('text/html'))
    assert.ok(response.headers.get('Content-Security-Policy')?.includes('nonce-'))
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.equal(response.headers.get('X-Frame-Options'), 'SAMEORIGIN')
    assert.equal(response.headers.get('Cross-Origin-Opener-Policy'), 'same-origin')
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer')
    assert.ok(response.headers.get('Server-Timing')?.includes('total;dur='))
    assert.ok(response.headers.get('Server-Timing')?.includes('queries;desc='))

    let html = await response.text()
    assert.ok(html.includes('1,008,768'))
    assert.ok(html.includes('Art Books and Educational Materials'))
    assert.ok(html.includes('<style nonce='))
    assert.ok(!html.includes('<link rel="stylesheet"'))
  })

  it('serves healthz, healthz/perf, favicon.ico, styles.css, images, and styled HTML 404 pages', async () => {
    let router = createTestRouter()

    let health = await router.fetch(new Request('http://localhost/healthz'))
    assert.equal(health.status, 200)
    assert.equal(await health.text(), 'ok')

    let perf = await router.fetch(new Request('http://localhost/healthz/perf'))
    assert.equal(perf.status, 200)
    let perfJson = (await perf.json()) as { metrics: Array<{ key: string }> }
    assert.ok(perfJson.metrics.some((m) => m.key === 'static'))
    assert.ok(perfJson.metrics.some((m) => m.key === 'db'))

    let fav = await router.fetch(new Request('http://localhost/favicon.ico'))
    assert.equal(fav.status, 200)
    assert.equal(fav.headers.get('Content-Type'), 'image/svg+xml')
    assert.ok(fav.headers.get('Cache-Control')?.includes('immutable'))

    let cssRes = await router.fetch(new Request('http://localhost/styles.css?v=1'))
    assert.equal(cssRes.status, 200)
    assert.ok(cssRes.headers.get('Cache-Control')?.includes('immutable'))

    let imgRes = await router.fetch(
      new Request('http://localhost/img/96/1-acrylic-mini-canvas-set-1'),
    )
    assert.equal(imgRes.status, 200)
    assert.equal(imgRes.headers.get('Content-Type'), 'image/webp')
    assert.ok(imgRes.headers.get('Cache-Control')?.includes('immutable'))

    let missingCol = await router.fetch(new Request('http://localhost/nonexistent-collection'))
    assert.equal(missingCol.status, 404)
    assert.ok(missingCol.headers.get('Content-Type')?.includes('text/html'))
    assert.ok((await missingCol.text()).includes('Collection not found'))

    let missingProd = await router.fetch(
      new Request('http://localhost/products/anatomy-and-figure-drawing/3d-anatomy-models/nope'),
    )
    assert.equal(missingProd.status, 404)
    assert.ok((await missingProd.text()).includes('Product not found'))

    let missingLiveTopics = await router.fetch(new Request('http://localhost/live'))
    assert.equal(missingLiveTopics.status, 400)
  })

  it('enforces 8-char password signup, merges guest cart, preserves wishlist items on column delete', async () => {
    let router = createTestRouter()

    // Short password rejected
    let shortSignup = new FormData()
    shortSignup.set('username', 'shortpw')
    shortSignup.set('password', '1234')
    let shortRes = await router.fetch(
      new Request('http://localhost/auth/signup', {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: shortSignup,
      }),
    )
    assert.equal(shortRes.status, 400)
    let shortJson = (await shortRes.json()) as { error: string }
    assert.ok(shortJson.error.includes('8–100'))

    // Add item as guest
    let addRes = await router.fetch(
      new Request('http://localhost/api/cart/add?productSlug=acrylic-mini-canvas-set-1', {
        method: 'POST',
        headers: { Accept: 'application/json' },
      }),
    )
    assert.equal(addRes.status, 200)
    let cookie = extractCookieHeader(addRes)

    // Log in with demo user -> merges guest cart
    let loginForm = new FormData()
    loginForm.set('username', 'demo')
    loginForm.set('password', 'starmaster')
    let loginRes = await router.fetch(
      new Request('http://localhost/auth/login', {
        method: 'POST',
        headers: { Cookie: cookie, Accept: 'application/json' },
        body: loginForm,
      }),
    )
    assert.equal(loginRes.status, 200)
    let authCookie = extractCookieHeader(loginRes) || cookie

    // Instant JSON order placement returns generated PO-YYYYMMDD-XXXX
    let orderRes = await router.fetch(
      new Request('http://localhost/order', {
        method: 'POST',
        headers: { Cookie: authCookie, Accept: 'application/json' },
      }),
    )
    assert.equal(orderRes.status, 200)
    let orderJson = (await orderRes.json()) as { ok: boolean; poNumber: string }
    assert.equal(orderJson.ok, true)
    assert.ok(/^PO-\d{8}-[A-Z0-9]{4}$/.test(orderJson.poNumber))

    // Wishlist: save item, move to custom column, delete custom column -> item moves back to Wishlist!
    let saveForm = new FormData()
    saveForm.set('productSlug', 'acrylic-mini-canvas-set-1')
    await router.fetch(
      new Request('http://localhost/wishlist/toggle', {
        method: 'POST',
        headers: { Cookie: authCookie, Accept: 'application/json' },
        body: saveForm,
      }),
    )

    let colForm = new FormData()
    colForm.set('name', 'Temp Column')
    let colRes = await router.fetch(
      new Request('http://localhost/wishlist/lists', {
        method: 'POST',
        headers: { Cookie: authCookie, Accept: 'application/json' },
        body: colForm,
      }),
    )
    let colJson = (await colRes.json()) as { list: { id: number } }

    let boardRes1 = await router.fetch(
      new Request('http://localhost/wishlist', {
        headers: { Cookie: authCookie, Accept: 'application/json' },
      }),
    )
    let board1 = (await boardRes1.json()) as {
      columns: Array<{
        id: number
        name: string
        items: Array<{ id: number; productSlug: string }>
      }>
    }
    let savedItem = board1.columns[0].items[0]
    assert.ok(savedItem)

    let moveForm = new FormData()
    moveForm.set('itemId', String(savedItem.id))
    moveForm.set('targetListId', String(colJson.list.id))
    await router.fetch(
      new Request('http://localhost/wishlist/move', {
        method: 'POST',
        headers: { Cookie: authCookie, Accept: 'application/json' },
        body: moveForm,
      }),
    )

    // Delete Temp Column -> item MUST survive back in Wishlist!
    let delRes = await router.fetch(
      new Request(`http://localhost/wishlist/lists/${colJson.list.id}`, {
        method: 'DELETE',
        headers: { Cookie: authCookie, Accept: 'application/json' },
      }),
    )
    assert.equal(delRes.status, 200)

    let boardRes2 = await router.fetch(
      new Request('http://localhost/wishlist', {
        headers: { Cookie: authCookie, Accept: 'application/json' },
      }),
    )
    let board2 = (await boardRes2.json()) as {
      columns: Array<{ name: string; items: Array<{ productSlug: string }> }>
    }
    let defaultCol = board2.columns.find((c) => c.name === 'Wishlist')
    assert.ok(defaultCol)
    assert.ok(defaultCol.items.some((i) => i.productSlug === 'acrylic-mini-canvas-set-1'))
  })
})
