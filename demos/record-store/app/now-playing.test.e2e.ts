import * as assert from 'remix/assert'
import { createTestServer } from 'remix/node-fetch-server/test'
import { describe, it } from 'remix/test'
import type { Page } from 'playwright'

import { createTestRouter } from '../test/helpers.ts'

declare global {
  interface Window {
    __vtCalls?: number
  }
}

async function waitForAppReady(page: Page) {
  await page.evaluate(async () => {
    let script = document.querySelector<HTMLScriptElement>('script[type="module"][src]')
    if (!script) throw new Error('Missing app entry')
    let { app } = await import(script.src)
    await app.ready()
  })
}

async function assertBarState(page: Page, expected: { text: string; state: 'playing' | 'paused' }) {
  let info = await page.evaluate(() => {
    let bar = document.querySelector<HTMLElement & { __nowPlayingNodeId?: string }>(
      '[data-now-playing-bar]',
    )
    let disc = document.querySelector<HTMLElement>('[data-now-playing-disc]')
    return {
      barCount: document.querySelectorAll('[data-now-playing-bar]').length,
      nodeId: bar?.__nowPlayingNodeId,
      state: bar?.getAttribute('data-state'),
      text: document.querySelector('[data-now-playing-text]')?.textContent?.trim(),
      discPlayState: disc ? getComputedStyle(disc).animationPlayState : null,
      viewTransitionName: bar ? getComputedStyle(bar).viewTransitionName : null,
    }
  })

  assert.equal(info.barCount, 1)
  assert.equal(info.nodeId, 'original-bar')
  assert.equal(info.state, expected.state)
  assert.equal(info.text, expected.text)
  assert.equal(info.discPlayState, expected.state === 'playing' ? 'running' : 'paused')
  assert.equal(info.viewTransitionName, 'now-playing-bar')
}

