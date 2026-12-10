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

async function assertDockState(
  page: Page,
  expected: { track: string; state: 'playing' | 'paused' },
) {
  let info = await page.evaluate(() => {
    let dock = document.querySelector<HTMLElement & { __nowPlayingNodeId?: string }>(
      '[data-now-playing-dock]',
    )
    let disc = document.querySelector<HTMLElement>('[data-now-playing-disc]')
    let spacer = document.querySelector<HTMLElement>('[data-now-playing-spacer]')
    let footer = document.querySelector('footer')
    return {
      dockCount: document.querySelectorAll('[data-now-playing-dock]').length,
      nodeId: dock?.__nowPlayingNodeId,
      state: dock?.getAttribute('data-state'),
      track: document.querySelector('[data-now-playing-track]')?.textContent?.trim(),
      discPlayState: disc ? getComputedStyle(disc).animationPlayState : null,
      spacerAfterFooter:
        footer != null &&
        spacer != null &&
        Boolean(footer.compareDocumentPosition(spacer) & Node.DOCUMENT_POSITION_FOLLOWING),
      spacerParentTag: spacer?.parentElement?.tagName,
      viewTransitionName: dock ? getComputedStyle(dock).viewTransitionName : null,
    }
  })

  assert.equal(info.dockCount, 1)
  assert.equal(info.nodeId, 'original-dock')
  assert.equal(info.state, expected.state)
  assert.equal(info.track, expected.track)
  assert.equal(info.discPlayState, expected.state === 'playing' ? 'running' : 'paused')
  assert.equal(info.spacerAfterFooter, true)
  assert.equal(info.spacerParentTag, 'BODY')
  assert.equal(info.viewTransitionName, 'now-playing-dock')
}

