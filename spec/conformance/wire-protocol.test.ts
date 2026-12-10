import * as process from 'node:process'
import type { Page } from 'playwright/test'
import { expect, test } from 'playwright/test'

interface RecordedRequest {
  path: string
  headers: Record<string, string>
}

interface ObservedPrefetchLink {
  pathname: string
  as: string
  crossOrigin: string | null
}

interface ObservedPreloadLink {
  pathname: string
  nonce: string
}

interface ConformanceWindow extends Window {
  __rmx?: {
    bootId: string
    errors: string[]
    ready: Promise<void>
  }
  __seenPrefetches?: ObservedPrefetchLink[]
  __seenPreloads?: ObservedPreloadLink[]
  __xss?: unknown
}

const rawBaseUrl = (process.env.BASE_URL ?? '').replace(/\/+$/, '')

function getBaseUrl(): string {
  if (!rawBaseUrl) {
    throw new Error(
      'BASE_URL must be set to run the Remix Wire Protocol v1 conformance suite (e.g. BASE_URL=http://127.0.0.1:3000).',
    )
  }
  return rawBaseUrl
}

async function postControl(pathname: string): Promise<void> {
  let url = `${getBaseUrl()}${pathname}`
  let res = await fetch(url, { method: 'POST' })
  expect(res.ok, `POST ${url} failed with HTTP ${res.status}`).toBe(true)
}

async function getRecordedRequests(): Promise<RecordedRequest[]> {
  let url = `${getBaseUrl()}/__requests`
  let res = await fetch(url)
  expect(res.ok, `GET ${url} failed with HTTP ${res.status}`).toBe(true)
  return (await res.json()) as RecordedRequest[]
}

async function waitForRuntime(page: Page): Promise<string> {
  let handle = await page.waitForFunction(() => (window as ConformanceWindow).__rmx?.bootId)
  let bootId = await handle.jsonValue()
  if (!bootId) throw new Error('window.__rmx.bootId was not populated')
  return bootId
}

async function waitForReady(page: Page): Promise<string> {
  let bootId = await waitForRuntime(page)
  await page.evaluate(() => (window as ConformanceWindow).__rmx!.ready)
  return bootId
}

async function getErrorCount(page: Page): Promise<number> {
  return await page.evaluate(() => (window as ConformanceWindow).__rmx?.errors.length ?? 0)
}

async function assertNoFlushComments(page: Page): Promise<void> {
  let hasFlushComment = await page.evaluate(() => {
    let walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_COMMENT)
    while (walker.nextNode()) {
      if (walker.currentNode.nodeValue?.includes('rmx:flush')) return true
    }
    return false
  })
  expect(hasFlushComment).toBe(false)
}