describe('now playing', () => {
  it('lazy-loads the player, plays with live progress, survives navigation, and manages controls and focus', async (t) => {
    let page = await t.serve(
      await createTestServer((await createTestRouter({ albumIds: [1, 2, 3] })).fetch),
    )

    let lazyRequests: string[] = []
    page.on('request', (request) => {
      let match = /(now-playing-store|now-playing-bar|last-bell-first-kiss-a-1\.mp3)/.exec(
        request.url(),
      )
      if (match) lazyRequests.push(match[1]!)
    })

    await page.addInitScript(() => {
      let nativeStart = document.startViewTransition?.bind(document)
      if (!nativeStart) return
      window.__vtCalls = 0
      Object.defineProperty(document, 'startViewTransition', {
        configurable: true,
        value(update: () => Promise<void>) {
          window.__vtCalls = (window.__vtCalls ?? 0) + 1
          return nativeStart(update)
        },
      })
    })

    await page.goto('/albums/last-bell-first-kiss')
    await waitForAppReady(page)

    // The bar is absent when idle, and the store, bar, and clip are not downloaded on initial load.
    assert.equal(await page.locator('[data-now-playing-bar]').count(), 0)
    assert.deepEqual(lazyRequests, [])

    let previewTitle = 'Call Me Again'
    let barText = `Locker Row Five - ${previewTitle}`
    let playLabel = `Play preview: ${previewTitle} from Last Bell, First Kiss`
    let pauseLabel = `Pause preview: ${previewTitle} from Last Bell, First Kiss`

    // The tracklist has no per-track buttons, and the preview track is not highlighted until it plays.
    let previewRow = page.locator(
      'section[aria-labelledby="tracks-heading"] li[data-preview-track]',
    )
    assert.deepEqual(
      (await previewRow.allTextContents()).map((text) => text.trim()),
      [previewTitle],
    )
    assert.equal(await previewRow.evaluate((row) => getComputedStyle(row).fontWeight), '400')
    assert.equal(await page.locator('section[aria-labelledby="tracks-heading"] button').count(), 0)

    let previewButton = page.locator('main [data-play-album="last-bell-first-kiss"]')
    await previewButton.waitFor({ state: 'visible' })
    assert.equal(await previewButton.getAttribute('aria-label'), playLabel)
    // The button overlays the bottom-right corner of the cover image, above the carousel's dots.
    assert.deepEqual(
      await previewButton.evaluate((button) => {
        let carousel = document
          .querySelector('[aria-label="Record images"]')!
          .getBoundingClientRect()
        let rect = button.getBoundingClientRect()
        let imageBottom = carousel.top + carousel.width
        return {
          nearRight: carousel.right - rect.right >= 0 && carousel.right - rect.right < 16,
          nearImageBottom: imageBottom - rect.bottom >= 0 && imageBottom - rect.bottom < 16,
        }
      }),
      { nearRight: true, nearImageBottom: true },
    )
    assert.equal(await previewButton.getAttribute('title'), `Play preview: ${previewTitle}`)
    let clipResponse = page.waitForResponse((response) =>
      response.url().endsWith('/audio/last-bell-first-kiss-a-1.mp3'),
    )
    await previewButton.click()

    let bar = page.locator('[data-now-playing-bar]')
    await bar.waitFor()
    await clipResponse
    // Firefox on the Linux CI runners decodes the clip but never starts its AudioContext
    // (`resume()` stays pending), so live playback is only checked in the other browsers.
    if (page.context().browser()?.browserType().name() !== 'firefox') {
      // A preview that fails to load closes the player, so tell that apart from one that never
      // starts.
      await page.waitForFunction(() => {
        let progress = document.querySelector<HTMLProgressElement>('[data-now-playing-progress]')
        return progress == null || progress.value > 0
      })
      assert.equal(await bar.count(), 1, 'The player closed before the preview started playing')
    }
    assert.deepEqual([...new Set(lazyRequests)].sort(), [
      'last-bell-first-kiss-a-1.mp3',
      'now-playing-bar',
      'now-playing-store',
    ])

    await page.evaluate(() => {
      let node = document.querySelector<HTMLElement & { __nowPlayingNodeId?: string }>(
        '[data-now-playing-bar]',
      )
      if (!node) throw new Error('Missing bar')
      node.__nowPlayingNodeId = 'original-bar'
    })

    await assertBarState(page, {
      text: barText,
      state: 'playing',
    })
    assert.equal(await previewButton.getAttribute('aria-label'), pauseLabel)
    assert.equal(await previewButton.getAttribute('title'), `Pause preview: ${previewTitle}`)
    // The preview track's row is highlighted while it plays.
    assert.equal(await previewRow.evaluate((row) => getComputedStyle(row).fontWeight), '600')

    // The bar only has play/pause and close controls, in that order.
    assert.deepEqual(
      await bar
        .getByRole('button')
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label'))),
      ['Pause', 'Close player'],
    )

    // Pausing from the bar is reflected on the page, and the page's button resumes.
    await bar.getByRole('button', { name: 'Pause', exact: true }).click()
    await assertBarState(page, { text: barText, state: 'paused' })
    assert.equal(await previewButton.getAttribute('aria-label'), playLabel)
    await previewButton.click()
    await assertBarState(page, { text: barText, state: 'playing' })

    // Navigate to /albums, Back, Forward — the bar stays the same DOM node and keeps playing.
    await page.getByRole('banner').getByRole('link', { name: 'Records', exact: true }).click()
    await page.getByRole('heading', { name: 'Browse Records', exact: true }).waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    await assertBarState(page, {
      text: barText,
      state: 'playing',
    })

    await page.goBack()
    await page
      .getByRole('heading', { level: 1, name: 'Last Bell, First Kiss', exact: true })
      .waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    await assertBarState(page, {
      text: barText,
      state: 'playing',
    })

    await page.goForward()
    await page.getByRole('heading', { name: 'Browse Records', exact: true }).waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    await assertBarState(page, {
      text: barText,
      state: 'playing',
    })

    // Close from a page that doesn't show the album moves focus to <main>.
    await page.getByRole('banner').getByRole('link', { name: 'About', exact: true }).click()
    await page.getByRole('heading', { name: 'About Our Record Store', exact: true }).waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    await bar.getByRole('button', { name: 'Close player', exact: true }).click()
    await bar.waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'MAIN')

    let vtCalls = await page.evaluate(() => window.__vtCalls ?? 0)
    assert.ok(vtCalls >= 4, `Expected at least 4 view transitions, got ${vtCalls}`)
  })

  it('plays a preview from the play icon on a record card', async (t) => {
    let page = await t.serve(
      await createTestServer((await createTestRouter({ albumIds: [1, 2, 3] })).fetch),
    )

    await page.goto('/albums')
    await waitForAppReady(page)

    let cardButton = page.locator(
      '[data-test-slug="last-bell-first-kiss"] [data-play-album="last-bell-first-kiss"]',
    )
    await cardButton.waitFor({ state: 'visible' })
    // The icon overlays the cover's bottom-right corner without sitting inside the cover link.
    let geometry = await cardButton.evaluate((button) => {
      let cover = button.closest('[data-test-slug]')!.querySelector('img')!.getBoundingClientRect()
      let rect = button.getBoundingClientRect()
      return {
        insideCover:
          rect.left >= cover.left &&
          rect.right <= cover.right &&
          rect.top >= cover.top &&
          rect.bottom <= cover.bottom,
        nearCorner: cover.right - rect.right < 16 && cover.bottom - rect.bottom < 16,
        insideLink: button.closest('a') != null,
      }
    })
    assert.deepEqual(geometry, { insideCover: true, nearCorner: true, insideLink: false })

    assert.equal(
      await cardButton.getAttribute('aria-label'),
      'Play preview: Call Me Again from Last Bell, First Kiss',
    )
    await cardButton.click()

    let bar = page.locator('[data-now-playing-bar]')
    await bar.waitFor()
    await page.waitForFunction(
      () =>
        document.querySelector('[data-now-playing-bar]')?.getAttribute('data-state') ===
          'playing' &&
        document.querySelector('[data-now-playing-text]')?.textContent?.trim() ===
          'Locker Row Five - Call Me Again',
    )
    assert.equal(await page.url().endsWith('/albums'), true)
    assert.equal(
      await cardButton.getAttribute('aria-label'),
      'Pause preview: Call Me Again from Last Bell, First Kiss',
    )

    // Another record's icon switches the preview.
    await page.locator('[data-play-album="shred-till-dawn"]').click()
    await page.waitForFunction(
      () =>
        document.querySelector('[data-now-playing-text]')?.textContent?.trim() ===
        'Axe Master Krush - Blown Fuse',
    )
    assert.equal(
      await cardButton.getAttribute('aria-label'),
      'Play preview: Call Me Again from Last Bell, First Kiss',
    )

    // Closing returns focus to the playing record's icon.
    await bar.getByRole('button', { name: 'Close player', exact: true }).click()
    await bar.waitFor({ state: 'detached' })
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-play-album')),
      'shred-till-dawn',
    )
  })

  it('drops down under the header clear of the content, stays in view when scrolled, spans narrow screens, and shows on the login page', async (t) => {
    let page = await t.serve(
      await createTestServer((await createTestRouter({ albumIds: [1, 2, 3] })).fetch),
    )

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/albums')
    await waitForAppReady(page)

    let cardButton = page.locator('[data-play-album="last-bell-first-kiss"]')
    await cardButton.waitFor({ state: 'visible' })
    await cardButton.click()

    let bar = page.locator('[data-now-playing-bar]')
    await bar.waitFor()
    // The opening animation runs on the bar's outer wrapper.
    await bar.evaluate((el) =>
      Promise.all(el.parentElement!.parentElement!.getAnimations().map((a) => a.finished)),
    )

    function measure() {
      return page.evaluate(() => {
        let rect = document.querySelector('[data-now-playing-bar]')!.getBoundingClientRect()
        let pageWidth = document.documentElement.clientWidth
        return {
          top: Math.round(rect.top),
          left: Math.round(rect.left),
          width: Math.round(rect.width),
          pageWidth,
          centerOffset: Math.round(Math.abs((rect.left + rect.right) / 2 - pageWidth / 2)),
          headerBottom: Math.round(
            document.querySelector('header')!.getBoundingClientRect().bottom,
          ),
          mainTop: Math.round(document.querySelector('main')!.getBoundingClientRect().top),
          contentTop: Math.round(
            document.querySelector('main > div > *')!.getBoundingClientRect().top,
          ),
          bottom: Math.round(rect.bottom),
        }
      })
    }

    // Wide screens: centered directly under the header, only as wide as its content, over the
    // page's top padding instead of pushing the page down or covering its content.
    let wide = await measure()
    assert.equal(wide.top, wide.headerBottom)
    assert.ok(wide.centerOffset <= 1, `Expected a centered bar, got offset ${wide.centerOffset}`)
    assert.ok(wide.width < 600, `Expected a compact bar, got width ${wide.width}`)
    assert.equal(wide.mainTop, wide.headerBottom)
    assert.ok(
      wide.contentTop >= wide.bottom,
      `Expected content below the bar's bottom at ${wide.bottom}, got ${wide.contentTop}`,
    )

    // Once the header scrolls away the bar sticks to the top of the window.
    await page.evaluate(() => window.scrollTo(0, 400))
    assert.equal((await measure()).top, 0)
    await page.evaluate(() => window.scrollTo(0, 0))

    // Narrow screens: full width, still clear of the content.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForFunction(() => {
      let rect = document.querySelector('[data-now-playing-bar]')!.getBoundingClientRect()
      return rect.left === 0 && rect.width === document.documentElement.clientWidth
    })
    let narrow = await measure()
    assert.ok(
      narrow.contentTop >= narrow.bottom,
      `Expected content below the bar's bottom at ${narrow.bottom}, got ${narrow.contentTop}`,
    )

    // Pages without the store header, such as login, show the bar at the top of the page.
    await page.getByRole('banner').getByRole('link', { name: 'Login', exact: true }).click()
    await page.getByRole('heading', { name: 'Login', exact: true }).waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    await bar.waitFor()
    await bar.evaluate((el) =>
      Promise.all(el.parentElement!.parentElement!.getAnimations().map((a) => a.finished)),
    )
    let login = await page.evaluate(() => {
      let rect = document.querySelector('[data-now-playing-bar]')!.getBoundingClientRect()
      return {
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        cardTop: Math.round(document.querySelector('.card')!.getBoundingClientRect().top),
      }
    })
    assert.equal(login.top, 0)
    assert.ok(
      login.cardTop >= login.bottom,
      `Expected the card below the bar, got ${login.cardTop}`,
    )
    assert.equal(await bar.getAttribute('data-state'), 'playing')
    await bar.getByRole('button', { name: 'Pause', exact: true }).click()
    assert.equal(await bar.getAttribute('data-state'), 'paused')
  })
})
