import * as assert from 'remix/assert'
import { createTestServer } from 'remix/node-fetch-server/test'
import { describe, it, type TestContext } from 'remix/test'

import { router } from './router.ts'
import { routes } from './routes.ts'

async function serveNavigation(
  t: TestContext,
  start: string,
  respond: (url: URL) => Response | undefined,
) {
  let requests: string[] = []
  let page = await t.serve(
    await createTestServer((request) => {
      let url = new URL(request.url)
      let response = respond(url)
      if (!response) return router.fetch(request)

      let kind =
        request.headers.get('X-Remix-Target') ??
        (request.headers.has('X-Remix-Frame') ? 'frame' : 'document')
      requests.push(`${request.method} ${url.pathname} ${kind}`)
      return response
    }),
  )
  await page.goto(start)
  await page.locator('html[data-frames-ready]').waitFor()
  return { page, requests }
}

describe('failed frame navigation', () => {
  it('loads a failed GET as a document and follows its redirect without adding a history entry', async (t) => {
    let { page, requests } = await serveNavigation(t, routes.home.href(), (url) => {
      if (url.pathname === routes.time.href())
        return Response.redirect(new URL('/unavailable#details', url))
      if (url.pathname === '/unavailable')
        return new Response('Service unavailable', { status: 503 })
    })
    await page.getByRole('link', { name: 'Server time demo' }).click()

    await page.getByText('Service unavailable', { exact: true }).waitFor()
    assert.equal(new URL(page.url()).hash, '#details')
    assert.equal(new URL(page.url()).pathname, '/unavailable')
    assert.deepEqual(requests, [
      'GET /time frame',
      'GET /unavailable frame',
      'GET /time document',
      'GET /unavailable document',
    ])

    await page.goBack()
    await page.getByRole('heading', { name: 'Full-stack Frames' }).waitFor()
    assert.equal(new URL(page.url()).pathname, routes.home.href())
  })

  it('lets a navigateerror listener start another navigation before the document retry', async (t) => {
    let { page, requests } = await serveNavigation(t, routes.home.href(), (url) => {
      if (url.pathname === routes.time.href())
        return new Response('Service unavailable', { status: 503 })
    })
    await page.evaluate((href) => {
      window.navigation.addEventListener(
        'navigateerror',
        (event) => {
          if (event.message.includes('Failed to resolve frame: 503')) location.assign(href)
        },
        { once: true },
      )
    }, routes.scrollRestoration.href())
    await page.getByRole('link', { name: 'Server time demo' }).click()

    await page.getByRole('heading', { name: 'Navigation scroll behavior' }).waitFor()
    assert.deepEqual(requests, ['GET /time frame'])
  })

  it('keeps a named frame failure in the current document', async (t) => {
    let { page, requests } = await serveNavigation(t, routes.reloadScope.href(), (url) => {
      if (url.pathname === '/unavailable')
        return new Response('Service unavailable', { status: 503 })
    })
    let result = await page.getByRole('link', { name: 'Back' }).evaluate((link) => {
      if (!(link instanceof HTMLAnchorElement)) throw new Error('Expected a link')
      link.href = '/unavailable'
      link.setAttribute('data-rmx-target', 'reload-scope-blocking')
      return new Promise<{ error: string; navigations: string[] }>((resolve, reject) => {
        window.navigation.addEventListener(
          'navigateerror',
          (event) => {
            // A document retry would start when the failed transition settles.
            let finished = window.navigation.transition?.finished
            if (!finished) return reject(new Error('Expected the failed navigation transition'))
            let navigations: string[] = []
            window.navigation.addEventListener('navigate', (next) =>
              navigations.push(`${next.navigationType} ${next.destination.url}`),
            )
            let settled = () => resolve({ error: event.message, navigations })
            void finished.then(settled, settled)
          },
          { once: true },
        )
        link.click()
      })
    })
    assert.match(result.error, /Failed to resolve frame: 503/)
    assert.deepEqual(result.navigations, [])
    await page.getByRole('heading', { name: 'Frame reload vs top reload' }).waitFor()
    assert.deepEqual(requests, ['GET /unavailable reload-scope-blocking'])
  })

  it('sends a failed POST once and makes no document request to the action', async (t) => {
    let { page, requests } = await serveNavigation(t, routes.scrollRestoration.href(), (url) => {
      if (url.pathname === routes.newsletterSignup.href()) {
        return new Response('<p role="alert">Subscription failed</p>', {
          status: 500,
          headers: { 'Content-Type': 'text/html' },
        })
      }
    })
    await page.getByLabel('Email address').fill('reader@example.com')
    let result = await page
      .getByRole('button', { name: 'Subscribe with replace' })
      .evaluate((button) => {
        if (!(button instanceof HTMLButtonElement)) throw new Error('Expected a submit button')
        return new Promise<{ error: string; navigations: string[] }>((resolve, reject) => {
          window.navigation.addEventListener(
            'navigateerror',
            (event) => {
              // A document retry would start when the failed transition settles.
              let finished = window.navigation.transition?.finished
              if (!finished) return reject(new Error('Expected the failed navigation transition'))
              let navigations: string[] = []
              window.navigation.addEventListener('navigate', (next) =>
                navigations.push(`${next.navigationType} ${next.destination.url}`),
              )
              let settled = () => resolve({ error: event.message, navigations })
              void finished.then(settled, settled)
            },
            { once: true },
          )
          button.click()
        })
      })

    assert.match(result.error, /Failed to resolve frame: 500/)
    assert.deepEqual(result.navigations, [])
    await page.getByRole('heading', { name: 'Newsletter form navigation' }).waitFor()
    assert.deepEqual(requests, ['POST /scroll-restoration/newsletter frame'])
  })
})
