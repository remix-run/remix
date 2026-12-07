import * as assert from 'remix/assert'
import { eq } from 'remix/data-table'
import { createTestServer } from 'remix/node-fetch-server/test'
import { describe, it } from 'remix/test'
import type { Page } from 'playwright'

import { albumTracks } from './data/schema.ts'
import { db } from './db.ts'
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
  expected: { track: string; albumText: string; state: 'playing' | 'paused' },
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
      albumText: document.querySelector('[data-now-playing-album]')?.textContent?.trim(),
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
  assert.equal(info.albumText, expected.albumText)
  assert.equal(info.discPlayState, expected.state === 'playing' ? 'running' : 'paused')
  assert.equal(info.spacerAfterFooter, true)
  assert.equal(info.spacerParentTag, 'BODY')
  assert.equal(info.viewTransitionName, 'now-playing-dock')
}

describe('now playing', () => {
  it('lazy-loads synth, plays with live progress, survives navigation, and manages controls and focus', async (t) => {
    let page = await t.serve(
      await createTestServer((await createTestRouter({ albumIds: [1, 2, 3] })).fetch),
    )

    let lazyRequests: string[] = []
    page.on('request', (request) => {
      let match = /(record-synth|now-playing-store|now-playing-dock)\b/.exec(request.url())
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

    await page.goto('/albums/overpass-stereo')
    await waitForAppReady(page)

    // Dock is hidden when idle, and the store, dock, and synth are not downloaded on initial load.
    assert.equal(await page.locator('[data-now-playing-dock]').count(), 0)
    assert.deepEqual(lazyRequests, [])

    let tracks = await page
      .locator('section[aria-labelledby="tracks-heading"] li')
      .allTextContents()
    let track1Title = tracks[0]!.trim()
    let track2Title = tracks[1]!.trim()
    let track3Title = tracks[2]!.trim()
    let expectedAlbumText = 'Overpass Stereo · Mile Marker Club'

    let track1Button = page.locator('[data-play-track="A-1"]')
    await track1Button.waitFor({ state: 'visible' })
    await track1Button.click()

    let dock = page.locator('[data-now-playing-dock]')
    await dock.waitFor()
    await page.waitForFunction(() => {
      let progress = document.querySelector<HTMLProgressElement>('[data-now-playing-progress]')
      let time = document.querySelector('[data-now-playing-time]')?.textContent?.trim()
      let bars = [...document.querySelectorAll('[data-meter-bar]')]
      let hasActiveBar = bars.some((bar) => Number(bar.getAttribute('data-level')) > 0)
      return (
        progress != null && progress.value > 0 && time != null && time !== '0:00' && hasActiveBar
      )
    })
    assert.deepEqual([...new Set(lazyRequests)].sort(), [
      'now-playing-dock',
      'now-playing-store',
      'record-synth',
    ])

    await page.evaluate(() => {
      let node = document.querySelector<HTMLElement & { __nowPlayingNodeId?: string }>(
        '[data-now-playing-dock]',
      )
      if (!node) throw new Error('Missing dock')
      node.__nowPlayingNodeId = 'original-dock'
    })

    await assertDockState(page, {
      track: track1Title,
      albumText: expectedAlbumText,
      state: 'playing',
    })
    // Only the playing track's row is highlighted, via `li:has([data-playing])`.
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll('li:has([data-playing])')].map((li) =>
          li.querySelector('[data-play-track]')?.getAttribute('data-play-track'),
        ),
      ),
      ['A-1'],
    )
    assert.equal(await track1Button.getAttribute('aria-pressed'), null)
    assert.equal(
      await track1Button.getAttribute('aria-label'),
      `Pause Side A, track 1: ${track1Title}`,
    )

    // Dock Next and Prev buttons advance and rewind tracks.
    await dock.getByRole('button', { name: 'Next track', exact: true }).click()
    await assertDockState(page, {
      track: track2Title,
      albumText: expectedAlbumText,
      state: 'playing',
    })

    await dock.getByRole('button', { name: 'Previous track', exact: true }).click()
    await assertDockState(page, {
      track: track1Title,
      albumText: expectedAlbumText,
      state: 'playing',
    })

    // Click track 3's play button.
    let track3Button = page.locator('[data-play-track="A-3"]')
    assert.equal(
      await track3Button.getAttribute('aria-label'),
      `Play Side A, track 3: ${track3Title}`,
    )
    await track3Button.click()

    await assertDockState(page, {
      track: track3Title,
      albumText: expectedAlbumText,
      state: 'playing',
    })
    assert.equal(await track3Button.getAttribute('aria-pressed'), null)
    assert.equal(
      await track3Button.getAttribute('aria-label'),
      `Pause Side A, track 3: ${track3Title}`,
    )
    assert.equal(
      await track1Button.getAttribute('aria-label'),
      `Play Side A, track 1: ${track1Title}`,
    )

    // Navigate to /albums, Back, Forward, Back — dock stays the same DOM node and keeps playing.
    await page.getByRole('banner').getByRole('link', { name: 'Records', exact: true }).click()
    await page.getByRole('heading', { name: 'Browse Records', exact: true }).waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    await assertDockState(page, {
      track: track3Title,
      albumText: expectedAlbumText,
      state: 'playing',
    })

    await page.goBack()
    await page.getByRole('heading', { level: 1, name: 'Overpass Stereo', exact: true }).waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    await assertDockState(page, {
      track: track3Title,
      albumText: expectedAlbumText,
      state: 'playing',
    })

    await page.goForward()
    await page.getByRole('heading', { name: 'Browse Records', exact: true }).waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)
    await assertDockState(page, {
      track: track3Title,
      albumText: expectedAlbumText,
      state: 'playing',
    })

    // Close from /albums (no track buttons on page) moves focus to <main>.
    await dock.getByRole('button', { name: 'Close player', exact: true }).click()
    await dock.waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'MAIN')

    // Return to the record page, play again, pause from dock, then close and check focus returns to the track's button.
    await page.goBack()
    await page.getByRole('heading', { level: 1, name: 'Overpass Stereo', exact: true }).waitFor()
    await page.evaluate(async () => window.navigation?.transition?.finished)

    await track1Button.click()
    await dock.waitFor()
    await page.evaluate(() => {
      let node = document.querySelector<HTMLElement & { __nowPlayingNodeId?: string }>(
        '[data-now-playing-dock]',
      )
      if (!node) throw new Error('Missing dock')
      node.__nowPlayingNodeId = 'original-dock'
    })

    await dock.getByRole('button', { name: 'Pause', exact: true }).click()
    await assertDockState(page, {
      track: track1Title,
      albumText: expectedAlbumText,
      state: 'paused',
    })
    assert.equal(
      await track1Button.getAttribute('aria-label'),
      `Play Side A, track 1: ${track1Title}`,
    )

    await dock.getByRole('button', { name: 'Close player', exact: true }).click()
    await dock.waitFor({ state: 'detached' })
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-play-track')),
      'A-1',
    )

    let vtCalls = await page.evaluate(() => window.__vtCalls ?? 0)
    assert.ok(vtCalls >= 4, `Expected at least 4 view transitions, got ${vtCalls}`)
  })

  it('hides play buttons for albums with no tracks', async (t) => {
    let router = await createTestRouter({ albumIds: [1, 2, 3] })
    await db.deleteMany(albumTracks, { where: eq('album_id', 1) })
    let page = await t.serve(await createTestServer(router.fetch))

    await page.goto('/albums/overpass-stereo')
    await waitForAppReady(page)

    assert.equal(await page.locator('[data-play-track]').count(), 0)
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

    await page.goto('/albums/overpass-stereo')
    await waitForAppReady(page)

    let track1Button = page.locator('[data-play-track="A-1"]')
    await track1Button.waitFor({ state: 'visible' })
    await track1Button.click()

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

    // Drag far past the top-left viewport edge and assert clamping to the 16px margin.
    let handleBox2 = (await handle.boundingBox())!
    await page.mouse.move(handleBox2.x + handleBox2.width / 2, handleBox2.y + handleBox2.height / 2)
    await page.mouse.down()
    await page.mouse.move(-500, -500, { steps: 5 })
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
    assert.ok(Math.abs(afterNavBox.x - clampedBox.x) <= 2)
    assert.ok(Math.abs(afterNavBox.y - clampedBox.y) <= 2)

    // Position persists across a full page reload via localStorage.
    await page.goto('/albums/overpass-stereo')
    await waitForAppReady(page)
    await track1Button.waitFor({ state: 'visible' })
    await track1Button.click()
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
