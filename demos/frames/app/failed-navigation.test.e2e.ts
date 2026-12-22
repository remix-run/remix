import * as assert from 'remix/assert'
import { createTestServer } from 'remix/node-fetch-server/test'
import { describe, it, type TestContext } from 'remix/test'

import { latency } from './actions/frames/controller.tsx'
import { router } from './router.ts'
import { routes } from './routes.ts'

type Respond = (url: URL, request: Request) => Response | Promise<Response> | undefined

async function serveNavigation(t: TestContext, start: string, respond: Respond) {
  t.mock.method(latency, 'wait', async () => {})
  let requests: string[] = []
  let referrers: string[] = []
  let page = await t.serve(
    await createTestServer((request) => {
      let url = new URL(request.url)
      let response = respond(url, request)
      if (!response) return router.fetch(request)

      let kind =
        request.headers.get('X-Remix-Target') ??
        (request.headers.has('X-Remix-Frame') ? 'frame' : 'document')
      requests.push(`${request.method} ${url.pathname} ${kind}`)
      if (kind === 'document') referrers.push(request.headers.get('Referer') ?? '')
      return response
    }),
  )
  await page.goto(start)
  await page.locator('html[data-frames-ready]').waitFor()
  return { page, requests, referrers }
}

function unavailable(body = 'Service unavailable') {
  return new Response(body, { status: 503 })
}

// Fails a link to /time and holds the error document's response until the browser abandons its
// request, so a load that isn't stopped can't finish first.
async function failWithPendingErrorDocument(t: TestContext) {
  let documentReceived = Promise.withResolvers<void>()
  let documentAborted = Promise.withResolvers<void>()
  let release = Promise.withResolvers<void>()
  t.after(() => release.resolve())
  let { page, requests } = await serveNavigation(t, routes.home.href(), (url, request) => {
    if (url.pathname === routes.time.href()) {
      if (request.headers.has('X-Remix-Frame')) return unavailable()
      request.signal.addEventListener('abort', () => documentAborted.resolve(), { once: true })
      documentReceived.resolve()
      return release.promise.then(() => unavailable())
    }
    if (request.headers.has('X-Remix-Frame') && requests.includes('GET /time document')) {
      return router.fetch(request)
    }
  })
  // Playwright waits for a pending document load before its own actions, and evaluating script
  // during one closes Chromium. Measure the links and mark the document before the load starts.
  let failingLink = await page.getByRole('link', { name: 'Server time demo' }).boundingBox()
  let link = await page.getByRole('link', { name: 'Navigation scroll behavior' }).boundingBox()
  if (!failingLink || !link) throw new Error('Expected visible links')
  let homeIndex = await page.evaluate(() => {
    Reflect.set(window, 'documentBeforeFailure', true)
    return window.navigation.currentEntry?.index ?? -1
  })
  // Clicking a locator waits for the load it starts to commit, which the held response prevents.
  await page.mouse.click(...center(failingLink))
  // The browser reports the request before sending it. Interrupting the load any earlier could
  // cancel it before the server sees it, so the server could never see it abandoned either.
  await documentReceived.promise

  return {
    page,
    requests,
    homeIndex,
    linkPoint: center(link),
    // A load that isn't stopped keeps waiting for the held response, so this doesn't resolve.
    async documentStopped() {
      await documentAborted.promise
      release.resolve()
    },
  }
}

function center(box: { x: number; y: number; width: number; height: number }): [number, number] {
  return [box.x + box.width / 2, box.y + box.height / 2]
}

async function loadsDocumentWhenNavigateErrorReloads(
  t: TestContext,
  reload: 'location' | 'navigation',
) {
  let { page, requests } = await serveNavigation(t, routes.home.href(), (url) => {
    if (url.pathname === routes.time.href()) return unavailable()
  })
  await page.evaluate((reload) => {
    window.navigation.addEventListener(
      'navigateerror',
      () => {
        if (reload === 'location') location.reload()
        else window.navigation.reload().finished?.catch(() => {})
      },
      { once: true },
    )
  }, reload)
  await page.getByRole('link', { name: 'Server time demo' }).click()

  await page.getByText('Service unavailable', { exact: true }).waitFor()
  assert.equal(new URL(page.url()).pathname, routes.time.href())
  assert.deepEqual(requests, ['GET /time frame', 'GET /time document'])
}

