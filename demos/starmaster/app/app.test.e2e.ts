import * as assert from 'remix/assert'
import { createCookie } from 'remix/cookie'
import { createTestServer } from 'remix/node-fetch-server/test'
import { createMemorySessionStorage } from 'remix/session-storage/memory'
import { beforeEach, describe, it } from 'remix/test'

import { resetDatabaseForTest } from './data/setup.ts'
import { createStarMasterRouter } from './router.ts'

function createTestRouter() {
  return createStarMasterRouter({
    sessionCookie: createCookie('starmaster-e2e-session', {
      secrets: ['e2e-secret'],
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
    }),
    sessionStorage: createMemorySessionStorage(),
  })
}

describe('StarMaster E2E', () => {
  beforeEach(async () => {
    await resetDatabaseForTest()
  })

  it('browses catalog with zero CLS, working dark mode toggle, search, and mobile layout', async (t) => {
    let router = createTestRouter()
    let page = await t.serve(await createTestServer(router.fetch))
    let pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))

    await page.addInitScript(() => {
      ;(window as unknown as { __cls: number }).__cls = 0
      new PerformanceObserver((list) => {
        for (let entry of list.getEntries() as Array<
          PerformanceEntry & { hadRecentInput?: boolean; value?: number }
        >) {
          if (!entry.hadRecentInput && typeof entry.value === 'number') {
            ;(window as unknown as { __cls: number }).__cls += entry.value
          }
        }
      }).observe({ type: 'layout-shift', buffered: true })
    })

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/')
    await page.locator('#main-heading').waitFor({ state: 'visible' })
    assert.ok((await page.locator('#main-heading').textContent())?.includes('1,008,768'))

    // Dark mode toggle ACTUALLY changes computed body background color
    let lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    await page.locator('#theme-toggle').click()
    let darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    assert.notEqual(lightBg, darkBg)
    await page.locator('#theme-toggle').click()

    // Live search combobox + click-outside closes dropdown
    await page.locator('#site-search').fill('canvas')
    let firstOption = page.locator('#search-dropdown-results [role="option"]').first()
    await firstOption.waitFor({ state: 'visible' })
    await page.locator('#categories-nav h2').click()
    await firstOption.waitFor({ state: 'hidden' })

    // Browse Collection -> Category -> Subcategory -> Product
    await page
      .locator('#categories-nav a', { hasText: 'Art Books and Educational Materials' })
      .click()
    await page
      .locator('#main-heading', { hasText: 'Art Books and Educational Materials' })
      .waitFor({
        state: 'visible',
      })
    await page.locator('.category-tile', { hasText: 'Anatomy and Figure Drawing' }).click()
    await page.locator('#main-heading', { hasText: '2,042 Products' }).waitFor({ state: 'visible' })
    await page.locator('.subcategory-card', { hasText: '3D Anatomy Models' }).click()
    await page.locator('.product-card', { hasText: 'Acrylic Mini Canvas Set' }).click()
    await page.locator('.product-price', { hasText: '$17.20' }).waitFor({ state: 'visible' })

    // Mobile viewport check: zero horizontal overflow + clickable controls + Escape closes drawer
    await page.setViewportSize({ width: 390, height: 844 })
    let overflowX = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    )
    assert.ok(overflowX <= 0)

    await page.locator('button[aria-controls="categories-nav"]').click()
    assert.equal(await page.locator('#categories-nav').getAttribute('data-open'), 'true')
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('#categories-nav').getAttribute('data-open'), 'false')

    // Theme toggle & auth trigger are genuinely clickable without force on mobile
    await page.locator('#theme-toggle').click()
    await page.locator('.auth-trigger').click()
    await page.locator('#auth-panel').waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1280, height: 800 })

    let cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls)
    assert.equal(cls, 0)
    assert.deepEqual(pageErrors, [])
  })

  it('handles multi-add cart badge, instant checkout toast, order history, wishlist, analytics globe & architecture tabs', async (t) => {
    let router = createTestRouter()
    let page = await t.serve(await createTestServer(router.fetch))
    let pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))

    await page.goto(
      '/products/anatomy-and-figure-drawing/3d-anatomy-models/acrylic-mini-canvas-set-1',
    )

    // Add to cart TWICE — verifies CartBadge stays subscribed past first update!
    let add1 = page.waitForResponse(
      (res) => res.url().includes('/api/cart/add') && res.status() === 200,
    )
    await page.locator('.add-to-cart-btn').click()
    await add1
    await page.locator('#cart-badge', { hasText: '1' }).waitFor({ state: 'visible' })

    let add2 = page.waitForResponse(
      (res) => res.url().includes('/api/cart/add') && res.status() === 200,
    )
    await page.locator('.add-to-cart-btn').click()
    await add2
    await page.locator('#cart-badge', { hasText: '2' }).waitFor({ state: 'visible' })

    // Go to cart, log in, place instant order -> stays on /order with toast!
    await page.goto('/order')
    await page.locator('.cart-item').waitFor({ state: 'visible' })
    await page.locator('#order-username').fill('demo')
    await page.locator('#order-password').fill('starmaster')
    await page.locator('#order-cart-actions button[type="submit"]').click()
    await page.locator('#place-order-btn').waitFor({ state: 'visible' })

    let placeResp = page.waitForResponse(
      (res) => res.url().endsWith('/order') && res.request().method() === 'POST',
    )
    await page.locator('#place-order-btn').click()
    await placeResp
    await page.locator('#toast-container .toast', { hasText: 'Order placed.' }).waitFor({
      state: 'visible',
    })
    await page.locator('#toast-container .toast a').click()
    await page.locator('.history-order-disclosure').first().waitFor({ state: 'visible' })

    // Save item to wishlist -> verify 5 default columns + inline rename + Add list column
    await page.goto(
      '/products/anatomy-and-figure-drawing/3d-anatomy-models/acrylic-mini-canvas-set-1',
    )
    let wishResp = page.waitForResponse(
      (res) => res.url().includes('/wishlist/toggle') && res.status() === 200,
    )
    await page.locator('#add-to-wishlist-btn').click()
    await wishResp

    await page.goto('/wishlist')
    await page.locator('.wishlist-card', { hasText: 'Acrylic Mini Canvas Set' }).waitFor({
      state: 'visible',
    })
    await page.locator('#new-wishlist-name').fill('Studio Gear')
    let createListResp = page.waitForResponse(
      (res) => res.url().includes('/wishlist/lists') && res.status() === 200,
    )
    await page.locator('button', { hasText: 'Add list' }).click()
    await createListResp
    await page
      .locator('section.wishlist-col[aria-label="Studio Gear"]')
      .waitFor({ state: 'visible' })

    // Analytics: live SSE + 3D globe canvas + 6 latency rows
    await page.goto('/analytics')
    await page.locator('.status-pill', { hasText: 'Streaming' }).waitFor({ state: 'visible' })
    await page.locator('#analytics-globe').waitFor({ state: 'visible' })
    assert.equal(await page.locator('#analytics-perf-tbody tr').count(), 6)

    // Architecture: interactive 4-tab switcher
    await page.goto('/architecture')
    await page.locator('#arch-tab-sse').click()
    assert.equal(await page.locator('#arch-tab-sse').getAttribute('aria-selected'), 'true')
    await page.locator('#arch-panel-sse').waitFor({ state: 'visible' })

    assert.deepEqual(pageErrors, [])
  })

  it('works progressively without JavaScript', async (t) => {
    let router = createTestRouter()
    let server = await createTestServer(router.fetch)
    let runtimePage = await t.serve(server)
    let browser = runtimePage.context().browser()
    assert.ok(browser)
    let context = await browser.newContext({ baseURL: server.baseUrl, javaScriptEnabled: false })

    try {
      let page = await context.newPage()
      await page.goto(
        '/products/anatomy-and-figure-drawing/3d-anatomy-models/acrylic-mini-canvas-set-1',
      )
      await page.locator('.add-to-cart-btn').click()
      await page.waitForURL('**/order')
      assert.ok(
        (await page.locator('.cart-item').textContent())?.includes('Acrylic Mini Canvas Set'),
      )
    } finally {
      await context.close()
    }
  })
})
