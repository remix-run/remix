import * as assert from 'remix/assert'
import { SetCookie } from 'remix/headers/set-cookie'
import { createTestServer } from 'remix/node-fetch-server/test'
import { describe, it } from 'remix/test'
import type { Page } from 'playwright'

import { authCookie } from './middleware/auth.ts'
import { router } from './router.ts'
import { routes } from './routes.ts'

declare global {
  interface Window {
    __frameNavigationTestDocument?: string
    __scrollAfterNavigationShift?: number
  }
}

describe('frame navigation', () => {
  it('redirects unauthenticated requests to sign in', async (t) => {
    let page = await t.serve(await createTestServer(router.fetch))

    await page.goto(routes.main.index.href())
    await waitForNavigationRuntime(page)
    await page.getByRole('heading', { name: 'Fake login page' }).waitFor()

    assert.equal(new URL(page.url()).pathname, routes.auth.login.index.href())
  })

  it('signs in without reloading the document', async (t) => {
    let page = await t.serve(await createTestServer(router.fetch))
    await page.goto(routes.main.index.href())
    await waitForNavigationRuntime(page)
    let documentMarker = await markDocument(page)

    await page.getByRole('button', { name: 'Set auth cookie' }).click()
    await page.waitForURL((url) => url.pathname === routes.main.index.href())
    await page.getByRole('heading', { name: 'Learning dashboard' }).waitFor()

    assert.equal(new URL(page.url()).pathname, routes.main.index.href())
    await assertDocumentPreserved(page, documentMarker)
  })

  it('navigates without reloading the document and supports back navigation', async (t) => {
    let server = await createTestServer(router.fetch)
    let page = await t.serve(server)
    await setAuthCookie(page, server.baseUrl)
    await page.goto(routes.main.index.href())
    await waitForNavigationRuntime(page)
    let documentMarker = await markDocument(page)

    await page.getByRole('link', { name: 'Courses', exact: true }).click()
    await page.locator('#courses-heading').waitFor()

    assert.equal(new URL(page.url()).pathname, routes.main.courses.href())
    await assertDocumentPreserved(page, documentMarker)

    await page.goBack()
    await page.getByRole('heading', { name: 'Learning dashboard' }).waitFor()

    assert.equal(new URL(page.url()).pathname, routes.main.index.href())
    await assertDocumentPreserved(page, documentMarker)
  })

  it('opens a redirected file link with its fragment', async (t) => {
    let server = await createTestServer((request) => {
      let url = new URL(request.url)
      if (url.pathname === '/artwork') {
        return Response.redirect(new URL('/artwork.svg', url))
      }
      if (url.pathname === '/artwork.svg') {
        return new Response('<svg xmlns="http://www.w3.org/2000/svg"><g id="detail"/></svg>', {
          headers: { 'Content-Type': 'image/svg+xml' },
        })
      }
      return router.fetch(request)
    })
    let page = await t.serve(server)
    await page.goto(routes.auth.login.index.href())
    await waitForNavigationRuntime(page)
    await page.evaluate(() => {
      let link = document.createElement('a')
      link.href = '/artwork#detail'
      link.textContent = 'Open artwork'
      document.body.append(link)
    })

    await page.getByRole('link', { name: 'Open artwork' }).click()
    await page.waitForFunction(() => document.contentType === 'image/svg+xml')
    assert.equal(new URL(page.url()).hash, '#detail')
  })

  it('prevents scroll anchoring while navigation layout settles', async (t) => {
    let server = await createTestServer(router.fetch)
    let page = await t.serve(server)
    await page.setViewportSize({ width: 800, height: 400 })
    await setAuthCookie(page, server.baseUrl)
    await page.goto(routes.main.index.href())
    await waitForNavigationRuntime(page)
    let expectedScroll = page.context().browser()?.browserType().name() === 'chromium' ? 1 : 0
    await page.evaluate((expectedScroll) => {
      window.navigation.addEventListener(
        'navigate',
        (event) => {
          if (!event.canIntercept) return
          event.intercept({
            async handler() {
              let nextFrame = () =>
                new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
              while (!document.querySelector('#courses-heading')) await nextFrame()
              await nextFrame()
              // Chromium does not select an anchor at the exact scroll boundary. Moving one pixel
              // exposes reconciliation-driven anchoring without moving the destination visibly.
              window.scrollTo(0, expectedScroll)
              await nextFrame()

              let spacer = document.createElement('div')
              spacer.style.height = '400px'
              document.body.prepend(spacer)
              await nextFrame()
              await nextFrame()
              window.__scrollAfterNavigationShift = window.scrollY
              spacer.remove()
            },
          })
        },
        { once: true },
      )
    }, expectedScroll)

    await page.getByRole('link', { name: 'Courses', exact: true }).click()
    await page.waitForFunction(() => window.__scrollAfterNavigationShift !== undefined)

    let scrollPosition = await page.evaluate(() => window.__scrollAfterNavigationShift)
    assert.equal(
      scrollPosition,
      expectedScroll,
      `Expected navigation layout changes to preserve scroll position ${expectedScroll}, got ${scrollPosition}`,
    )
  })

  it('replaces history when filtering courses', async (t) => {
    let server = await createTestServer(router.fetch)
    let page = await t.serve(server)
    await setAuthCookie(page, server.baseUrl)
    await page.goto(routes.main.index.href())
    await waitForNavigationRuntime(page)
    let documentMarker = await markDocument(page)

    await page.getByRole('link', { name: 'Courses', exact: true }).click()
    await page.locator('#courses-heading').waitFor()
    await page.getByLabel('Filter courses').fill('accessibility')
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    await page.getByText('1 course matching “accessibility”', { exact: true }).waitFor()

    let filteredUrl = new URL(page.url())
    assert.equal(filteredUrl.pathname, routes.main.courses.href())
    assert.equal(filteredUrl.searchParams.get('q'), 'accessibility')
    await assertDocumentPreserved(page, documentMarker)

    await page.goBack()
    await page.getByRole('heading', { name: 'Learning dashboard' }).waitFor()

    assert.equal(new URL(page.url()).pathname, routes.main.index.href())
    await assertDocumentPreserved(page, documentMarker)
  })

  it('retains a pending course query when the filter is submitted before results arrive', async (t) => {
    let requested = Promise.withResolvers<void>()
    let response = Promise.withResolvers<void>()
    let firstSearch = true
    let server = await createTestServer(async (request) => {
      let url = new URL(request.url)
      if (
        firstSearch &&
        url.pathname === routes.main.courses.href() &&
        url.searchParams.get('q') === 'accessibility'
      ) {
        firstSearch = false
        requested.resolve()
        await response.promise
      }
      return router.fetch(request)
    })
    let page = await t.serve(server)
    await setAuthCookie(page, server.baseUrl)
    await page.goto(routes.main.index.href())
    await waitForNavigationRuntime(page)
    await page.getByRole('link', { name: 'Courses', exact: true }).click()
    await page.locator('#courses-heading').waitFor()
    await page.waitForFunction(() => window.navigation.transition === null)

    try {
      let search = page.getByLabel('Filter courses')
      await search.fill('accessibility')
      await requested.promise
      assert.equal(await search.inputValue(), 'accessibility')

      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      await page.getByText('1 course matching “accessibility”', { exact: true }).waitFor()
      await page.waitForFunction(() => window.navigation.transition === null)
      assert.equal(new URL(page.url()).searchParams.get('q'), 'accessibility')
      assert.equal(await search.inputValue(), 'accessibility')

      await page.getByRole('link', { name: 'Clear', exact: true }).click()
      await page.getByText('4 courses', { exact: true }).waitFor()
      await page.waitForFunction(() => window.navigation.transition === null)
      assert.equal(await search.inputValue(), '')
    } finally {
      response.resolve()
    }
  })

  it('retains spaces between course search terms when normalized results arrive', async (t) => {
    let server = await createTestServer(router.fetch)
    let page = await t.serve(server)
    await setAuthCookie(page, server.baseUrl)
    await page.goto(routes.main.courses.href())
    await waitForNavigationRuntime(page)
    await page.locator('#courses-heading').waitFor()
    await page.waitForFunction(() => window.navigation.transition === null)

    let search = page.getByLabel('Filter courses')
    await search.fill('web ')
    await page.getByText('2 courses matching “web”', { exact: true }).waitFor()
    await page.waitForFunction(() => window.navigation.transition === null)
    assert.equal(await search.inputValue(), 'web ')

    await page.keyboard.press('a')
    await page.getByText('1 course matching “web a”', { exact: true }).waitFor()
    await page.waitForFunction(() => window.navigation.transition === null)
    assert.equal(await search.inputValue(), 'web a')
    assert.equal(new URL(page.url()).searchParams.get('q'), 'web a')
  })

  it('restores a committed course query when traversing to the same query during a search', async (t) => {
    let requested = Promise.withResolvers<void>()
    let response = Promise.withResolvers<void>()
    let server = await createTestServer(async (request) => {
      let url = new URL(request.url)
      if (url.pathname === routes.main.courses.href() && url.searchParams.get('q') === 'web a') {
        requested.resolve()
        await response.promise
      }
      return router.fetch(request)
    })
    let page = await t.serve(server)
    await setAuthCookie(page, server.baseUrl)
    await page.goto(`${routes.main.courses.href()}?q=web`)
    await waitForNavigationRuntime(page)
    await page.locator('#courses-heading').waitFor()
    await page.waitForFunction(() => window.navigation.transition === null)

    try {
      let search = page.getByLabel('Filter courses')
      let filterRequest = page.waitForRequest((request) => {
        let url = new URL(request.url())
        return url.pathname === routes.main.courses.href() && url.searchParams.get('q') === 'web'
      })
      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      await filterRequest
      await page.waitForFunction(() => window.navigation.transition === null)
      await page.getByRole('link', { name: 'Clear', exact: true }).click()
      await page.getByText('4 courses', { exact: true }).waitFor()
      await page.waitForFunction(() => window.navigation.transition === null)
      await search.fill('web')
      await page.getByText('2 courses matching “web”', { exact: true }).waitFor()
      await page.waitForFunction(() => window.navigation.transition === null)

      await search.fill('web a')
      await requested.promise
      await page.goBack()
      await page.waitForFunction(() => window.navigation.transition === null)
      await page.getByText('2 courses matching “web”', { exact: true }).waitFor()
      assert.equal(new URL(page.url()).searchParams.get('q'), 'web')
      assert.equal(await search.inputValue(), 'web')
    } finally {
      response.resolve()
    }
  })

  it('retains search focus while filtering courses with replace navigations as you type', async (t) => {
    let server = await createTestServer(router.fetch)
    let page = await t.serve(server)
    await setAuthCookie(page, server.baseUrl)
    await page.goto(routes.main.index.href())
    await waitForNavigationRuntime(page)
    let documentMarker = await markDocument(page)

    await page.getByRole('link', { name: 'Courses', exact: true }).click()
    await page.locator('#courses-heading').waitFor()
    await page.waitForFunction(() => window.navigation.transition === null)

    let search = page.getByLabel('Filter courses')
    let results = page.locator('ul[aria-labelledby="course-results"] li')
    assert.equal(await results.count(), 4)
    let history = await page.evaluate(() => ({
      length: window.navigation.entries().length,
      index: window.navigation.currentEntry?.index,
    }))
    await search.focus()

    let searches = [
      {
        key: 'a',
        query: 'a',
        courses: [
          'Applied Statistics for Engineers',
          'Web Accessibility Foundations',
          'Data Visualization for the Web',
        ],
      },
      { key: 'p', query: 'ap', courses: ['Applied Statistics for Engineers'] },
      { key: 'p', query: 'app', courses: ['Applied Statistics for Engineers'] },
      { key: 'z', query: 'appz', courses: [] },
      { key: 'Backspace', query: 'app', courses: ['Applied Statistics for Engineers'] },
      { key: 'Backspace', query: 'ap', courses: ['Applied Statistics for Engineers'] },
      {
        key: 'Backspace',
        query: 'a',
        courses: [
          'Applied Statistics for Engineers',
          'Web Accessibility Foundations',
          'Data Visualization for the Web',
        ],
      },
      {
        key: 'Backspace',
        query: '',
        courses: [
          'Introduction to Product Design',
          'Applied Statistics for Engineers',
          'Web Accessibility Foundations',
          'Data Visualization for the Web',
        ],
      },
    ]

    for (let { key, query, courses } of searches) {
      let request = page.waitForRequest(
        (request) =>
          request.method() === 'GET' &&
          new URL(request.url()).pathname === routes.main.courses.href() &&
          new URL(request.url()).searchParams.get('q') === query,
      )
      // Keyboard input must use the existing focus; locator typing would refocus a blurred input.
      await page.keyboard.press(key)
      await request
      await page
        .getByText(
          query
            ? `${courses.length} ${courses.length === 1 ? 'course' : 'courses'} matching “${query}”`
            : `${courses.length} courses`,
          { exact: true },
        )
        .waitFor()
      await page.waitForFunction(() => window.navigation.transition === null)

      assert.equal(
        await search.evaluate((input) => input === document.activeElement),
        true,
        `Expected the search input to retain focus after filtering for "${query}"`,
      )
      assert.equal(await search.inputValue(), query)
      assert.deepEqual(await results.allTextContents(), courses)
      assert.equal(new URL(page.url()).searchParams.get('q'), query)
      assert.deepEqual(
        await page.evaluate(() => ({
          length: window.navigation.entries().length,
          index: window.navigation.currentEntry?.index,
        })),
        history,
      )
      await assertDocumentPreserved(page, documentMarker)
    }

    await page.goBack()
    await page.getByRole('heading', { name: 'Learning dashboard' }).waitFor()
    assert.equal(new URL(page.url()).pathname, routes.main.index.href())
    await assertDocumentPreserved(page, documentMarker)
  })

  it('submits a form and follows its redirect without reloading the document', async (t) => {
    let server = await createTestServer(router.fetch)
    let page = await t.serve(server)
    await setAuthCookie(page, server.baseUrl)
    await page.goto(routes.main.index.href())
    await waitForNavigationRuntime(page)
    let documentMarker = await markDocument(page)

    await page.getByRole('link', { name: 'Account', exact: true }).click()
    await page.locator('#account-heading').waitFor()
    await page.getByRole('link', { name: 'Edit', exact: true }).click()
    await page.getByRole('heading', { name: 'Edit account' }).waitFor()

    await page.getByLabel('Display name').fill('Ada Lovelace')
    await page.getByLabel('Program').fill('Computer Science')
    await page.getByLabel('Expected graduation').fill('2028-06')

    let submission = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        new URL(request.url()).pathname === routes.main.account.edit.action.href(),
    )
    await page.getByRole('button', { name: 'Save account' }).click()
    await submission
    await page.getByText('Account saved', { exact: true }).waitFor()

    let url = new URL(page.url())
    assert.equal(url.pathname, routes.main.account.index.href())
    assert.equal(url.searchParams.has('saved'), true)
    assert.equal(await page.getByText('Ada Lovelace', { exact: true }).count(), 1)
    await assertDocumentPreserved(page, documentMarker)
  })

  it('follows a frame redirect without reloading the document', async (t) => {
    let server = await createTestServer(router.fetch)
    let page = await t.serve(server)
    await setAuthCookie(page, server.baseUrl)
    await page.goto(routes.main.index.href())
    await waitForNavigationRuntime(page)
    let documentMarker = await markDocument(page)

    await page.getByRole('link', { name: 'Settings', exact: true }).click()
    await page.waitForURL((url) => url.pathname === routes.settings.overview.href())
    await page.getByRole('heading', { name: 'Settings overview' }).waitFor()

    assert.equal(new URL(page.url()).pathname, routes.settings.overview.href())
    await assertDocumentPreserved(page, documentMarker)
  })

  it('reloads the document when a subframe redirects to sign in', async (t) => {
    let server = await createTestServer(router.fetch)
    let page = await t.serve(server)
    await setAuthCookie(page, server.baseUrl)
    await page.goto(routes.settings.overview.href())
    await waitForNavigationRuntime(page)
    let documentMarker = await markDocument(page)
    await page.context().clearCookies()

    await page.getByRole('link', { name: 'Profile', exact: true }).click()
    await page.getByRole('heading', { name: 'Fake login page' }).waitFor()

    assert.equal(new URL(page.url()).pathname, routes.auth.login.index.href())
    await assertDocumentReplaced(page, documentMarker)
  })
})