// Some tests wait for a page or server signal that has no timeout of its own. Without a deadline, a
// regression would stall the whole run instead of failing the test.
const deadline = { timeout: 60_000 }

describe('failed frame navigation', () => {
  it('loads a failed GET as a document and follows its redirect without adding a history entry', async (t) => {
    let { page, requests } = await serveNavigation(t, routes.home.href(), (url) => {
      if (url.pathname === routes.time.href())
        return Response.redirect(new URL('/unavailable#details', url))
      if (url.pathname === '/unavailable') return unavailable()
    })
    let historyLength = await page.evaluate(() => history.length)
    await page.getByRole('link', { name: 'Server time demo' }).click()

    await page.getByText('Service unavailable', { exact: true }).waitFor()
    // The failed link added one entry, and the error document replaced it.
    assert.equal(await page.evaluate(() => history.length), historyLength + 1)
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

  it('opens the error document at the top and keeps the earlier pages in history', async (t) => {
    let errorDocument =
      '<!doctype html><title>Unavailable</title><h1>Service unavailable</h1>' +
      '<div style="height: 10000px"></div>'
    let { page, requests, referrers } = await serveNavigation(t, routes.home.href(), (url) => {
      if (url.pathname === routes.scrollRestorationDetail.href()) {
        return new Response(errorDocument, {
          status: 503,
          headers: { 'Content-Type': 'text/html' },
        })
      }
    })
    await page.getByRole('link', { name: 'Navigation scroll behavior' }).click()
    await page.getByRole('heading', { name: 'Navigation scroll behavior' }).waitFor()
    await page.locator('#scroll-restoration-list-end').scrollIntoViewIfNeeded()
    assert.ok((await page.evaluate(() => window.scrollY)) > 1000)
    await page.getByRole('link', { name: 'Open the shorter detail page' }).click()

    await page.getByRole('heading', { name: 'Service unavailable' }).waitFor()
    assert.equal(new URL(page.url()).pathname, routes.scrollRestorationDetail.href())
    assert.equal(await page.evaluate(() => window.scrollY), 0)
    assert.deepEqual(requests, [
      'GET /scroll-restoration/detail frame',
      'GET /scroll-restoration/detail document',
    ])
    assert.deepEqual(
      referrers.map((referrer) => new URL(referrer).pathname),
      [routes.scrollRestoration.href()],
    )

    await page.goBack()
    await page.getByRole('heading', { name: 'Navigation scroll behavior' }).waitFor()
    assert.equal(new URL(page.url()).pathname, routes.scrollRestoration.href())
    await page.goBack()
    await page.getByRole('heading', { name: 'Full-stack Frames' }).waitFor()
    assert.equal(new URL(page.url()).pathname, routes.home.href())
  })

  it('lets a navigateerror listener start another navigation before the error document', async (t) => {
    let { page, requests } = await serveNavigation(t, routes.home.href(), (url) => {
      if (url.pathname === routes.time.href()) return unavailable()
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

  it('lets code awaiting the failed navigation start another one', deadline, async (t) => {
    let { page, requests } = await serveNavigation(t, routes.home.href(), (url) => {
      if (url.pathname === routes.time.href()) return unavailable()
    })
    await page.evaluate(
      async ([failing, fallback]) => {
        function navigate(href: string) {
          let state = {
            target: undefined,
            src: href,
            resetScroll: 'after-transition',
            resetFocus: 'after-transition',
            $rmx: true,
          }
          let transition = window.navigation.navigate(href, { state })
          transition.committed?.catch(() => {})
          return transition.finished
        }
        try {
          await navigate(failing)
        } catch {
          await navigate(fallback)
        }
      },
      [routes.time.href(), routes.scrollRestoration.href()],
    )

    await page.getByRole('heading', { name: 'Navigation scroll behavior' }).waitFor()
    assert.equal(new URL(page.url()).pathname, routes.scrollRestoration.href())
    assert.deepEqual(requests, ['GET /time frame'])
  })

  it(
    'returns to the previous page when a navigateerror listener goes back',
    deadline,
    async (t) => {
      let documentAborted = Promise.withResolvers<void>()
      let release = Promise.withResolvers<void>()
      let homeRequested = Promise.withResolvers<void>()
      t.after(() => release.resolve())
      let { page, requests } = await serveNavigation(t, routes.home.href(), (url, request) => {
        if (url.pathname === routes.time.href()) {
          if (request.headers.has('X-Remix-Frame')) return unavailable()
          request.signal.addEventListener('abort', () => documentAborted.resolve(), { once: true })
          return release.promise.then(() => unavailable())
        }
        if (url.pathname === routes.home.href() && request.headers.has('X-Remix-Frame')) {
          homeRequested.resolve()
          return router.fetch(request)
        }
      })
      let homeIndex = await page.evaluate(() => {
        Reflect.set(window, 'documentBeforeFailure', true)
        window.navigation.addEventListener('navigateerror', () => history.back(), { once: true })
        return window.navigation.currentEntry?.index
      })
      await page.getByRole('link', { name: 'Server time demo' }).click()

      // The traversal renders the previous page only after any document load has stopped. Wait for
      // the server to see both before touching the page.
      await homeRequested.promise
      if (requests.includes('GET /time document')) await documentAborted.promise
      release.resolve()
      await page.waitForFunction(
        (index) =>
          window.navigation.currentEntry?.index === index && window.navigation.transition === null,
        homeIndex,
      )
      await page.getByRole('heading', { name: 'Full-stack Frames' }).waitFor()
      assert.equal(await page.evaluate(() => Reflect.get(window, 'documentBeforeFailure')), true)
      assert.equal(requests[0], 'GET /time frame')
      assert.equal(requests.at(-1), 'GET / frame')
    },
  )

  it('keeps the page reached by a link while the error document loads', deadline, async (t) => {
    let { page, requests, homeIndex, linkPoint, documentStopped } =
      await failWithPendingErrorDocument(t)
    await page.mouse.click(...linkPoint)
    await documentStopped()

    await page.getByRole('heading', { name: 'Navigation scroll behavior' }).waitFor()
    assert.equal(new URL(page.url()).pathname, routes.scrollRestoration.href())
    assert.equal(await page.evaluate(() => Reflect.get(window, 'documentBeforeFailure')), true)
    // The link replaced the failed entry, so Back returns to the page before the failure.
    assert.equal(await page.evaluate(() => window.navigation.currentEntry?.index), homeIndex + 1)
    assert.deepEqual(requests, [
      'GET /time frame',
      'GET /time document',
      'GET /scroll-restoration frame',
    ])
  })

  it('keeps the page reached by Back while the error document loads', deadline, async (t) => {
    let { page, requests, homeIndex, documentStopped } = await failWithPendingErrorDocument(t)
    // Chromium reports the stopped document load as the result of going back.
    await page.goBack({ waitUntil: 'commit' }).catch(() => {})
    await documentStopped()

    await page.waitForFunction(
      (index) =>
        window.navigation.currentEntry?.index === index && window.navigation.transition === null,
      homeIndex,
    )
    await page.getByRole('heading', { name: 'Full-stack Frames' }).waitFor()
    assert.equal(await page.evaluate(() => Reflect.get(window, 'documentBeforeFailure')), true)
    assert.deepEqual(requests, ['GET /time frame', 'GET /time document', 'GET / frame'])
  })

  it('loads the error document of a failed navigation that an error listener started', async (t) => {
    let { page, requests } = await serveNavigation(t, routes.home.href(), (url) => {
      if (url.pathname === routes.time.href()) return unavailable('Time unavailable')
      if (url.pathname === '/fallback') return unavailable('Fallback unavailable')
    })
    await page.evaluate(() => {
      window.navigation.addEventListener(
        'navigateerror',
        () => {
          let state = {
            target: undefined,
            src: '/fallback',
            resetScroll: 'after-transition',
            resetFocus: 'after-transition',
            $rmx: true,
          }
          window.navigation.navigate('/fallback', { state }).finished?.catch(() => {})
        },
        { once: true },
      )
    })
    await page.getByRole('link', { name: 'Server time demo' }).click()

    await page.getByText('Fallback unavailable', { exact: true }).waitFor()
    assert.equal(new URL(page.url()).pathname, '/fallback')
    assert.deepEqual(requests, ['GET /time frame', 'GET /fallback frame', 'GET /fallback document'])
  })

  it('loads the document when a navigateerror listener calls location.reload()', async (t) => {
    await loadsDocumentWhenNavigateErrorReloads(t, 'location')
  })

  it('loads the document when a navigateerror listener calls navigation.reload()', async (t) => {
    await loadsDocumentWhenNavigateErrorReloads(t, 'navigation')
  })

  it('loads the error document after a navigateerror listener navigation is canceled', async (t) => {
    let { page, requests } = await serveNavigation(t, routes.home.href(), (url) => {
      if (url.pathname === routes.time.href()) return unavailable()
    })
    await page.evaluate(() => {
      window.navigation.addEventListener(
        'navigateerror',
        () => {
          window.navigation.addEventListener('navigate', (event) => event.preventDefault(), {
            capture: true,
            once: true,
          })
          window.navigation.navigate('/elsewhere').finished?.catch(() => {})
        },
        { once: true },
      )
    })
    await page.getByRole('link', { name: 'Server time demo' }).click()

    await page.getByText('Service unavailable', { exact: true }).waitFor()
    assert.equal(new URL(page.url()).pathname, routes.time.href())
    assert.deepEqual(requests, ['GET /time frame', 'GET /time document'])
  })

  it(
    'keeps the current document when a fetch override reports a 5xx while offline',
    deadline,
    async (t) => {
      let { page, requests } = await serveNavigation(t, routes.home.href(), () => undefined)
      await page.evaluate(() => {
        let fetch = window.fetch
        window.fetch = (...args) =>
          fetch(...args).catch(() => new Response('Offline', { status: 503 }))
      })
      await page.context().setOffline(true)
      let navigations = await page
        .getByRole('link', { name: 'Server time demo' })
        .evaluate((link) => {
          if (!(link instanceof HTMLAnchorElement)) throw new Error('Expected a link')
          return new Promise<string[]>((resolve) => {
            window.navigation.addEventListener(
              'navigateerror',
              () => {
                let navigations: string[] = []
                window.navigation.addEventListener('navigate', (next) =>
                  navigations.push(`${next.navigationType} ${next.destination.url}`),
                )
                // The runtime decides whether to load the document in the task after the failure.
                let { port1, port2 } = new MessageChannel()
                port1.onmessage = () => resolve(navigations)
                port2.postMessage(null)
              },
              { once: true },
            )
            link.click()
          })
        })

      assert.deepEqual(navigations, [])
      await page.getByRole('heading', { name: 'Full-stack Frames' }).waitFor()
      assert.deepEqual(requests, [])
    },
  )

  it('keeps a named frame failure in the current document', deadline, async (t) => {
    let { page, requests } = await serveNavigation(t, routes.reloadScope.href(), (url) => {
      if (url.pathname === '/unavailable') return unavailable()
    })
    let result = await page.getByRole('link', { name: 'Back' }).evaluate((link) => {
      if (!(link instanceof HTMLAnchorElement)) throw new Error('Expected a link')
      link.href = '/unavailable'
      link.setAttribute('data-rmx-target', 'reload-scope-blocking')
      return new Promise<{ error: string; navigations: string[] }>((resolve) => {
        window.navigation.addEventListener(
          'navigateerror',
          (event) => {
            let navigations: string[] = []
            window.navigation.addEventListener('navigate', (next) =>
              navigations.push(`${next.navigationType} ${next.destination.url}`),
            )
            // The runtime decides whether to load the document in the task after the failure.
            let { port1, port2 } = new MessageChannel()
            port1.onmessage = () => resolve({ error: event.message, navigations })
            port2.postMessage(null)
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

  it(
    'sends a failed POST once and makes no document request to the action',
    deadline,
    async (t) => {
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
          return new Promise<{ error: string; navigations: string[] }>((resolve) => {
            window.navigation.addEventListener(
              'navigateerror',
              (event) => {
                let navigations: string[] = []
                window.navigation.addEventListener('navigate', (next) =>
                  navigations.push(`${next.navigationType} ${next.destination.url}`),
                )
                // The runtime decides whether to load the document in the task after the failure.
                let { port1, port2 } = new MessageChannel()
                port1.onmessage = () => resolve({ error: event.message, navigations })
                port2.postMessage(null)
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
    },
  )
})
