import * as assert from 'remix/assert'
import { createTestServer } from 'remix/node-fetch-server/test'
import { describe, it } from 'remix/test'

import { createTestRouter, waitForApp } from '../../test/helpers.ts'

describe('storefront layout', () => {
  it('keeps the toggled theme when navigating to HTML rendered before the toggle', async (t) => {
    let router = await createTestRouter()
    let prefetchReceived = Promise.withResolvers<void>()
    let releasePrefetch = Promise.withResolvers<void>()
    let page = await t.serve(
      await createTestServer(async (request) => {
        if (
          new URL(request.url).pathname === '/albums' &&
          request.headers.get('X-Remix-Prefetch') === 'true'
        ) {
          prefetchReceived.resolve()
          await releasePrefetch.promise
        }
        return router.fetch(request)
      }),
    )
    await page.goto('/')
    await waitForApp(page)
    let html = page.locator('html')
    assert.equal(await html.getAttribute('data-theme'), 'light')
    await page.evaluate(() => {
      ;(window as any).__sameDocument = true
    })

    // Start a prefetch with the light-theme cookie, then toggle while it's still in flight.
    let records = page.getByRole('banner').getByRole('link', { name: 'Records', exact: true })
    await records.hover()
    await prefetchReceived.promise
    let toggle = page.getByRole('button', { name: 'Dark mode', exact: true })
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
    await records.click()
    releasePrefetch.resolve()
    await page.getByRole('heading', { name: 'Browse Records', exact: true }).waitFor()

    assert.equal(await page.evaluate(() => (window as any).__sameDocument), true)
    assert.equal(await html.getAttribute('data-theme'), 'dark')
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true')

    await page.reload()
    assert.equal(await html.getAttribute('data-theme'), 'dark')
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
  })

  it('leaves the storefront with a document load for the Admin link', async (t) => {
    let router = await createTestRouter()
    let page = await t.serve(await createTestServer(router.fetch))
    await page.request.post('/login', {
      form: { email: 'admin@recordstore.com', password: 'admin123' },
    })
    await page.goto('/')
    await waitForApp(page)
    await page.evaluate(() => {
      ;(window as any).__sameDocument = true
    })

    await page.getByRole('banner').getByRole('link', { name: 'Admin', exact: true }).click()
    await page.waitForURL('**/admin')
    await page.waitForLoadState()

    assert.equal(await page.evaluate(() => (window as any).__sameDocument), undefined)
  })
})