describe('now playing', () => {
  it('lazy-loads the player, plays with live progress, survives navigation, and manages controls and focus', async (t) => {
    let page = await t.serve(
      await createTestServer((await createTestRouter({ albumIds: [1, 2, 3] })).fetch),
    )

    let lazyRequests: string[] = []
    page.on('request', (request) => {
      let match = /(now-playing-store|now-playing-dock|last-bell-first-kiss-a-1\.mp3)/.exec(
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

    // Dock is hidden when idle, and the store, dock, and clip are not downloaded on initial load.
    assert.equal(await page.locator('[data-now-playing-dock]').count(), 0)
    assert.deepEqual(lazyRequests, [])

    let previewTitle = 'Call Me Again'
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
    assert.equal(await previewButton.getAttribute('title'), `Play preview: ${previewTitle}`)
    await previewButton.click()

    let dock = page.locator('[data-now-playing-dock]')
    await dock.waitFor()
    // A preview that fails to load closes the player, so tell that apart from one that never starts.
    // TEMPORARY CI DIAGNOSTIC: report why playback does not progress in Firefox on Linux.
    try {
      await page.waitForFunction(
        () => {
          let progress = document.querySelector<HTMLProgressElement>('[data-now-playing-progress]')
          return progress == null || progress.value > 0
        },
        undefined,
        { timeout: 10_000 },
      )
    } catch {
      let probe = await page.evaluate(async () => {
        let after = (ms: number, value: string) =>
          new Promise<string>((resolve) => setTimeout(() => resolve(value), ms))
        let entry = performance
          .getEntriesByType('resource')
          .find((resource) => resource.name.includes('now-playing-store'))
        let { nowPlayingStore: store } = await import(entry!.name)
        let context = new AudioContext()
        let stateAtCreation = context.state
        let resume = await Promise.race([
          context.resume().then(() => 'resolved'),
          after(2000, 'pending after 2s'),
        ])
        let decode = await Promise.race([
          fetch('/audio/last-bell-first-kiss-a-1.mp3')
            .then((response) => response.arrayBuffer())
            .then((bytes) => context.decodeAudioData(bytes))
            .then(
              (buffer) => `decoded ${buffer.duration}s`,
              (error) => `rejected: ${error}`,
            ),
          after(8000, 'pending after 8s'),
        ])
        return {
          storeStatus: store.status,
          storeElapsed: store.elapsed,
          storeDuration: store.duration,
          stateAtCreation,
          resume,
          stateAfterResume: context.state,
          probeCurrentTime: context.currentTime,
          decode,
          userAgent: navigator.userAgent,
        }
      })
      throw new Error(`Playback did not progress: ${JSON.stringify(probe)}`)
    }
    assert.equal(await dock.count(), 1, 'The player closed before the preview started playing')
    await page.waitForFunction(
      () => document.querySelector('[data-now-playing-time]')?.textContent?.trim() !== '0:00',
    )
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[data-meter-bar]')].some(
        (bar) => Number(bar.getAttribute('data-level')) > 0,
      ),
    )
    assert.deepEqual([...new Set(lazyRequests)].sort(), [
      'last-bell-first-kiss-a-1.mp3',
      'now-playing-dock',
      'now-playing-store',
    ])

    await page.evaluate(() => {
      let node = document.querySelector<HTMLElement & { __nowPlayingNodeId?: string }>(
        '[data-now-playing-dock]',
      )
      if (!node) throw new Error('Missing dock')
      node.__nowPlayingNodeId = 'original-dock'
    })

    await assertDockState(page, {
      track: previewTitle,
      state: 'playing',
    })
    assert.equal(await previewButton.getAttribute('aria-label'), pauseLabel)
    assert.equal(await previewButton.getAttribute('title'), `Pause preview: ${previewTitle}`)
    // The preview track's row is highlighted while it plays.
    assert.equal(await previewRow.evaluate((row) => getComputedStyle(row).fontWeight), '600')

    // The dock only has play/pause and close controls.
    assert.deepEqual(
      await dock
        .getByRole('button')
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label'))),
      ['Move player', 'Close player', 'Pause'],
    )

    // Pausing from the dock is reflected on the page, and the page's button resumes.
    await dock.getByRole('button', { name: 'Pause', exact: true }).click()
    await assertDockState(page, { track: previewTitle, state: 'paused' })
    assert.equal(await previewButton.getAttribute('aria-label'), playLabel)
    await previewButton.click()
    await assertDockState(page, { track: previewTitle, state: 'playing' })

    // Navigate to /albums, Back, Forward — dock stays the same DOM node and keeps playing.
    await page.getByRole('banner').getByRole('link', { name: 'Records', exact: true }).click()
    await page.getByRole('heading', { name: 'Browse Records', exact: true }).waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    await assertDockState(page, {
      track: previewTitle,
      state: 'playing',
    })

    await page.goBack()
    await page
      .getByRole('heading', { level: 1, name: 'Last Bell, First Kiss', exact: true })
      .waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    await assertDockState(page, {
      track: previewTitle,
      state: 'playing',
    })

    await page.goForward()
    await page.getByRole('heading', { name: 'Browse Records', exact: true }).waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    await assertDockState(page, {
      track: previewTitle,
      state: 'playing',
    })

    // Close from a page that doesn't show the album moves focus to <main>.
    await page.getByRole('banner').getByRole('link', { name: 'About', exact: true }).click()
    await page.getByRole('heading', { name: 'About Our Record Store', exact: true }).waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    await dock.getByRole('button', { name: 'Close player', exact: true }).click()
    await dock.waitFor({ state: 'detached' })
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

    let dock = page.locator('[data-now-playing-dock]')
    await dock.waitFor()
    await page.waitForFunction(
      () =>
        document.querySelector('[data-now-playing-dock]')?.getAttribute('data-state') ===
          'playing' &&
        document.querySelector('[data-now-playing-track]')?.textContent?.trim() === 'Call Me Again',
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
        document.querySelector('[data-now-playing-track]')?.textContent?.trim() === 'Blown Fuse',
    )
    assert.equal(
      await cardButton.getAttribute('aria-label'),
      'Play preview: Call Me Again from Last Bell, First Kiss',
    )

    // Closing returns focus to the playing record's icon.
    await dock.getByRole('button', { name: 'Close player', exact: true }).click()
    await dock.waitFor({ state: 'detached' })
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-play-album')),
      'shred-till-dawn',
    )
  })

  it('drags with mouse and keyboard, clamps to viewport, persists in localStorage, and ignores offset on narrow screens', async (t) => {
    let page = await t.serve(
      await createTestServer((await createTestRouter({ albumIds: [1, 2, 3] })).fetch),
    )

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.addInitScript(() => {
      let violations: string[] = []
      Reflect.set(window, '__cspViolations', violations)
      document.addEventListener('securitypolicyviolation', (event) => {
        violations.push(`${event.violatedDirective}:${event.blockedURI}`)
      })
    })

    await page.goto('/albums/last-bell-first-kiss')
    await waitForAppReady(page)

    let previewButton = page.locator('main [data-play-album="last-bell-first-kiss"]')
    await previewButton.waitFor({ state: 'visible' })
    await previewButton.click()

    let dock = page.locator('[data-now-playing-dock]')
    await dock.waitFor()
    await dock.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    let handle = page.locator('[data-now-playing-handle]')

    // Record default bottom-right bounding box.
    let initialBox = (await dock.boundingBox())!
    assert.ok(initialBox.x > 800)
    assert.ok(initialBox.y > 500)

    // Drag with pointer from handle toward middle-left.
    let handleBox = (await handle.boundingBox())!
    let startX = handleBox.x + handleBox.width / 2
    let startY = handleBox.y + handleBox.height / 2
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX - 400, startY - 300, { steps: 5 })
    await page.mouse.up()

    let movedBox = (await dock.boundingBox())!
    assert.ok(movedBox.x < initialBox.x - 300, `Expected dock to move left, got ${movedBox.x}`)
    assert.ok(movedBox.y < initialBox.y - 200, `Expected dock to move up, got ${movedBox.y}`)

    // Drag the handle into the top-left corner, which asks for a position past both edges, and
    // assert clamping to the 16px margin. The pointer stays inside the viewport because Firefox
    // drops a release outside it, which would leave the drag active.
    let handleBox2 = (await handle.boundingBox())!
    await page.mouse.move(handleBox2.x + handleBox2.width / 2, handleBox2.y + handleBox2.height / 2)
    await page.mouse.down()
    await page.mouse.move(0, 0, { steps: 5 })
    await page.mouse.up()

    let clampedBox = (await dock.boundingBox())!
    assert.ok(
      clampedBox.x >= 15 && clampedBox.x <= 18,
      `Expected clamped x near 16, got ${clampedBox.x}`,
    )
    assert.ok(
      clampedBox.y >= 15 && clampedBox.y <= 18,
      `Expected clamped y near 16, got ${clampedBox.y}`,
    )

    // Position persists across client navigation.
    await page.getByRole('banner').getByRole('link', { name: 'Records', exact: true }).click()
    await page.getByRole('heading', { name: 'Browse Records', exact: true }).waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    let afterNavBox = (await dock.boundingBox())!
    assert.ok(
      Math.abs(afterNavBox.x - clampedBox.x) <= 2,
      `Expected x near ${clampedBox.x} after navigation, got ${afterNavBox.x}`,
    )
    assert.ok(
      Math.abs(afterNavBox.y - clampedBox.y) <= 2,
      `Expected y near ${clampedBox.y} after navigation, got ${afterNavBox.y}`,
    )

    // Position persists across a full page reload via localStorage.
    await page.goto('/albums/last-bell-first-kiss')
    await waitForAppReady(page)
    await previewButton.waitFor({ state: 'visible' })
    await previewButton.click()
    await dock.waitFor()
    await dock.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    let afterReloadBox = (await dock.boundingBox())!
    assert.ok(Math.abs(afterReloadBox.x - clampedBox.x) <= 2)
    assert.ok(Math.abs(afterReloadBox.y - clampedBox.y) <= 2)

    // Keyboard: Home resets to default, ArrowLeft/ArrowUp move by 16px, Home resets again.
    await handle.focus()
    await page.keyboard.press('Home')
    let resetBox = (await dock.boundingBox())!
    assert.ok(Math.abs(resetBox.x - initialBox.x) <= 2)
    assert.ok(Math.abs(resetBox.y - initialBox.y) <= 2)

    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowUp')
    let nudgedBox = (await dock.boundingBox())!
    assert.ok(Math.abs(nudgedBox.x - (resetBox.x - 16)) <= 2)
    assert.ok(Math.abs(nudgedBox.y - (resetBox.y - 16)) <= 2)

    await page.keyboard.press('Home')
    let resetAgainBox = (await dock.boundingBox())!
    assert.ok(Math.abs(resetAgainBox.x - initialBox.x) <= 2)
    assert.ok(Math.abs(resetAgainBox.y - initialBox.y) <= 2)

    // Move away from default so localStorage has a saved offset, then switch to narrow viewport.
    await page.keyboard.press('Shift+ArrowLeft')
    await page.keyboard.press('Shift+ArrowUp')
    let shiftedBox = (await dock.boundingBox())!
    assert.ok(shiftedBox.x < initialBox.x - 50)

    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForFunction(() => {
      let el = document.querySelector<HTMLElement>('[data-now-playing-dock]')
      if (!el) return false
      let rect = el.getBoundingClientRect()
      return Math.abs(rect.left - 16) <= 2 && Math.abs(rect.width - 358) <= 2
    })
    let narrowBox = (await dock.boundingBox())!
    assert.ok(Math.abs(narrowBox.x - 16) <= 2)
    assert.ok(Math.abs(narrowBox.width - 358) <= 2)
    assert.ok(narrowBox.y > 600, `Expected narrow dock at bottom, got y=${narrowBox.y}`)

    // Confirm zero CSP violations throughout dragging and keyboard moves.
    let violations = await page.evaluate(() => Reflect.get(window, '__cspViolations') as string[])
    assert.deepEqual(violations, [])
  })
})