test.describe('Remix Wire Protocol v1 Conformance', () => {
  test.beforeAll(() => {
    getBaseUrl()
  })

  test.beforeEach(async () => {
    await postControl('/__reset')
  })

  test.describe('HTTP Transport, Headers & Status Codes (§3)', () => {
    test('1. Top-frame soft navigation sends Remix headers without Remix-Target, strips wire hash while keeping URL hash, diffs head/body, and reloads on data-rmx-document and Remix-Version skew', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/nav-a`)
      let bootIdA = await waitForRuntime(page)

      // Link includes #section-2; wire request strips hash while browser URL preserves it
      await page.locator('#to-b-hash').click()
      await expect(page.locator('[data-page="b"]')).toBeVisible()
      await expect(page).toHaveTitle('Page B')
      await expect(page).toHaveURL(`${baseUrl}/nav-b#section-2`)
      expect(await waitForRuntime(page)).toBe(bootIdA)

      // Stylesheet in <head> was diffed in
      await expect(page.locator('head link[href="/assets/extra.css"]')).toHaveCount(1)

      // Verify wire request headers: Remix-Target omitted on top-frame requests
      let reqs = await getRecordedRequests()
      let navReq = reqs.find((r) => r.path === '/nav-b')
      expect(navReq).toBeDefined()
      expect(navReq?.headers['accept']).toBe('text/html')
      expect(navReq?.headers['remix-version']).toBe('1')
      expect(navReq?.headers['remix-frame']).toBe('true')
      expect(navReq?.headers['remix-target']).toBeUndefined()
      expect(navReq?.headers['remix-prefetch']).toBeUndefined()

      // Navigate softly back to A: stale Page B stylesheet removed without full reload
      await page.locator('#to-a').click()
      await expect(page.locator('[data-page="a"]')).toBeVisible()
      await expect(page.locator('head link[href="/assets/extra.css"]')).toHaveCount(0)
      expect(await waitForRuntime(page)).toBe(bootIdA)

      // data-rmx-document opt-out triggers full browser document load
      await page.locator('#to-hard').click()
      await expect(page).toHaveURL(`${baseUrl}/nav-b?hard=1`)
      expect(await waitForRuntime(page)).not.toBe(bootIdA)

      // Incompatible Remix-Version: 2 aborts soft commit and triggers full document load
      await page.goto(`${baseUrl}/nav-a`)
      let bootIdSkew = await waitForRuntime(page)
      await page.locator('#to-skew').click()
      await expect(page.locator('[data-v2]')).toHaveText('V2 Page')
      await expect(page).toHaveURL(`${baseUrl}/version-skew`)
      let postSkewBootId = await page.evaluate(() => (window as ConformanceWindow).__rmx?.bootId)
      expect(postSkewBootId).not.toBe(bootIdSkew)
      let skewReqs = (await getRecordedRequests()).filter((r) => r.path === '/version-skew')
      expect(skewReqs.some((r) => r.headers['remix-frame'] === 'true')).toBe(true)
      expect(skewReqs.some((r) => r.headers['remix-frame'] === undefined)).toBe(true)
    })

    test('2. Targeted forms update named frames via 303 without disturbing top-frame state, honor _top and Remix-Document breakouts, and respect form data-rmx-document opt-out', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/forms`)
      let bootId = await waitForReady(page)

      // Mutate top-level counter to prove targeted form submission preserves top frame state
      await page.locator('#top-counter [data-action="inc"]').click()
      await expect(page.locator('#top-counter [data-value]')).toHaveText('2')

      // Submit targeted form -> 303 -> /frames/notes
      await page.locator('#note-input').fill('Wire protocol note')
      await page.locator('#note-submit').click()
      await expect(page.locator('#notes-list')).toContainText('Wire protocol note')
      await expect(page.locator('#top-counter [data-value]')).toHaveText('2')
      await expect(page).toHaveURL(`${baseUrl}/forms`)
      expect(await waitForRuntime(page)).toBe(bootId)

      let reqs = await getRecordedRequests()
      let postReq = reqs.find((r) => r.path === '/forms/notes')
      expect(postReq?.headers['remix-version']).toBe('1')
      expect(postReq?.headers['remix-frame']).toBe('true')
      expect(postReq?.headers['remix-target']).toBe('notes')
      expect(postReq?.headers['content-type']).toContain('application/x-www-form-urlencoded')

      // Soft breakout via Remix-Target: _top (no full reload, URL updates to /login?soft=1)
      await page.locator('#expired-soft-btn').click()
      await expect(page.locator('[data-login-page]')).toBeVisible()
      await expect(page).toHaveURL(`${baseUrl}/login?soft=1`)
      expect(await waitForRuntime(page)).toBe(bootId)

      // Hard breakout via Remix-Document: true (full reload to /login)
      await page.goto(`${baseUrl}/forms`)
      let bootId2 = await waitForRuntime(page)
      await page.locator('#expired-hard-btn').click()
      await expect(page.locator('[data-login-page]')).toBeVisible()
      await expect(page).toHaveURL(`${baseUrl}/login`)
      expect(await waitForRuntime(page)).not.toBe(bootId2)

      // <form data-rmx-document> bypasses interception and performs full browser submit
      await page.goto(`${baseUrl}/forms`)
      let bootId3 = await waitForRuntime(page)
      await page.locator('#hard-form-btn').click()
      await expect(page.locator('[data-page="b"]')).toBeVisible()
      await expect(page).toHaveURL(`${baseUrl}/nav-b?from=hard-form`)
      expect(await waitForRuntime(page)).not.toBe(bootId3)
    })

    test('3. Empty 200 clears frame, 422 and 404 HTML render, 500 and JSON fail cleanly, and GET, multipart/form-data, and text/plain forms encode properly', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/forms-extra`)
      let bootId = await waitForRuntime(page)

      // 422 HTML renders into target frame
      await page.locator('#btn-422').click()
      await expect(page.locator('#val-content')).toHaveText('Invalid email address')
      await expect(page.locator('#val-content')).toHaveAttribute('data-validation-error', '')
      expect(await getErrorCount(page)).toBe(0)

      // 404 HTML renders into target frame
      await page.locator('#btn-404').click()
      await expect(page.locator('#val-content')).toHaveText('Frame Not Found')
      await expect(page.locator('#val-content')).toHaveAttribute('data-not-found', '')
      expect(await getErrorCount(page)).toBe(0)

      // 500 fails cleanly: DOM preserved and error reported
      let errsBefore500 = await getErrorCount(page)
      await page.locator('#btn-500').click()
      await expect.poll(() => getErrorCount(page)).toBe(errsBefore500 + 1)
      await expect(page.locator('#val-content')).toHaveText('Frame Not Found')

      // Non-HTML 200 (application/json) fails cleanly: DOM preserved and error reported
      let errsBeforeJson = await getErrorCount(page)
      await page.locator('#btn-json').click()
      await expect.poll(() => getErrorCount(page)).toBe(errsBeforeJson + 1)
      await expect(page.locator('#val-content')).toHaveText('Frame Not Found')

      // Empty 200 text/html clears the target frame without error or full reload
      let errsBeforeEmpty = await getErrorCount(page)
      await page.locator('#btn-empty').click()
      await expect(page.locator('#val-content')).toHaveCount(0)
      expect(await getErrorCount(page)).toBe(errsBeforeEmpty)
      expect(await waitForRuntime(page)).toBe(bootId)

      // GET form serializes query params into target frame
      await page.locator('#search-q').fill('remix wire')
      await page.locator('#btn-get').click()
      await expect(page.locator('#search-result')).toHaveText('Query: remix wire')

      // multipart/form-data form sends multipart body
      await page.locator('#mp-title').fill('Hello Multipart')
      await page.locator('#btn-mp').click()
      await expect(page.locator('#mp-result')).toHaveAttribute('data-is-multipart', 'true')
      await expect(page.locator('#mp-result')).toHaveText('Multipart: Hello Multipart')

      // text/plain form sends Content-Type: text/plain with CRLF-normalized name=value lines
      await page.locator('#tp-body').fill('line1\nline2')
      await page.locator('#btn-tp').click()
      await expect(page.locator('#tp-result')).toHaveAttribute('data-is-text-plain', 'true')
      await expect(page.locator('#tp-result')).toHaveAttribute('data-has-crlf', 'true')
      await expect(page.locator('#tp-result')).toContainText('msg=line1')
      await expect(page.locator('#tp-result')).toContainText('line2')
      expect(await waitForRuntime(page)).toBe(bootId)
    })

    test('4. Vary: Remix-Target and Vary: Remix-Frame isolate cached variants at the same URL', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/vary-start`)
      let bootId = await waitForRuntime(page)

      // Hover sidebar link to prefetch /shared-variant with Remix-Target: sidebar and wait for response completion
      let prefetchResPromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/shared-variant',
      )
      await page.locator('#prefetch-sidebar').hover()
      let prefetchRes = await prefetchResPromise
      await prefetchRes.finished()
      expect(prefetchRes.headers()['vary']?.toLowerCase()).toContain('remix-target')

      // Navigate softly top-level to the exact same URL (/shared-variant) without Remix-Target
      await page.locator('#nav-top-variant').click()
      await expect(page.locator('[data-variant="top"]')).toHaveText('Top Document Variant')
      await expect(page.locator('[data-variant="sidebar"]')).toHaveCount(0)
      expect(await waitForRuntime(page)).toBe(bootId)

      // Vary: Remix-Frame isolates a cached Remix-Frame: true fragment from a full document load at the same URL
      await page.goto(`${baseUrl}/vary-start`)
      await waitForRuntime(page)
      let frameVaryResPromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/frame-vary',
      )
      await page.locator('#load-frame-vary').click()
      let frameVaryRes = await frameVaryResPromise
      await frameVaryRes.finished()
      expect(frameVaryRes.headers()['vary']?.toLowerCase()).toContain('remix-frame')
      await expect(page.locator('[data-frame-vary="fragment"]')).toHaveText('Frame Vary Fragment')

      await page.goto(`${baseUrl}/frame-vary`)
      await expect(page.locator('[data-frame-vary="document"]')).toHaveText('Frame Vary Document')
      await expect(page.locator('[data-frame-vary="fragment"]')).toHaveCount(0)
    })

    test('5. Server-to-server subrequests filter headers same-origin, delete Remix-Target when unnamed, enforce strict allowlist cross-origin, and strip secrets on cross-origin redirect', async () => {
      let baseUrl = getBaseUrl()
      let outerUrl = `${baseUrl}/private?secret=42`

      // Same-origin named subrequest
      let sameUrl = `${baseUrl}/subrequest-headers?outer=${encodeURIComponent(outerUrl)}&target=embedded`
      let sameRes = await fetch(sameUrl, {
        headers: {
          Cookie: 'sid=secret',
          Authorization: 'Bearer tok-1',
          'X-App-Trace': 'trace-42',
          'If-Match': '"m1"',
          'If-None-Match': '"etag-1"',
          'If-Modified-Since': 'Wed, 21 Oct 2015 07:28:00 GMT',
          'If-Range': '"r1"',
          'If-Unmodified-Since': 'Wed, 21 Oct 2015 07:28:00 GMT',
          Range: 'bytes=0-10',
          'Content-Type': 'application/json',
          'Content-Language': 'en-US',
          'Content-Location': '/alt',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'same-origin',
          'Sec-Fetch-Dest': 'document',
        },
      })
      expect(sameRes.ok, `GET ${sameUrl} failed with HTTP ${sameRes.status}`).toBe(true)
      let same = (await sameRes.json()) as Record<string, string>
      expect(same['cookie']).toBe('sid=secret')
      expect(same['authorization']).toBe('Bearer tok-1')
      expect(same['x-app-trace']).toBe('trace-42')
      expect(same['remix-top-frame-src']).toBe(outerUrl)
      expect(same['accept']).toBe('text/html')
      expect(same['accept-encoding']).toBe('identity')
      expect(same['remix-version']).toBe('1')
      expect(same['remix-frame']).toBe('true')
      expect(same['remix-target']).toBe('embedded')
      for (let stripped of [
        'if-match',
        'if-none-match',
        'if-modified-since',
        'if-range',
        'if-unmodified-since',
        'range',
        'content-type',
        'content-language',
        'content-location',
        'sec-fetch-mode',
        'sec-fetch-site',
        'sec-fetch-dest',
      ]) {
        expect(same[stripped], `header "${stripped}" should be stripped`).toBeUndefined()
      }

      // Same-origin unnamed subrequest deletes any incoming Remix-Target header
      let unnamedUrl = `${baseUrl}/subrequest-headers?outer=${encodeURIComponent(outerUrl)}`
      let unnamedRes = await fetch(unnamedUrl, {
        headers: {
          'Remix-Target': 'stale-parent-target',
          Cookie: 'sid=secret',
        },
      })
      expect(unnamedRes.ok, `GET ${unnamedUrl} failed with HTTP ${unnamedRes.status}`).toBe(true)
      let unnamed = (await unnamedRes.json()) as Record<string, string>
      expect(unnamed['remix-target']).toBeUndefined()
      expect(unnamed['cookie']).toBe('sid=secret')

      // Cross-origin named subrequest sends ONLY the 5 allowlisted headers
      let crossUrl = `${baseUrl}/subrequest-headers?outer=${encodeURIComponent(outerUrl)}&target=embedded&cross=1`
      let crossRes = await fetch(crossUrl, {
        headers: {
          Cookie: 'sid=secret',
          Authorization: 'Bearer top-secret',
          'X-App-Trace': 'trace-42',
          'Accept-Language': 'en-US',
        },
      })
      expect(crossRes.ok, `GET ${crossUrl} failed with HTTP ${crossRes.status}`).toBe(true)
      let cross = (await crossRes.json()) as Record<string, string>
      expect(Object.keys(cross).sort()).toEqual([
        'accept',
        'accept-encoding',
        'remix-frame',
        'remix-target',
        'remix-version',
      ])
      expect(cross['accept']).toBe('text/html')
      expect(cross['accept-encoding']).toBe('identity')
      expect(cross['remix-version']).toBe('1')
      expect(cross['remix-frame']).toBe('true')
      expect(cross['remix-target']).toBe('embedded')

      // Cross-origin unnamed subrequest omits Remix-Target too
      let crossUnnamedUrl = `${baseUrl}/subrequest-headers?outer=${encodeURIComponent(outerUrl)}&cross=1`
      let crossUnnamedRes = await fetch(crossUnnamedUrl, {
        headers: { Cookie: 'sid=secret', 'Remix-Target': 'stale' },
      })
      expect(crossUnnamedRes.ok).toBe(true)
      let crossUnnamed = (await crossUnnamedRes.json()) as Record<string, string>
      expect(Object.keys(crossUnnamed).sort()).toEqual([
        'accept',
        'accept-encoding',
        'remix-frame',
        'remix-version',
      ])

      // Same-origin -> cross-origin redirect strips credentials and Remix-Top-Frame-Src
      let redirectUrl = `${baseUrl}/subrequest-headers?outer=${encodeURIComponent(outerUrl)}&target=embedded&redirect=cross`
      let redirectRes = await fetch(redirectUrl, {
        headers: {
          Cookie: 'sid=secret',
          Authorization: 'Bearer top-secret',
          'X-App-Trace': 'trace-42',
        },
      })
      expect(redirectRes.ok).toBe(true)
      let redirected = (await redirectRes.json()) as Record<string, string>
      expect(Object.keys(redirected).sort()).toEqual([
        'accept',
        'accept-encoding',
        'remix-frame',
        'remix-target',
        'remix-version',
      ])
    })
  })

  test.describe('HTML Payload Layout, Flush Markers & Streaming Frames (§4–§5)', () => {
    test('6. Initial document flushes shell before pending frame resolves, strips flush markers, and removes consumed data-rmx-data', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await postControl('/__gate/arm/dash')

      await page.goto(`${baseUrl}/?gate=dash`, { waitUntil: 'commit' })

      await expect(page.locator('[data-blocking-frame]')).toHaveText('Blocking Ready')
      await expect(page.locator('[data-activity-fallback]')).toHaveText('Loading activity…')
      await expect(page.locator('[data-activity-ready]')).toHaveCount(0)

      await postControl('/__gate/release/dash')

      await expect(page.locator('[data-activity-ready]')).toContainText('Alice commented')
      await expect(page.locator('[data-activity-fallback]')).toHaveCount(0)
      await expect(page.locator('script[data-rmx-data]')).toHaveCount(0)
      await assertNoFlushComments(page)
    })

    test('7. Buffered responses without flush markers infer document vs fragment layout and leading fragment <head> resources apply cleanly', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/buffered-start`)
      let bootId = await waitForRuntime(page)

      // Buffered document navigation (no <!-- rmx:flush document --> marker)
      await page.locator('#go-buffered-doc').click()
      await expect(page.locator('[data-buffered-doc]')).toHaveText('Buffered Document')
      await expect(page).toHaveTitle('Buffered Doc')
      expect(await waitForRuntime(page)).toBe(bootId)

      // Buffered fragment with leading <head> carrying style, modulepreload, and delta import map
      await page.locator('#load-head-fragment').click()
      await expect(page.locator('[data-head-fragment]')).toHaveText('Fragment With Head')
      await expect(page.locator('[data-head-fragment]')).toHaveCSS('color', 'rgb(120, 40, 160)')
      await expect(page.locator('[data-head-frag-echo]')).toHaveAttribute('data-echoed', 'true')
      expect(await waitForRuntime(page)).toBe(bootId)

      // Leading <head> resources must not leak into fragment DOM
      await expect(page.locator('#buffered-frame-wrap head')).toHaveCount(0)
      await expect(page.locator('#buffered-frame-wrap style[data-rmx-style]')).toHaveCount(0)
      await expect(page.locator('#buffered-frame-wrap link[data-rmx-module-preload]')).toHaveCount(
        0,
      )
      await expect(page.locator('#buffered-frame-wrap script[data-rmx-import-map]')).toHaveCount(0)
    })

    test('8. Out-of-order streaming frames resolve while HTTP stream stays open and activate nested frames and mixins', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await postControl('/__gate/arm/slow')
      await postControl('/__gate/arm/fast')

      await page.goto(`${baseUrl}/streaming-order`, { waitUntil: 'commit' })

      await expect(page.locator('[data-slow-fallback]')).toBeVisible()
      await expect(page.locator('[data-fast-fallback]')).toBeVisible()

      // Release fast frame first while slow stays gated
      await postControl('/__gate/release/fast')

      await expect(page.locator('[data-fast-ready]')).toBeVisible()
      await expect(page.locator('[data-nested-ready]')).toHaveText('Nested OK')
      await expect(page.locator('[data-slow-fallback]')).toBeVisible()

      // Wait for streamed counter mixin activation before clicking
      await expect(page.locator('#streamed-counter')).toHaveAttribute('data-mounts', '1')
      await page.locator('#streamed-counter [data-action="inc"]').click()
      await expect(page.locator('#streamed-counter [data-value]')).toHaveText('12')

      // Release slow frame
      await postControl('/__gate/release/slow')
      await expect(page.locator('[data-slow-ready]')).toHaveText('Slow Done')
      await expect(page.locator('script[data-rmx-data]')).toHaveCount(0)
    })

    test('9. Nested pending frames inside streamed templates deliver on the same stream with isolated per-chunk data-rmx-data', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await postControl('/__gate/arm/nested-stage-1')
      await postControl('/__gate/arm/nested-stage-2')

      await page.goto(`${baseUrl}/streaming-nested-pending`, { waitUntil: 'commit' })
      await expect(page.locator('[data-stage1-fb]')).toBeVisible()

      // Stage 1 streams its own scoped m1 counter (initial=5, step=3) AND a nested pending frame
      await postControl('/__gate/release/nested-stage-1')
      await expect(page.locator('[data-stage1-ready]')).toBeVisible()
      await expect(page.locator('[data-stage2-fb]')).toBeVisible()

      // Stage 2 streams on the exact same outer HTTP response (zero extra fetch requests)
      await postControl('/__gate/release/nested-stage-2')
      await expect(page.locator('[data-stage2-ready]')).toHaveText('Stage 2 Nested Stream OK')
      let reqs = await getRecordedRequests()
      expect(reqs.every((r) => r.path === '/streaming-nested-pending')).toBe(true)

      // Per-chunk m1 scoping: outer counter kept step=1 (100->101), streamed counter got step=3 (5->8)
      await expect(page.locator('#outer-m1-counter')).toHaveAttribute('data-mounts', '1')
      await expect(page.locator('#inner-m1-counter')).toHaveAttribute('data-mounts', '1')
      await page.locator('#outer-m1-counter [data-action="inc"]').click()
      await expect(page.locator('#outer-m1-counter [data-value]')).toHaveText('101')
      await page.locator('#inner-m1-counter [data-action="inc"]').click()
      await expect(page.locator('#inner-m1-counter [data-value]')).toHaveText('8')
    })

    test('10. Lazy frames stay idle until scrolled into view and send Remix headers; empty-fallback lazy frames fetch immediately', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/`)

      // Empty-fallback lazy frame fetches immediately without scrolling
      await expect(page.locator('[data-empty-lazy-loaded]')).toHaveText('Empty Fallback Lazy Ready')

      await expect(page.locator('[data-lazy-fallback]')).toBeAttached()
      await expect(page.locator('[data-lazy-loaded]')).toHaveCount(0)

      let before = await getRecordedRequests()
      expect(before.some((r) => r.path === '/frames/lazy')).toBe(false)

      // Scroll lazy fallback into view
      await page.locator('#lazy-section').scrollIntoViewIfNeeded()
      await expect(page.locator('[data-lazy-loaded]')).toHaveText('Lazy Loaded!')

      let after = await getRecordedRequests()
      let lazyReq = after.find((r) => r.path === '/frames/lazy')
      expect(lazyReq).toBeDefined()
      expect(lazyReq?.headers['accept']).toBe('text/html')
      expect(lazyReq?.headers['remix-version']).toBe('1')
      expect(lazyReq?.headers['remix-frame']).toBe('true')
      expect(lazyReq?.headers['remix-target']).toBe('lazy-box')
    })

    test('11. Late streaming errors swap non-empty data-rmx-error HTML, preserve fallback on empty data-rmx-error, settle without duplicate errors, and report unresolved EOF', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()

      // Non-empty data-rmx-error swaps error UI into frame, removes fallback, settles with exactly 1 error
      await page.goto(`${baseUrl}/streaming-errors?mode=error-template`, { waitUntil: 'load' })
      await expect.poll(() => getErrorCount(page)).toBe(1)
      await expect(page.locator('[data-broken-error]')).toHaveText('Stream error fallback')
      await expect(page.locator('[data-broken-fallback]')).toHaveCount(0)

      // Empty data-rmx-error preserves fallback in place and settles with exactly 1 error
      await page.goto(`${baseUrl}/streaming-errors?mode=empty-error`, { waitUntil: 'load' })
      await expect.poll(() => getErrorCount(page)).toBe(1)
      await expect(page.locator('[data-broken-fallback]')).toBeVisible()

      // Unresolved pending frame at stream EOF fires error event and keeps fallback
      await page.goto(`${baseUrl}/streaming-errors?mode=eof`, { waitUntil: 'load' })
      await expect.poll(() => getErrorCount(page)).toBe(1)
      await expect(page.locator('[data-broken-fallback]')).toBeVisible()
    })

    test('12. Streaming over fetch() works for soft navigations, nested templates, flush stripping, non-empty and empty data-rmx-error, and unresolved EOF', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await postControl('/__gate/arm/slow')
      await postControl('/__gate/arm/fast')

      await page.goto(`${baseUrl}/stream-fetch-start`)
      let bootId = await waitForRuntime(page)

      // Soft-navigate to /streaming-order (fetch ReadableStream flush + out-of-order templates)
      await page.locator('#soft-to-stream').click()
      await expect(page.locator('[data-slow-fallback]')).toBeVisible()
      await expect(page.locator('[data-fast-fallback]')).toBeVisible()
      expect(await waitForRuntime(page)).toBe(bootId)
      await assertNoFlushComments(page)

      await postControl('/__gate/release/fast')
      await expect(page.locator('[data-fast-ready]')).toBeVisible()
      await expect(page.locator('[data-nested-ready]')).toHaveText('Nested OK')
      await expect(page.locator('[data-slow-fallback]')).toBeVisible()

      await postControl('/__gate/release/slow')
      await expect(page.locator('[data-slow-ready]')).toHaveText('Slow Done')

      // Named frame reload streaming a nested <template> + nested resolved frame over fetch()
      await postControl('/__gate/arm/outer-pending')
      await page.goto(`${baseUrl}/stream-fetch-start`)
      let bootId2 = await waitForRuntime(page)
      await page.locator('#reload-nested-pending').click()
      await expect(page.locator('[data-outer-fb]')).toBeVisible()
      await assertNoFlushComments(page)

      await postControl('/__gate/release/outer-pending')
      await expect(page.locator('[data-outer-ready]')).toBeVisible()
      await expect(page.locator('[data-deep-ready]')).toHaveText('Deep Streamed OK')
      let nestedFetchTpl = await page.evaluate(
        () => (document.getElementById('inner-fetch-tpl') as HTMLTemplateElement | null)?.innerHTML,
      )
      expect(nestedFetchTpl).toBe('<span>Nested Fetch Template</span>')
      expect(await waitForRuntime(page)).toBe(bootId2)

      // Late non-empty error template streamed over fetch()
      let errsBeforeErr = await getErrorCount(page)
      await page.locator('#reload-stream-err').click()
      await expect.poll(() => getErrorCount(page)).toBe(errsBeforeErr + 1)
      await expect(page.locator('[data-fetch-err-ui]')).toHaveText('Fetch Stream Failed')

      // Late empty error template streamed over fetch() preserves fallback
      let errsBeforeEmptyErr = await getErrorCount(page)
      await page.locator('#reload-stream-empty-err').click()
      await expect.poll(() => getErrorCount(page)).toBe(errsBeforeEmptyErr + 1)
      await expect(page.locator('[data-fetch-empty-err-fb]')).toBeVisible()

      // Unresolved pending frame at EOF over fetch() fires error event and keeps fallback
      let errsBeforeEof = await getErrorCount(page)
      await page.locator('#reload-stream-eof').click()
      await expect.poll(() => getErrorCount(page)).toBe(errsBeforeEof + 1)
      await expect(page.locator('[data-fetch-eof-fb]')).toBeVisible()
      expect(await waitForRuntime(page)).toBe(bootId2)
    })
  })

  test.describe('Client Mixins, Context & Mounted Components (§6)', () => {
    test('13. Multi-mixin composition merges class, style, and ARIA tokens additively, applies last-mixin-wins for scalars, and auto-updates DOM context subscribers', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/`)
      await waitForReady(page)

      let tabsRoot = page.locator('#tabs-root')
      await expect(tabsRoot).toHaveAttribute('class', /server-root/)
      await expect(tabsRoot).toHaveAttribute('class', /extra-badge/)
      await expect(tabsRoot).toHaveAttribute('class', /second-badge/)
      await expect(tabsRoot).toHaveAttribute('aria-describedby', 'tip-1 tip-2 tip-3')
      await expect(tabsRoot).toHaveAttribute('style', /margin:\s*2px/)
      await expect(tabsRoot).toHaveAttribute('style', /padding:\s*4px/)
      await expect(tabsRoot).toHaveAttribute('style', /border-width:\s*1px/)
      await expect(tabsRoot).toHaveAttribute('data-scalar-owner', 'second')
      await expect(tabsRoot).toHaveAttribute('data-seen-tab', 'billing')

      // Click Team tab -> root calls handle.update() -> tab, panel, and sibling badge all auto-update
      await page.locator('#tab-team').click()
      await expect(page.locator('#tab-team')).toHaveAttribute('aria-selected', 'true')
      await expect(page.locator('#tab-billing')).toHaveAttribute('aria-selected', 'false')
      await expect(page.locator('#panel-team')).toBeVisible()
      await expect(page.locator('#panel-billing')).toBeHidden()
      await expect(tabsRoot).toHaveAttribute('data-seen-tab', 'team')
    })

    test('14. Mixins fetch in parallel while enforcing ancestor-first async module activation and cross-chunk ancestor gating across streamed frames', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      // Gate parent module `/assets/outer-tabs.js` so child `/assets/tabs.js` downloads first
      await postControl('/__gate/arm/outer-tabs-js')

      let childModulePromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/assets/tabs.js',
      )
      await page.goto(`${baseUrl}/mixins-advanced`, { waitUntil: 'commit' })

      // Wait until runtime booted, child `/assets/tabs.js` finished downloading in parallel,
      // AND streamed descendant `#streamed-team-panel` arrived in the DOM
      await waitForRuntime(page)
      let childModuleRes = await childModulePromise
      await childModuleRes.finished()
      await expect(page.locator('#streamed-team-panel')).toBeAttached()
      await expect(page.locator('#race-tab-billing')).toBeVisible()

      // Even after child module downloaded and streamed panel arrived, child has NOT activated before parent
      await expect(page.locator('#race-tab-billing')).not.toHaveAttribute('aria-selected', 'true')
      expect(await getErrorCount(page)).toBe(0)

      // Release parent module -> root mounts first, then child tabs + streamed team panel inherit context
      await postControl('/__gate/release/outer-tabs-js')

      await expect(page.locator('#race-tab-billing')).toHaveAttribute('aria-selected', 'true')
      await expect(page.locator('#race-tab-team')).toHaveAttribute('aria-selected', 'false')
      await expect(page.locator('#streamed-team-panel')).toBeHidden()

      // Clicking Team activates the panel that arrived inside a streamed <Frame>
      await page.locator('#race-tab-team').click()
      await expect(page.locator('#race-tab-team')).toHaveAttribute('aria-selected', 'true')
      await expect(page.locator('#streamed-team-panel')).toBeVisible()
    })

    test('15. Event re-entry AbortSignal on on() aborts prior in-flight handler so only the latest completes', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/mixins-advanced`)
      await waitForReady(page)

      let btn = page.locator('#reentry-btn')
      await btn.click()
      await expect(btn).toHaveAttribute('data-started', '1')
      await expect(btn).toHaveAttribute('data-aborted', '0')

      // Second click before first finishes aborts the first call's signal
      await btn.click()
      await expect(btn).toHaveAttribute('data-started', '2')
      await expect(btn).toHaveAttribute('data-aborted', '1')

      // Resolve ONLY the aborted first call -> data-completed must stay 0
      await btn.dispatchEvent('rmx-resolve-reentry')
      await expect(btn).toHaveAttribute('data-resolved-count', '1')
      await expect(btn).toHaveAttribute('data-completed', '0')

      // Resolve the second (non-aborted) call -> data-completed becomes 1
      await btn.dispatchEvent('rmx-resolve-reentry')
      await expect(btn).toHaveAttribute('data-resolved-count', '2')
      await expect(btn).toHaveAttribute('data-completed', '1')
    })

    test('16. mount(Component) replaces fallback, updates props across frame reload, and disposes on navigation', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/mixins-advanced`)
      await waitForReady(page)

      // Fallback <input type="date"> was replaced by mounted client widget
      await expect(page.locator('#date-widget input[type="date"]')).toHaveCount(0)
      await expect(page.locator('[data-widget-value]')).toHaveText('2026-12-09')
      await expect(page.locator('#date-widget')).toHaveAttribute('data-widget-mounts', '1')

      // Interact with widget internal state
      await page.locator('[data-widget-bump]').click()
      await expect(page.locator('[data-widget-bump]')).toHaveAttribute('data-clicks', '1')

      // Reload enclosing frame with new value prop -> widget stays mounted (clicks survive, value updates)
      await page.locator('#reload-widget').click()
      await expect(page.locator('[data-widget-value]')).toHaveText('2027-01-15')
      await expect(page.locator('#date-widget')).toHaveAttribute('data-widget-mounts', '1')
      await expect(page.locator('[data-widget-bump]')).toHaveAttribute('data-clicks', '1')

      // Soft navigate away -> widget disposes via handle.signal
      await page.locator('#leave-widget').click()
      await expect(page.locator('[data-page="a"]')).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('data-widget-disposed', '1')
    })

    test('17. mount(Component) adopts matching SSR DOM in place without replacing existing nodes', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/mixins-advanced`)
      await waitForReady(page)

      await expect(page.locator('#ssr-widget')).toHaveAttribute('data-adopted', 'true')
      await expect(page.locator('#ssr-widget')).toHaveAttribute('data-adopted-same-span', 'true')
      await expect(page.locator('#ssr-widget-value')).toHaveText('2026-12-09')

      await page.locator('#ssr-widget-btn').click()
      await expect(page.locator('#ssr-widget-btn')).toHaveAttribute('data-clicks', '1')
    })
  })

  test.describe('Declarative Navigation, Prefetching & DOM Diffing (§7)', () => {
    test('18. Superseded soft navigation aborts in-flight slow request so it never overwrites newer navigation', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await postControl('/__gate/arm/race-slow')
      await page.goto(`${baseUrl}/race`)
      let bootId = await waitForRuntime(page)

      let slowAborted = page.waitForEvent(
        'requestfailed',
        (req) => new URL(req.url()).pathname === '/race-slow',
      )

      await page.locator('#go-slow').click()
      await expect
        .poll(async () => (await getRecordedRequests()).some((r) => r.path === '/race-slow'))
        .toBe(true)

      await page.locator('#go-fast').click()
      await expect(page.locator('[data-race-fast]')).toHaveText('Fast Page')
      await expect(page).toHaveURL(`${baseUrl}/race-fast`)

      // Deterministically verify Chromium aborted the superseded `/race-slow` request
      await slowAborted
      await postControl('/__gate/release/race-slow')

      await expect(page.locator('[data-race-fast]')).toHaveText('Fast Page')
      await expect(page.locator('[data-race-slow]')).toHaveCount(0)
      expect(await waitForRuntime(page)).toBe(bootId)
      expect(await getErrorCount(page)).toBe(0)
    })

    test('19. History replace, browser back/forward popstate re-rendering distinct DOM, data-rmx-src, and named-frame retargeting', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/nav-a`)
      let bootId = await waitForRuntime(page)

      await page.locator('#to-b').click()
      await expect(page).toHaveURL(`${baseUrl}/nav-b`)
      await expect(page.locator('[data-page="b"]')).not.toHaveAttribute('data-replaced', '1')

      await page.locator('#to-a').click()
      await expect(page).toHaveURL(`${baseUrl}/nav-a`)

      // Replace /nav-a with /nav-b?replaced=1 (which renders distinct data-replaced="1")
      await page.locator('#to-b-replace').click()
      await expect(page).toHaveURL(`${baseUrl}/nav-b?replaced=1`)
      await expect(page.locator('[data-page="b"]')).toHaveAttribute('data-replaced', '1')
      expect(await waitForRuntime(page)).toBe(bootId)

      // Going back skips replaced /nav-a, lands on /nav-b, and re-renders DOM without data-replaced
      await page.goBack()
      await expect(page).toHaveURL(`${baseUrl}/nav-b`)
      await expect(page.locator('[data-page="b"]')).toBeVisible()
      await expect(page.locator('[data-page="b"]')).not.toHaveAttribute('data-replaced', '1')
      expect(await waitForRuntime(page)).toBe(bootId)

      // Going forward restores /nav-b?replaced=1 and re-renders data-replaced="1"
      await page.goForward()
      await expect(page).toHaveURL(`${baseUrl}/nav-b?replaced=1`)
      await expect(page.locator('[data-page="b"]')).toHaveAttribute('data-replaced', '1')
      expect(await waitForRuntime(page)).toBe(bootId)

      // data-rmx-src independent of href + named-frame Remix-Target retargeting
      await page.goto(`${baseUrl}/links`)
      let linksBootId = await waitForRuntime(page)
      await page.locator('#src-link').click()
      await expect(page.locator('#side-content')).toHaveText('Side From data-rmx-src')
      await expect(page).toHaveURL(`${baseUrl}/links`)
      expect(await waitForRuntime(page)).toBe(linksBootId)

      await page.locator('#retarget-link').click()
      await expect(page.locator('#other-content')).toHaveText('Retargeted Into Other Box')
      await expect(page.locator('#side-content')).toHaveText('Side From data-rmx-src')
      expect(await waitForRuntime(page)).toBe(linksBootId)
    })

    test('20. Intent (hover and focus) and viewport prefetch send Remix-Prefetch, warm assets via cleaned-up prefetch links across nested templates, and ignore non-OK and non-HTML responses', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()

      // Observe every injected <link rel="prefetch"> before page boot so cleanup on load/error is verified
      await page.addInitScript(() => {
        let seen: ObservedPrefetchLink[] = []
        ;(window as ConformanceWindow).__seenPrefetches = seen
        let observeHead = () => {
          if (!document.head) return
          let obs = new MutationObserver((records) => {
            for (let rec of records) {
              for (let node of rec.addedNodes) {
                if (node instanceof HTMLLinkElement && /\bprefetch\b/i.test(node.rel)) {
                  seen.push({
                    pathname: new URL(node.href, document.baseURI).pathname,
                    as: node.as || node.getAttribute('as') || '',
                    crossOrigin: node.getAttribute('crossorigin'),
                  })
                }
              }
            }
          })
          obs.observe(document.head, { childList: true })
        }
        if (document.head) observeHead()
        else document.addEventListener('DOMContentLoaded', observeHead, { once: true })
      })

      await page.goto(`${baseUrl}/prefetch`)
      await waitForRuntime(page)

      // Viewport prefetch warms /assets/extra.css
      await expect
        .poll(() =>
          page.evaluate(() =>
            ((window as ConformanceWindow).__seenPrefetches ?? []).some(
              (l) => l.pathname === '/assets/extra.css',
            ),
          ),
        )
        .toBe(true)

      // Intent hover warms stylesheet, nested <template> stylesheet, and modulepreload (as="script", crossorigin="anonymous")
      await page.locator('#intent-link').hover()
      await expect
        .poll(() =>
          page.evaluate(() => {
            let list = (window as ConformanceWindow).__seenPrefetches ?? []
            return {
              prefetchedCss: list.some((l) => l.pathname === '/assets/prefetched.css'),
              nestedCss: list.some((l) => l.pathname === '/assets/nested-prefetched.css'),
              modulePreload: list.find((l) => l.pathname === '/assets/counter.js') ?? null,
            }
          }),
        )
        .toMatchObject({
          prefetchedCss: true,
          nestedCss: true,
          modulePreload: {
            pathname: '/assets/counter.js',
            as: 'script',
            crossOrigin: 'anonymous',
          },
        })

      // Prefetch <link> elements clean up after load/error per §7.2
      await expect(page.locator('head link[rel="prefetch"]')).toHaveCount(0)

      // Keyboard focus triggers intent prefetch
      let focusResPromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/prefetch-focus',
      )
      await page.locator('#focus-link').focus()
      let focusRes = await focusResPromise
      await focusRes.finished()

      // Non-OK (500) prefetch fails silently without reporting a runtime error
      let badResPromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/prefetch-500',
      )
      await page.locator('#bad-prefetch-link').hover()
      await (await badResPromise).finished()

      // Non-HTML (200 application/json) prefetch is ignored silently without reporting a runtime error
      let jsonResPromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/prefetch-json',
      )
      await page.locator('#json-prefetch-link').hover()
      await (await jsonResPromise).finished()

      expect(await getErrorCount(page)).toBe(0)

      let reqs = await getRecordedRequests()
      let intentReq = reqs.find((r) => r.path === '/prefetch-target')
      expect(intentReq?.headers['accept']).toBe('text/html')
      expect(intentReq?.headers['remix-prefetch']).toBe('true')
      expect(intentReq?.headers['remix-frame']).toBe('true')
      expect(intentReq?.headers['remix-version']).toBe('1')
    })

    test('21. DOM diffing preserves keyed and id-only nodes, preserve-dom (current vs next), preserve-attrs, live mixins across shifted IDs with handle.props identity, added mixins, lifecycle hooks, and cleanup', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/diff`)
      let bootId = await waitForReady(page)

      // Confirm initial removable badge is actually mounted before reload
      await expect(page.locator('#badge-target')).toHaveAttribute('class', /removable-badge/)
      await expect(page.locator('#added-mixin-target')).not.toHaveAttribute('class', /added-on-v2/)

      // Mutate live DOM state before reload
      await page.evaluate(() => {
        ;(
          document.querySelector('[data-item="a"]') as HTMLElement & { __identity?: string }
        ).__identity = 'kept-a'
        ;(
          document.querySelector('[data-item="b"]') as HTMLElement & { __identity?: string }
        ).__identity = 'kept-b'
        ;(
          document.getElementById('id-preserved-node') as HTMLElement & { __identity?: string }
        ).__identity = 'kept-by-id'
        let preserveNext = document.getElementById('preserve-box')!
        preserveNext.textContent = 'Client Custom DOM'
        preserveNext.setAttribute('data-next-preserved', 'kept')
        let currOnly = document.getElementById('preserve-current-only')!
        currOnly.setAttribute('data-rmx-preserve-dom', '')
        currOnly.textContent = 'Live Only Preserved Children'
        document
          .getElementById('preserve-attr-box')!
          .setAttribute('data-client-flag', 'client-owned')
      })

      let beforeUpdatesInitial = Number(
        (await page.locator('#diff-counter').getAttribute('data-before-updates')) ?? '0',
      )
      let commitsInitial = Number(
        (await page.locator('#diff-counter').getAttribute('data-commits')) ?? '0',
      )

      // Increment counter from 5 -> 6 (step=1)
      await page.locator('#diff-counter [data-action="inc"]').click()
      await expect(page.locator('#diff-counter [data-value]')).toHaveText('6')
      await expect(page.locator('#diff-counter')).toHaveAttribute('data-mounts', '1')

      // Reload diff-box frame to v2
      await page.locator('#reload-v2').click()
      await expect(page.locator('[data-diff-version="2"]')).toBeVisible()
      expect(await waitForRuntime(page)).toBe(bootId)

      // Keyed DOM elements reordered in place without recreating nodes
      let orderAndIdentities = await page.evaluate(() =>
        [...document.querySelectorAll('#keyed-list li')].map((li) => ({
          key: li.getAttribute('data-rmx-key'),
          text: li.textContent,
          id: (li as HTMLElement & { __identity?: string }).__identity,
        })),
      )
      expect(orderAndIdentities).toEqual([
        { key: 'b', text: 'Item B Updated', id: 'kept-b' },
        { key: 'a', text: 'Item A Updated', id: 'kept-a' },
      ])

      // id-only node (no data-rmx-key) kept exact DOM identity across reload
      let idNodeIdentity = await page.evaluate(
        () =>
          (document.getElementById('id-preserved-node') as HTMLElement & { __identity?: string })
            ?.__identity,
      )
      expect(idNodeIdentity).toBe('kept-by-id')
      await expect(page.locator('#id-preserved-node')).toHaveText('ID Node Updated')

      // data-rmx-preserve-dom on `next` skipped both children AND attribute diffing
      await expect(page.locator('#preserve-box')).toHaveText('Client Custom DOM')
      await expect(page.locator('#preserve-box')).toHaveAttribute('data-next-preserved', 'kept')

      // data-rmx-preserve-dom on `current` ONLY preserved children while still diffing attributes
      await expect(page.locator('#preserve-current-only')).toHaveText(
        'Live Only Preserved Children',
      )
      await expect(page.locator('#preserve-current-only')).toHaveAttribute('data-server-attr', 'v2')

      // data-rmx-preserve-attrs kept client-owned attribute
      await expect(page.locator('#preserve-attr-box')).toHaveAttribute(
        'data-client-flag',
        'client-owned',
      )

      // Counter survived with shifted ID, preserved handle.props identity, fired beforeUpdate/commit, and applied step=10
      await expect(page.locator('#diff-counter')).toHaveAttribute('data-mounts', '1')
      await expect(page.locator('#diff-counter [data-value]')).toHaveText('6')
      await expect(page.locator('#diff-counter')).toHaveAttribute(
        'data-props-identity-preserved',
        'true',
      )
      let beforeUpdatesAfter = Number(
        (await page.locator('#diff-counter').getAttribute('data-before-updates')) ?? '0',
      )
      let commitsAfter = Number(
        (await page.locator('#diff-counter').getAttribute('data-commits')) ?? '0',
      )
      expect(beforeUpdatesAfter).toBeGreaterThan(beforeUpdatesInitial)
      expect(commitsAfter).toBeGreaterThan(commitsInitial)
      await page.locator('#diff-counter [data-action="inc"]').click()
      await expect(page.locator('#diff-counter [data-value]')).toHaveText('16')

      // Added mixin on matched live element mounted cleanly
      await expect(page.locator('#added-mixin-target')).toHaveAttribute('class', /added-on-v2/)

      // Removed badge mixin aborted its signal and restored class to base without removable-badge
      await expect(page.locator('#badge-target')).toHaveAttribute('data-aborted-mixins', '1')
      await expect(page.locator('#badge-target')).toHaveAttribute('class', 'base')

      // Exit animation held #exit-target in DOM via beforeRemove persistNode until finished
      await expect(page.locator('#exit-target')).toHaveAttribute('data-exiting', 'true')
      await page.locator('#exit-target').dispatchEvent('rmx-finish-exit')
      await expect(page.locator('#exit-target')).toHaveCount(0)
    })

    test('22. DOM diffing preserves dirty inputs, checkboxes, textareas, selected options, open details, open dialogs, and portal marker ranges', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/diff`)
      await waitForReady(page)

      await page.locator('#dirty-input').fill('unsaved typing')
      await page.locator('#dirty-checkbox').check()
      await page.locator('#dirty-textarea').fill('edited memo text')
      await page.locator('#dirty-select').selectOption('beta')
      await page.locator('#live-details summary').click()
      await expect(page.locator('#live-details')).toHaveAttribute('open', '')

      await page.evaluate(() => {
        ;(document.getElementById('live-dialog') as HTMLDialogElement).show()
        let host = document.getElementById('portal-host')!
        let start = document.createComment('rmx:portal')
        let body = document.createElement('span')
        body.id = 'live-portal-node'
        body.textContent = 'Client Portal Content'
        let end = document.createComment('/rmx:portal')
        host.append(start, body, end)
      })
      await expect(page.locator('#live-dialog')).toHaveAttribute('open', '')

      await page.locator('#reload-v2').click()
      await expect(page.locator('[data-diff-version="2"]')).toBeVisible()

      await expect(page.locator('#dirty-input')).toHaveValue('unsaved typing')
      await expect(page.locator('#dirty-checkbox')).toBeChecked()
      await expect(page.locator('#dirty-textarea')).toHaveValue('edited memo text')
      await expect(page.locator('#dirty-select')).toHaveValue('beta')
      await expect(page.locator('#live-details')).toHaveAttribute('open', '')
      await expect(page.locator('#live-dialog')).toHaveAttribute('open', '')
      await expect(page.locator('#live-portal-node')).toHaveText('Client Portal Content')
    })

    test('23. Interception boundaries leave hash-only links, download, target=_blank, modifier clicks, and cross-origin links unintercepted, and reject cross-origin redirects', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/nav-a`)
      let bootId = await waitForRuntime(page)

      let reqCountBefore = (await getRecordedRequests()).length

      // Same-document hash-only link updates URL hash without issuing any server request
      await page.locator('#same-hash').click()
      await expect(page).toHaveURL(`${baseUrl}/nav-a#anchor-target`)
      expect(await waitForRuntime(page)).toBe(bootId)
      expect((await getRecordedRequests()).length).toBe(reqCountBefore)

      // Shift-click (modifier) and cross-origin links must NOT be intercepted (defaultPrevented stays false)
      let shiftIntercepted = await page.evaluate(async () => {
        let wasPrevented = true
        document.addEventListener(
          'click',
          (event) => {
            wasPrevented = event.defaultPrevented
            event.preventDefault()
          },
          { once: true },
        )
        document
          .getElementById('to-b')!
          .dispatchEvent(
            new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }),
          )
        return wasPrevented
      })
      expect(shiftIntercepted).toBe(false)

      let crossOriginIntercepted = await page.evaluate(() => {
        let wasPrevented = true
        document.addEventListener(
          'click',
          (event) => {
            wasPrevented = event.defaultPrevented
            event.preventDefault()
          },
          { once: true },
        )
        let a = document.createElement('a')
        a.href = 'https://example.com/'
        document.body.appendChild(a)
        a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        a.remove()
        return wasPrevented
      })
      expect(crossOriginIntercepted).toBe(false)
      expect((await getRecordedRequests()).length).toBe(reqCountBefore)

      // target="_blank" is NOT intercepted
      let blankPopupPromise = page.waitForEvent('popup')
      await page.locator('#blank-link').click()
      let blankPopup = await blankPopupPromise
      await blankPopup.close()
      expect(await page.locator('[data-page="a"]').isVisible()).toBe(true)

      // download link is NOT intercepted
      let downloadPromise = page.waitForEvent('download')
      await page.locator('#download-link').click()
      await downloadPromise
      expect(await page.locator('[data-page="a"]').isVisible()).toBe(true)

      // Same-origin link whose server returns 302 to a cross-origin URL rejects under mode: 'same-origin'
      let errsBefore = await getErrorCount(page)
      await page.locator('#cross-redirect-link').click()
      await expect.poll(() => getErrorCount(page)).toBe(errsBefore + 1)
      await expect(page.locator('[data-page="a"]')).toBeVisible()
    })
  })

  test.describe('Assets, Styles & CSP Nonce Continuity (§8)', () => {
    test('24. Import maps index authored and managed maps, merge deltas before mixin activation, and force full reload on imports, scopes, integrity, or atomic conflict', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/import-map-start`)
      let bootId = await waitForRuntime(page)

      // Non-conflicting delta import map installs BEFORE activating mixin using new bare specifier `remix/extra-echo`
      await page.locator('#go-delta').click()
      await expect(page.locator('[data-im-delta]')).toBeVisible()
      await expect(page.locator('#delta-bare-echo')).toHaveAttribute('data-echoed', 'true')
      await expect(page.locator('#delta-bare-echo')).toHaveText('Resolved Via Delta Map')
      expect(await waitForRuntime(page)).toBe(bootId)

      // Conflicting `imports` entry triggers full browser reload
      await page.goto(`${baseUrl}/import-map-start`)
      let bootId2 = await waitForRuntime(page)
      await page.locator('#go-conflict').click()
      await expect(page.locator('[data-im-conflict]')).toBeVisible()
      await expect(page).toHaveURL(`${baseUrl}/import-map-conflict`)
      expect(await waitForRuntime(page)).not.toBe(bootId2)

      // Conflicting `integrity` hash triggers full browser reload
      await page.goto(`${baseUrl}/import-map-start`)
      let bootId3 = await waitForRuntime(page)
      await page.locator('#go-integrity-conflict').click()
      await expect(page.locator('[data-im-integrity-conflict]')).toBeVisible()
      await expect(page).toHaveURL(`${baseUrl}/import-map-integrity-conflict`)
      expect(await waitForRuntime(page)).not.toBe(bootId3)

      // Conflicting `scopes` entry triggers full browser reload
      await page.goto(`${baseUrl}/import-map-start`)
      let bootId4 = await waitForRuntime(page)
      await page.locator('#go-scope-conflict').click()
      await expect(page.locator('[data-im-scope-conflict]')).toBeVisible()
      await expect(page).toHaveURL(`${baseUrl}/import-map-scope-conflict`)
      expect(await waitForRuntime(page)).not.toBe(bootId4)

      // Conflicting against an authored (non-data-rmx-import-map) import map triggers full browser reload
      await page.goto(`${baseUrl}/import-map-start`)
      let bootId5 = await waitForRuntime(page)
      await page.locator('#go-authored-conflict').click()
      await expect(page.locator('[data-im-authored-conflict]')).toBeVisible()
      await expect(page).toHaveURL(`${baseUrl}/import-map-authored-conflict`)
      expect(await waitForRuntime(page)).not.toBe(bootId5)
    })

    test('25. Managed modulepreload links deduplicate by resolved URL, inherit document nonce, and clean up after load', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/csp-start`)
      await waitForRuntime(page)

      await page.evaluate(() => {
        let seen: ObservedPreloadLink[] = []
        ;(window as ConformanceWindow).__seenPreloads = seen
        let obs = new MutationObserver((records) => {
          for (let rec of records) {
            for (let node of rec.addedNodes) {
              if (node instanceof HTMLLinkElement && /\bmodulepreload\b/i.test(node.rel)) {
                seen.push({
                  pathname: new URL(node.href, document.baseURI).pathname,
                  nonce: node.nonce || node.getAttribute('nonce') || '',
                })
              }
            }
          }
        })
        obs.observe(document.head, { childList: true })
      })

      await page.locator('#go-csp-next').click()
      await expect(page.locator('[data-csp-next]')).toBeVisible()

      // /assets/echo.js preload injected once with doc111 nonce (even though duplicated in response)
      await expect
        .poll(() =>
          page.evaluate(() =>
            ((window as ConformanceWindow).__seenPreloads ?? []).filter(
              (p) => p.pathname === '/assets/echo.js',
            ),
          ),
        )
        .toEqual([{ pathname: '/assets/echo.js', nonce: 'doc111' }])

      // Managed modulepreload link cleans up after load
      await expect(
        page.locator('head link[rel~="modulepreload" i][href$="/assets/echo.js"]'),
      ).toHaveCount(0)
    })

    test('26. Optional <style data-rmx-style> adopts authorized styles into adoptedStyleSheets, deduplicates across loads, and escapes </STYLE> and flush-marker mXSS', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/`)

      // .rmx-pill style is applied and adopted once
      await expect(page.locator('h1.rmx-pill')).toHaveCSS('padding', '4px 8px')

      // Trigger lazy frame load emitting duplicate `.rmx-pill` and new `.rmx-lazy`
      await page.locator('#lazy-section').scrollIntoViewIfNeeded()
      await expect(page.locator('[data-lazy-loaded]')).toHaveText('Lazy Loaded!')
      await expect(page.locator('[data-lazy-loaded]')).toHaveCSS('color', 'rgb(20, 90, 180)')
      await expect(page.locator('h1.rmx-pill')).toHaveCSS('padding', '4px 8px')

      // Adopted <style data-rmx-style> tags are removed from DOM and deduplicated in adoptedStyleSheets
      await expect(page.locator('style[data-rmx-style=".rmx-pill"]')).toHaveCount(0)
      await expect(page.locator('style[data-rmx-style=".rmx-lazy"]')).toHaveCount(0)
      let pillRuleCount = await page.evaluate(() => {
        let count = 0
        for (let sheet of document.adoptedStyleSheets) {
          for (let rule of sheet.cssRules) {
            if (rule.cssText.includes('.rmx-pill')) count++
          }
        }
        return count
      })
      expect(pillRuleCount).toBe(1)

      // Uppercase </STYLE> and flush-marker mXSS payloads inside <style data-rmx-style> stay safe
      await page.goto(`${baseUrl}/security`)
      await expect(page.locator('[data-escaped-style]')).toHaveCSS('color', 'rgb(30, 110, 50)')
      expect(await page.evaluate(() => (window as ConformanceWindow).__xss)).toBeUndefined()
    })

    test('27. CSP nonce continuity translates single-shared nonces (including streamed templates), honors Report-Only only when enforcing CSP is absent, enforces precedence and cross-directive isolation, and blocks forged meta nonces', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/csp-start`)
      let bootId = await waitForRuntime(page)

      // 1. Enforcing CSP with single shared nonce `next222` (shell + streamed template)
      await page.locator('#go-csp-next').click()
      await expect(page.locator('[data-csp-next]')).toBeVisible()
      await expect(page.locator('[data-csp-streamed]')).toBeVisible()
      await expect(page.locator('[data-csp-bad]')).toBeVisible()
      expect(await waitForRuntime(page)).toBe(bootId)

      // Incoming meta[name="rmx-nonce"] stripped; boot nonce never overwritten
      let metas = await page.evaluate(() =>
        [...document.querySelectorAll('meta[name="rmx-nonce"]')].map(
          (m) => (m as HTMLMetaElement).nonce || m.getAttribute('nonce') || '',
        ),
      )
      expect(metas.length).toBeLessThanOrEqual(1)
      for (let m of metas) expect(m).toBe('doc111')

      // Matching shell & streamed template styles translated to doc111 and applied under CSP
      await expect(page.locator('[data-csp-next]')).toHaveCSS('color', 'rgb(0, 128, 0)')
      await expect(page.locator('[data-csp-streamed]')).toHaveCSS('color', 'rgb(0, 90, 180)')

      // Mismatched style nonce (`evil999`) was NOT translated and did not apply
      await expect(page.locator('[data-csp-bad]')).not.toHaveCSS('color', 'rgb(255, 0, 0)')

      // 2. Content-Security-Policy-Report-Only fallback when enforcing CSP header is absent
      await page.goto(`${baseUrl}/csp-start`)
      let bootIdRo = await waitForRuntime(page)
      await page.locator('#go-csp-report-only').click()
      await expect(page.locator('[data-csp-ro]')).toBeVisible()
      await expect(page.locator('[data-csp-ro]')).toHaveCSS('color', 'rgb(0, 128, 64)')
      expect(await waitForRuntime(page)).toBe(bootIdRo)

      // 3. Dual header: enforcing CSP WITHOUT nonce + Report-Only WITH nonce MUST NOT fall back to Report-Only
      await page.goto(`${baseUrl}/csp-start`)
      let bootIdDual = await waitForRuntime(page)
      await page.locator('#go-csp-dual-header').click()
      await expect(page.locator('[data-csp-dual]')).toBeVisible()
      await expect(page.locator('[data-csp-dual]')).not.toHaveCSS('color', 'rgb(180, 30, 180)')
      expect(await waitForRuntime(page)).toBe(bootIdDual)

      // 4. Directive precedence: script-src-elem 'none' / style-src-elem 'none' shadows script-src/style-src nonces
      await page.goto(`${baseUrl}/csp-start`)
      let bootIdPrec = await waitForRuntime(page)
      await page.locator('#go-csp-precedence').click()
      await expect(page.locator('[data-csp-prec]')).toBeVisible()
      await expect(page.locator('[data-csp-prec]')).not.toHaveCSS('color', 'rgb(190, 60, 20)')
      expect(await waitForRuntime(page)).toBe(bootIdPrec)

      // 5. Cross-directive isolation: style-only nonce (script-src 'none') must NOT promote
      await page.goto(`${baseUrl}/csp-start`)
      let bootIdCross = await waitForRuntime(page)
      await page.locator('#go-csp-cross-directive').click()
      await expect(page.locator('[data-csp-cross]')).toBeVisible()
      await expect(page.locator('[data-csp-cross]')).not.toHaveCSS('color', 'rgb(170, 20, 90)')
      expect(await waitForRuntime(page)).toBe(bootIdCross)

      // 6. Ambiguous CSP (distinct nonces across directives) leaves incoming nonces untouched
      await page.goto(`${baseUrl}/csp-start`)
      let bootIdAmb = await waitForRuntime(page)
      await page.locator('#go-csp-ambiguous').click()
      await expect(page.locator('[data-csp-ambiguous]')).toBeVisible()
      await expect(page.locator('[data-csp-ambiguous]')).not.toHaveCSS('color', 'rgb(200, 50, 50)')
      expect(await waitForRuntime(page)).toBe(bootIdAmb)

      // 7. Boot WITHOUT nonce + incoming forged <meta name="rmx-nonce" nonce="evil">: stripped and ignored
      await page.goto(`${baseUrl}/nav-a`)
      let bootIdNoNonce = await waitForRuntime(page)
      await page.locator('#go-forged-meta').click()
      await expect(page.locator('[data-forged-meta]')).toBeVisible()
      await expect(page.locator('meta[name="rmx-nonce"]')).toHaveCount(0)
      expect(await waitForRuntime(page)).toBe(bootIdNoNonce)
    })
  })

  test.describe('Security & Delimiter Safety (§4.3, §5.2, §6.1)', () => {
    test('28. Escapes </ScRiPt> and <!-- in data-rmx-data, preserves nested <template>, and neutralizes literal template-end sentinels on initial load and fetch() streams', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()

      // Verify raw wire escaping directly over HTTP (§6.1 \u003c and §8.3 \3C/style)
      let rawRes = await fetch(`${baseUrl}/security`)
      expect(rawRes.ok).toBe(true)
      let rawHtml = await rawRes.text()
      expect(rawHtml).toContain('\\u003c/ScRiPt>')
      expect(rawHtml).toContain('\\3C/STYLE')

      await page.goto(`${baseUrl}/security`)
      await expect(page.locator('#echo-box')).toHaveAttribute('data-echoed', 'true')

      // Exact mixed-case XSS payload round-tripped cleanly into handle.props without executing script
      await expect(page.locator('#echo-box')).toHaveText(
        '</ScRiPt><script>window.__xss=1</script><!--',
      )
      expect(await page.evaluate(() => (window as ConformanceWindow).__xss)).toBeUndefined()

      // Initial streaming: nested <template> containing literal <!--rmx:template-end--></template> survived
      await expect(page.locator('#tpl-section [data-after-tpl]')).toHaveText('After Inner Template')
      await expect(page.locator('#tpl-section [data-after-sentinel]')).toHaveText(
        'After Sanitized Sentinel',
      )
      let innerTplHtml = await page.evaluate(
        () => (document.getElementById('user-inner-tpl') as HTMLTemplateElement | null)?.innerHTML,
      )
      expect(innerTplHtml).toContain('<span>Inner Template Content</span>')

      // Over fetch() streaming reload: literal <!--rmx:template-end--></template> inside nested <template> does NOT truncate
      await page.locator('#reload-security-stream').click()
      await expect(page.locator('#security-fetch-wrap [data-fetch-after-sentinel]')).toHaveText(
        'Fetch After Sanitized Sentinel',
      )
      let fetchInnerTplHtml = await page.evaluate(
        () =>
          (document.getElementById('fetch-user-inner-tpl') as HTMLTemplateElement | null)
            ?.innerHTML,
      )
      expect(fetchInnerTplHtml).toContain('<span>Fetch Inner Template</span>')
      expect(await page.evaluate(() => (window as ConformanceWindow).__xss)).toBeUndefined()
    })
  })
})
