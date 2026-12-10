import * as assert from 'remix/assert'
import { createTestServer } from 'remix/node-fetch-server/test'
import { describe, it, type TestContext } from 'remix/test'
import type { Page } from 'playwright'

import { createTestRouter } from '../test/helpers.ts'

// Serves the store, letting `intercept` answer client navigation requests for a page.
async function serveStore(
  t: TestContext,
  intercept: (pathname: string) => void | Response | Promise<void | Response>,
): Promise<Page> {
  let router = await createTestRouter({ albumIds: [1, 2, 3] })
  let page = await t.serve(
    await createTestServer(async (request) => {
      if (request.headers.get('X-Remix-Frame') === 'true') {
        let response = await intercept(new URL(request.url).pathname)
        if (response) return response
      }
      return router.fetch(request)
    }),
  )
  await page.goto('/')
  await page.evaluate(async () => {
    let script = document.querySelector<HTMLScriptElement>('script[type="module"][src]')
    if (!script) throw new Error('Missing app entry')
    let { app } = await import(script.src)
    await app.ready()
  })
  return page
}

describe('navigation error bar', () => {
  it('appears when a navigation fails and clears on the next navigation', async (t) => {
    let page = await serveStore(t, (pathname) => {
      if (pathname === '/about') return new Response('Unavailable', { status: 503 })
    })
    let nav = page.getByRole('banner')
    let bar = page.locator('[data-navigation-error]')

    assert.equal(await bar.count(), 0)

    await nav.getByRole('link', { name: 'About', exact: true }).click()
    await bar.waitFor()
    assert.equal(
      (await bar.locator('p').textContent())?.trim(),
      'This page couldn’t be loaded. Try again.',
    )
    // The old page stays on screen at the destination's URL.
    assert.equal(new URL(page.url()).pathname, '/about')
    assert.equal(await page.getByRole('heading', { name: 'About Our Record Store' }).count(), 0)
    // The bar sits at the top of the viewport, above the header.
    assert.equal(await bar.getAttribute('role'), 'alert')
    assert.deepEqual(
      await bar.evaluate((el) => {
        let rect = el.getBoundingClientRect()
        let header = document.querySelector('header')!.getBoundingClientRect()
        return { top: Math.round(rect.top), aboveHeader: rect.bottom <= header.top }
      }),
      { top: 0, aboveHeader: true },
    )

    await nav.getByRole('link', { name: 'Records', exact: true }).click()
    await page.getByRole('heading', { name: 'Browse Records', exact: true }).waitFor()
    assert.equal(await bar.count(), 0)
  })

  it('can be dismissed, and Try again loads the failed page as a new document', async (t) => {
    // Client navigations to About always fail; only a full document load can reach it.
    let page = await serveStore(t, (pathname) => {
      if (pathname === '/about') return new Response('Unavailable', { status: 503 })
    })
    let nav = page.getByRole('banner')
    let bar = page.locator('[data-navigation-error]')

    await nav.getByRole('link', { name: 'About', exact: true }).click()
    await bar.waitFor()
    await bar.getByRole('button', { name: 'Dismiss', exact: true }).click()
    await bar.waitFor({ state: 'detached' })

    await nav.getByRole('link', { name: 'About', exact: true }).click()
    await bar.waitFor()
    let tryAgain = bar.getByRole('link', { name: 'Try again', exact: true })
    assert.equal(new URL((await tryAgain.getAttribute('href')) ?? '').pathname, '/about')
    await tryAgain.click()
    await page.getByRole('heading', { name: 'About Our Record Store', exact: true }).waitFor()
    assert.equal(await bar.count(), 0)
  })

  it('stays hidden when a navigation is replaced by another', async (t) => {
    let requested = Promise.withResolvers<void>()
    let release = Promise.withResolvers<void>()
    let page = await serveStore(t, async (pathname) => {
      if (pathname !== '/about') return
      requested.resolve()
      await release.promise
      return new Response('Unavailable', { status: 503 })
    })
    let nav = page.getByRole('banner')

    await nav.getByRole('link', { name: 'About', exact: true }).click()
    await requested.promise
    await nav.getByRole('link', { name: 'Records', exact: true }).click()
    await page.getByRole('heading', { name: 'Browse Records', exact: true }).waitFor()
    // Let the abandoned request fail, then make a later round trip so its result would have landed.
    release.resolve()
    await nav.getByRole('link', { name: 'Contact', exact: true }).click()
    await page.evaluate(async () => window.navigation?.transition?.finished)

    assert.equal(new URL(page.url()).pathname, '/contact')
    assert.equal(await page.locator('[data-navigation-error]').count(), 0)
  })
})