async function setAuthCookie(page: Page, baseUrl: string): Promise<void> {
  let cookie = new SetCookie(await authCookie.serialize('1'))
  assert.ok(cookie.name)
  assert.ok(cookie.value)

  await page.context().addCookies([
    {
      name: cookie.name,
      value: cookie.value,
      url: baseUrl,
      httpOnly: cookie.httpOnly,
      sameSite: cookie.sameSite,
      secure: cookie.secure,
    },
  ])
}

async function waitForNavigationRuntime(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    let state = window.navigation.currentEntry?.getState()
    return typeof state === 'object' && state != null && '$rmx' in state
  })
}

async function markDocument(page: Page): Promise<string> {
  return page.evaluate(() => {
    let marker = crypto.randomUUID()
    window.__frameNavigationTestDocument = marker
    return marker
  })
}

async function assertDocumentPreserved(page: Page, marker: string): Promise<void> {
  assert.equal(
    await page.evaluate(() => window.__frameNavigationTestDocument),
    marker,
    'expected frame navigation to preserve the current document',
  )
}

async function assertDocumentReplaced(page: Page, marker: string): Promise<void> {
  assert.notEqual(
    await page.evaluate(() => window.__frameNavigationTestDocument),
    marker,
    'expected document navigation to replace the current document',
  )
}
