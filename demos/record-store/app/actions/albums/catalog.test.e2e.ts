import * as assert from 'remix/assert'
import { ilike } from 'remix/data-table'
import { createTestServer } from 'remix/node-fetch-server/test'
import { describe, it } from 'remix/test'

import { createTestRouter, waitForApp } from '../../../test/helpers.ts'
import { db } from '../../db.ts'
import { albums } from '../../data/schema.ts'

describe('album catalog frame', () => {
  it('loads genres into the catalog frame and restores the full catalog on Back', async (t) => {
    let router = await createTestRouter()
    let genreRequests: { target: string | null; frame: string | null }[] = []
    let page = await t.serve(
      await createTestServer((request) => {
        if (new URL(request.url).pathname === '/albums/genre/rock') {
          genreRequests.push({
            target: request.headers.get('X-Remix-Target'),
            frame: request.headers.get('X-Remix-Frame'),
          })
        }
        return router.fetch(request)
      }),
    )
    await page.goto('/albums')
    await waitForApp(page)
    let search = page.getByRole('searchbox', { name: 'Search records', exact: true })
    await search.fill('stereo')
    await page.evaluate(() => {
      ;(window as any).__sameDocument = true
    })

    await page.getByRole('link', { name: 'Rock', exact: true }).click()
    await page.getByRole('heading', { name: 'Rock (6)', exact: true }).waitFor()

    assert.equal(new URL(page.url()).pathname, '/albums/genre/rock')
    assert.deepEqual(genreRequests, [{ target: 'catalog', frame: 'true' }])
    assert.equal(await page.locator('[data-test-slug]').count(), 6)
    // Outside the frame, the page wasn't touched.
    assert.equal(await search.inputValue(), 'stereo')
    assert.equal(await page.evaluate(() => (window as any).__sameDocument), true)
    await page.getByRole('heading', { name: 'Browse Records', exact: true }).waitFor()

    await page.goBack()
    await page.getByRole('heading', { name: 'All Records (50)', exact: true }).waitFor()
    assert.equal(new URL(page.url()).pathname, '/albums')
    assert.equal(await page.evaluate(() => (window as any).__sameDocument), true)

    await page.goto('/albums/genre/rock')
    await page.getByRole('heading', { name: 'Browse Records', exact: true }).waitFor()
    await page.getByRole('heading', { name: 'Rock (6)', exact: true }).waitFor()
  })

  it('sorts with navigate() in place, reordering the same card elements', async (t) => {
    let router = await createTestRouter()
    let catalogRequests: string[] = []
    let page = await t.serve(
      await createTestServer((request) => {
        if (request.headers.get('X-Remix-Target') === 'catalog') {
          let url = new URL(request.url)
          catalogRequests.push(url.pathname + url.search)
        }
        return router.fetch(request)
      }),
    )
    await page.goto('/albums')
    await waitForApp(page)
    let historyLength = await page.evaluate(() => navigation.entries().length)
    await page.evaluate(() => {
      let card = document.querySelector('[data-test-slug="overpass-stereo"]')
      ;(window as any).__card = card
      ;(window as any).__cartButton = card?.querySelector('button')
    })

    let sort = page.getByRole('combobox', { name: 'Sort by', exact: true })
    await sort.selectOption('title')
    await page.waitForURL('**/albums?sort=title')
    let byTitle = await db.findMany(albums, { orderBy: ['title', 'asc'] })
    await page
      .locator('[data-test-slug]')
      .first()
      .and(page.locator(`[data-test-slug="${byTitle[0].slug}"]`))
      .waitFor()

    assert.deepEqual(catalogRequests, ['/albums?sort=title'])
    assert.deepEqual(
      await page
        .locator('[data-test-slug]')
        .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-test-slug'))),
      byTitle.map((album) => album.slug),
    )
    assert.equal(await page.evaluate(() => navigation.entries().length), historyLength)
    assert.equal(await sort.inputValue(), 'title')
    assert.deepEqual(
      await page.evaluate(() => {
        let card = document.querySelector('[data-test-slug="overpass-stereo"]')
        return {
          sameCard: card === (window as any).__card,
          sameCartButton: card?.querySelector('button') === (window as any).__cartButton,
        }
      }),
      { sameCard: true, sameCartButton: true },
    )

    // A genre from outside the frame resets the server's sort, and the select follows it.
    await page.getByRole('link', { name: 'Rock', exact: true }).click()
    await page.getByRole('heading', { name: 'Rock (6)', exact: true }).waitFor()
    assert.equal(await sort.inputValue(), 'featured')
  })

  it('browses genres and sorts without JavaScript', async (t) => {
    let router = await createTestRouter()
    let server = await createTestServer(router.fetch)
    let runtimePage = await t.serve(server)
    let browser = runtimePage.context().browser()
    assert.ok(browser)
    let context = await browser.newContext({ baseURL: server.baseUrl, javaScriptEnabled: false })
    try {
      let page = await context.newPage()
      await page.goto('/albums')
      await page.getByRole('link', { name: 'Rock', exact: true }).click()
      await page.waitForURL('**/albums/genre/rock')
      await page.getByRole('heading', { name: 'Rock (6)', exact: true }).waitFor()

      await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('price')
      await page.getByRole('button', { name: 'Sort', exact: true }).click()
      await page.waitForURL('**/albums/genre/rock?sort=price')
      let byPrice = await db.findMany(albums, {
        where: ilike('genre', 'rock'),
        orderBy: ['price', 'asc'],
      })
      assert.deepEqual(
        await page
          .locator('[data-test-slug]')
          .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-test-slug'))),
        byPrice.map((album) => album.slug),
      )
    } finally {
      await context.close()
    }
  })
})
