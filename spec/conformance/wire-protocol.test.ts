import * as http from 'node:http'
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
  integrity: string | null
  referrerPolicy: string | null
}

interface ObservedPreloadLink {
  pathname: string
  nonce: string
}

interface ConformanceWindow extends Window {
  __rmx?: {
    app?: {
      frames?: {
        get(name: string): { reload(): Promise<void> } | undefined
      }
    }
    bootId: string
    errors: string[]
    ready: Promise<void>
  }
  __seenPrefetches?: ObservedPrefetchLink[]
  __seenPrefetchPriorities?: Array<{ pathname: string; priority: string | undefined }>
  __seenFetchCalls?: Array<{ url: string; mode: string | undefined; priority: string | undefined }>
  __seenPreloads?: ObservedPreloadLink[]
  __seenImportMapMutations?: string[]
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
    let walker = document.createTreeWalker(document, NodeFilter.SHOW_COMMENT)
    while (walker.nextNode()) {
      if (/^\s*rmx:flush\s+(document|fragment)\s*$/.test(walker.currentNode.nodeValue ?? ''))
        return true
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

      // Spy on window.fetch to verify the client strips url.hash before issuing the wire request
      await page.evaluate(() => {
        let calls: Array<{ url: string; mode: string | undefined; priority: string | undefined }> =
          []
        ;(window as ConformanceWindow).__seenFetchCalls = calls
        let origFetch = window.fetch.bind(window)
        window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
          let rawUrl =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          calls.push({
            url: new URL(rawUrl, document.baseURI).href,
            mode: init?.mode ?? (input instanceof Request ? input.mode : undefined),
            priority: (init as (RequestInit & { priority?: string }) | undefined)?.priority,
          })
          return origFetch(input, init)
        }) as typeof window.fetch
      })

      // Link includes #section-2; wire request strips hash while browser URL preserves it
      await page.locator('#to-b-hash').click()
      await expect(page.locator('[data-page="b"]')).toBeVisible()
      await expect(page).toHaveTitle('Page B')
      await expect(page).toHaveURL(`${baseUrl}/nav-b#section-2`)
      expect(await waitForRuntime(page)).toBe(bootIdA)

      let fetchCalls = await page.evaluate(
        () => (window as ConformanceWindow).__seenFetchCalls ?? [],
      )
      let navBFetch = fetchCalls.find((c) => new URL(c.url).pathname === '/nav-b')
      expect(navBFetch).toBeDefined()
      expect(navBFetch?.url.includes('#')).toBe(false)
      expect(navBFetch?.mode).toBe('same-origin')

      // Stylesheet in <head> was diffed in
      await expect(page.locator('head link[href="/assets/extra.css"]')).toHaveCount(1)

      // Verify wire request headers: Remix-Target omitted on top-frame requests; Referer preserved
      let reqs = await getRecordedRequests()
      let navReq = reqs.find((r) => r.path === '/nav-b')
      expect(navReq).toBeDefined()
      expect(navReq?.headers['accept']).toBe('text/html')
      expect(navReq?.headers['remix-version']).toBe('1')
      expect(navReq?.headers['remix-frame']).toBe('true')
      expect(navReq?.headers['remix-target']).toBeUndefined()
      expect(navReq?.headers['remix-prefetch']).toBeUndefined()
      expect(navReq?.headers['referer']).toContain('/nav-a')

      // Navigate softly back to A: stale Page B stylesheet removed without full reload
      await page.locator('#to-a').click()
      await expect(page.locator('[data-page="a"]')).toBeVisible()
      await expect(page.locator('head link[href="/assets/extra.css"]')).toHaveCount(0)
      expect(await waitForRuntime(page)).toBe(bootIdA)

      // rel="noreferrer" and referrerpolicy="no-referrer" both omit Referer on soft navigation
      await page.locator('#to-b-noreferrer').click()
      await expect(page.locator('[data-page="b"]')).toBeVisible()
      let nrReq = (await getRecordedRequests()).findLast((r) => r.path === '/nav-b')
      expect(nrReq?.headers['referer']).toBeUndefined()
      expect(await waitForRuntime(page)).toBe(bootIdA)

      await page.locator('#to-a').click()
      await expect(page.locator('[data-page="a"]')).toBeVisible()
      await page.locator('#to-b-no-referrer-policy').click()
      await expect(page.locator('[data-page="b"]')).toBeVisible()
      let nrpReq = (await getRecordedRequests()).findLast((r) => r.path === '/nav-b')
      expect(nrpReq?.headers['referer']).toBeUndefined()
      expect(await waitForRuntime(page)).toBe(bootIdA)

      // Cache-Control: no-store navigations always re-fetch fresh HTML (no proprietary client HTML cache)
      await page.locator('#to-a').click()
      await expect(page.locator('[data-page="a"]')).toBeVisible()
      await page.locator('#no-store-link').click()
      await expect(page.locator('[data-no-store-hit="1"]')).toHaveText('Render #1')
      await page.locator('#back-nav-a').click()
      await expect(page.locator('[data-page="a"]')).toBeVisible()
      await page.locator('#no-store-link').click()
      await expect(page.locator('[data-no-store-hit="2"]')).toHaveText('Render #2')
      expect(
        (await getRecordedRequests()).filter((r) => r.path === '/no-store-counter').length,
      ).toBeGreaterThanOrEqual(2)
      await page.locator('#back-nav-a').click()
      await expect(page.locator('[data-page="a"]')).toBeVisible()

      // Browser back/forward preserves hash on top-frame history entries
      await page.locator('#to-b-hash').click()
      await expect(page).toHaveURL(`${baseUrl}/nav-b#section-2`)
      await page.goBack()
      await expect(page).toHaveURL(`${baseUrl}/nav-a`)
      await page.goForward()
      await expect(page).toHaveURL(`${baseUrl}/nav-b#section-2`)
      expect(await waitForRuntime(page)).toBe(bootIdA)

      // Response omitting Remix-Version commits softly without reloading
      await page.locator('#to-a').click()
      await expect(page.locator('[data-page="a"]')).toBeVisible()
      await page.locator('#to-no-version').click()
      await expect(page.locator('[data-no-version]')).toHaveText('No Version OK')
      expect(await waitForRuntime(page)).toBe(bootIdA)

      // Standalone Remix-Document: true (without Remix-Target) forces full browser load
      await page.goto(`${baseUrl}/nav-a`)
      let bootIdDoc = await waitForRuntime(page)
      await page.locator('#standalone-doc-reload').click()
      await expect(page.locator('[data-standalone-reloaded]')).toHaveText('Standalone Reloaded')
      await expect(page).toHaveURL(`${baseUrl}/standalone-doc-reload`)
      expect(await waitForRuntime(page)).not.toBe(bootIdDoc)

      // data-rmx-document opt-out triggers full browser document load
      await page.goto(`${baseUrl}/nav-a`)
      let bootIdHard = await waitForRuntime(page)
      await page.locator('#to-hard').click()
      await expect(page).toHaveURL(`${baseUrl}/nav-b?hard=1`)
      expect(await waitForRuntime(page)).not.toBe(bootIdHard)

      // Incompatible Remix-Version: 2 on named-frame response also forces full browser reload
      await page.goto(`${baseUrl}/nav-a`)
      let bootIdFrameSkew = await waitForRuntime(page)
      await page.locator('#frame-skew-link').click()
      await expect(page.locator('[data-v2]')).toHaveText('V2 Page')
      await expect(page).toHaveURL(`${baseUrl}/version-skew`)
      expect(await page.evaluate(() => (window as ConformanceWindow).__rmx?.bootId)).not.toBe(
        bootIdFrameSkew,
      )

      // Incompatible Remix-Version: 2 aborts soft commit and triggers full document load (also after redirect)
      await page.goto(`${baseUrl}/nav-a`)
      let bootIdSkew = await waitForRuntime(page)
      await page.locator('#to-redirect-skew').click()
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
      expect(postReq?.headers['accept']).toBe('text/html')
      expect(postReq?.headers['remix-version']).toBe('1')
      expect(postReq?.headers['remix-frame']).toBe('true')
      expect(postReq?.headers['remix-target']).toBe('notes')
      expect(postReq?.headers['remix-prefetch']).toBeUndefined()
      expect(postReq?.headers['referer']).toContain('/forms')
      expect(postReq?.headers['content-type']).toContain('application/x-www-form-urlencoded')

      // Form rel="noreferrer" and referrerpolicy="no-referrer" omit Referer
      await page.locator('#form-noreferrer-btn').click()
      await expect(page.locator('#notes-list')).toContainText('NoRef Form')
      let formNrReq = (await getRecordedRequests()).findLast((r) => r.path === '/forms/notes')
      expect(formNrReq?.headers['referer']).toBeUndefined()

      await page.locator('#form-no-referrer-policy-btn').click()
      await expect(page.locator('#notes-list')).toContainText('NoRefPolicy Form')
      let formNrpReq = (await getRecordedRequests()).findLast((r) => r.path === '/forms/notes')
      expect(formNrpReq?.headers['referer']).toBeUndefined()

      // Soft breakout via Remix-Target: _top (no full reload, URL + browser history update to /login?soft=1)
      await page.locator('#expired-soft-btn').click()
      await expect(page.locator('[data-login-page]')).toBeVisible()
      await expect(page).toHaveURL(`${baseUrl}/login?soft=1`)
      expect(await waitForRuntime(page)).toBe(bootId)
      await page.goBack()
      await expect(page).toHaveURL(`${baseUrl}/forms`)
      expect(await waitForRuntime(page)).toBe(bootId)

      // Top-frame POST 303 redirect commits softly and updates URL/history
      await page.locator('#top-post-redir-btn').click()
      await expect(page).toHaveURL(`${baseUrl}/nav-b?from=top-post`)
      await expect(page.locator('[data-page="b"]')).toBeVisible()
      expect(await waitForRuntime(page)).toBe(bootId)
      await page.goBack()
      await expect(page).toHaveURL(`${baseUrl}/forms`)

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

      // 201 Created text/html commits into target frame
      await page.locator('#btn-201').click()
      await expect(page.locator('#val-content')).toHaveText('Created 201 HTML')
      await expect(page.locator('#val-content')).toHaveAttribute('data-status-201', '')
      expect(await getErrorCount(page)).toBe(0)

      // Non-followed 300 text/html commits into target frame
      await page.locator('#btn-300').click()
      await expect(page.locator('#val-content')).toHaveText('Status 300 HTML')
      await expect(page.locator('#val-content')).toHaveAttribute('data-status-300', '')
      expect(await getErrorCount(page)).toBe(0)

      // 500 text/html fails cleanly: verify Content-Type was text/html, DOM preserved, error reported
      let errsBefore500 = await getErrorCount(page)
      let res500Promise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/forms/fail-500',
      )
      await page.locator('#btn-500').click()
      let res500 = await res500Promise
      expect(res500.status()).toBe(500)
      expect(res500.headers()['content-type']?.toLowerCase()).toContain('text/html')
      await expect.poll(() => getErrorCount(page)).toBe(errsBefore500 + 1)
      await expect(page.locator('#val-content')).toHaveText('Status 300 HTML')

      // Non-HTML 200 (application/json), missing Content-Type, and 404 non-HTML fail cleanly
      let errsBeforeJson = await getErrorCount(page)
      await page.locator('#btn-json').click()
      await expect.poll(() => getErrorCount(page)).toBe(errsBeforeJson + 1)
      await expect(page.locator('#val-content')).toHaveText('Status 300 HTML')

      await page.locator('#btn-no-ct').click()
      await expect.poll(() => getErrorCount(page)).toBe(errsBeforeJson + 2)
      await expect(page.locator('#val-content')).toHaveText('Status 300 HTML')

      await page.locator('#btn-404-json').click()
      await expect.poll(() => getErrorCount(page)).toBe(errsBeforeJson + 3)
      await expect(page.locator('#val-content')).toHaveText('Status 300 HTML')

      // ETag conditional revalidation (200 then 304 Not Modified served via browser HTTP cache)
      await page.locator('#load-etag').click()
      await expect(page.locator('#val-content')).toHaveText('ETag V1')
      let revalidated = page.waitForResponse(`${baseUrl}/frames/etag-frame`)
      await page.locator('#load-etag').click()
      expect(await (await revalidated).finished()).toBeNull()
      await expect(page.locator('#val-content')).toHaveText('ETag V1')
      let etagReqs = (await getRecordedRequests()).filter((r) => r.path === '/frames/etag-frame')
      expect(etagReqs.some((r) => r.headers['if-none-match'] === '"etag-v1"')).toBe(true)

      // Cache-Control: no-store fragment always re-fetches fresh HTML on every reload
      await page.locator('#load-no-store').click()
      await expect(page.locator('#val-content')).toHaveAttribute('data-no-store-hit', /^\d+$/)
      let firstHit = await page.locator('#val-content').getAttribute('data-no-store-hit')
      await page.locator('#load-no-store').click()
      await expect(page.locator('#val-content')).toHaveAttribute(
        'data-no-store-hit',
        String(Number(firstHit) + 1),
      )

      // Empty 200 text/html clears the target frame without error or full reload
      let errsBeforeEmpty = await getErrorCount(page)
      await page.locator('#btn-empty').click()
      await expect(page.locator('#val-content')).toHaveCount(0)
      expect(await getErrorCount(page)).toBe(errsBeforeEmpty)
      expect(await waitForRuntime(page)).toBe(bootId)

      // GET form serializes multi-value fields and submitter name/value into query string;
      // submitter formmethod/formenctype/formaction overrides work
      await page.locator('#search-q').evaluate((input) => {
        if (!(input instanceof HTMLInputElement) || !input.form) throw new Error('Missing GET form')
        input.form.action = '/frames/search?stale=1'
      })
      await page.locator('#search-q').fill('remix wire')
      await page.locator('#btn-get').click()
      await expect(page.locator('#search-result')).toHaveText('Query: remix wire')
      let rawQuery = await page.locator('#search-result').getAttribute('data-raw-query')
      let entries = new URLSearchParams(rawQuery ?? '')
      expect(entries.has('stale')).toBe(false)
      expect(entries.getAll('tag')).toEqual(['a', 'b'])
      expect(entries.getAll('act')).toEqual(['go'])

      await page.locator('#btn-get-post-override').click()
      await expect(page.locator('#search-box-wrap #tp-result')).toHaveAttribute(
        'data-is-text-plain',
        'true',
      )
      let overrideRaw = JSON.parse(
        (await page.locator('#search-box-wrap #tp-result').getAttribute('data-raw-body')) ?? '""',
      ) as string
      expect(overrideRaw).toContain('ov=yes\r\n')

      // multipart/form-data form sends Content-Type with boundary= and uploaded file bytes
      await page.locator('#mp-title').fill('Hello Multipart')
      await page.locator('#mp-file').setInputFiles({
        name: 'hello.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('file-bytes'),
      })
      await page.locator('#btn-mp').click()
      await expect(page.locator('#mp-result')).toHaveAttribute('data-is-multipart', 'true')
      await expect(page.locator('#mp-result')).toHaveAttribute('data-has-boundary', 'true')
      await expect(page.locator('#mp-result')).toHaveAttribute('data-has-filename', 'true')
      await expect(page.locator('#mp-result')).toHaveAttribute('data-file-body', 'file-bytes')
      await expect(page.locator('#mp-result')).toHaveText('Multipart: Hello Multipart')
      let mpReq = (await getRecordedRequests()).findLast((r) => r.path === '/forms/multipart')
      expect(mpReq?.headers['content-type']).toMatch(/^multipart\/form-data;\s*boundary=/i)

      // text/plain form sends Content-Type: text/plain with exact CRLF normalization (no \r\r\n) and multiple fields
      await page.locator('#tp-body').evaluate((el) => {
        ;(el as HTMLTextAreaElement).value = 'a\rb\r\nc\nd'
      })
      await page.locator('#btn-tp').click()
      await expect(page.locator('#tp-box-wrap #tp-result')).toHaveAttribute(
        'data-is-text-plain',
        'true',
      )
      await expect(page.locator('#tp-box-wrap #tp-result')).toHaveAttribute('data-has-crlf', 'true')
      let tpRaw = JSON.parse(
        (await page.locator('#tp-box-wrap #tp-result').getAttribute('data-raw-body')) ?? '""',
      ) as string
      expect(tpRaw).toBe('msg=a\r\nb\r\nc\r\nd\r\nextra=val\r\n')
      let tpReq = (await getRecordedRequests()).findLast((r) => r.path === '/forms/text-plain')
      expect(tpReq?.headers['content-type']?.toLowerCase()).toBe('text/plain')
      expect(await waitForRuntime(page)).toBe(bootId)

      // Top-frame status codes: 404 HTML commits; 500 text/html, JSON, and missing Content-Type reject preserving URL & DOM
      await page.goto(`${baseUrl}/nav-a`)
      let topBootId = await waitForRuntime(page)
      let topErrs = await getErrorCount(page)
      let top500Promise = page.waitForResponse((res) => new URL(res.url()).pathname === '/top-500')
      await page.locator('#top-500-link').click()
      let top500Res = await top500Promise
      expect(top500Res.status()).toBe(500)
      expect(top500Res.headers()['content-type']?.toLowerCase()).toContain('text/html')
      await expect.poll(() => getErrorCount(page)).toBe(topErrs + 1)
      await expect(page).toHaveURL(`${baseUrl}/nav-a`)
      await expect(page.locator('[data-page="a"]')).toBeVisible()

      await page.locator('#top-json-link').click()
      await expect.poll(() => getErrorCount(page)).toBe(topErrs + 2)
      await expect(page).toHaveURL(`${baseUrl}/nav-a`)

      await page.locator('#top-no-ct-link').click()
      await expect.poll(() => getErrorCount(page)).toBe(topErrs + 3)
      await expect(page).toHaveURL(`${baseUrl}/nav-a`)

      await page.locator('#top-404-link').click()
      await expect(page.locator('[data-top-404]')).toHaveText('Top 404 Page')
      await expect(page).toHaveURL(`${baseUrl}/top-404`)
      expect(await waitForRuntime(page)).toBe(topBootId)
    })

    test('4. Vary: Remix-Target and Vary: Remix-Frame isolate cached variants at the same URL', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.addInitScript(() => {
        let priorities: Array<{ pathname: string; priority: string | undefined }> = []
        ;(window as ConformanceWindow).__seenPrefetchPriorities = priorities
        let origFetch = window.fetch.bind(window)
        window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
          let rawUrl =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          let headers = new Headers(
            init?.headers ?? (input instanceof Request ? input.headers : undefined),
          )
          if (headers.get('Remix-Prefetch') === 'true') {
            priorities.push({
              pathname: new URL(rawUrl, document.baseURI).pathname,
              priority: (init as (RequestInit & { priority?: string }) | undefined)?.priority,
            })
          }
          return origFetch(input, init)
        }) as typeof window.fetch
      })
      await page.goto(`${baseUrl}/vary-start`)
      let bootId = await waitForRuntime(page)

      // Hover sidebar link to prefetch /shared-variant with Remix-Target: sidebar and priority: "low"
      let prefetchResPromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/shared-variant',
      )
      await page.locator('#prefetch-sidebar').hover()
      let prefetchRes = await prefetchResPromise
      await prefetchRes.finished()
      expect(
        prefetchRes
          .headers()
          ['vary']?.toLowerCase()
          .split(',')
          .map((name) => name.trim()),
      ).toContain('remix-target')

      let prefetchReqs = (await getRecordedRequests()).filter((r) => r.path === '/shared-variant')
      let sidebarPrefetchReq = prefetchReqs.find((r) => r.headers['remix-prefetch'] === 'true')
      expect(sidebarPrefetchReq?.headers['accept']).toBe('text/html')
      expect(sidebarPrefetchReq?.headers['remix-version']).toBe('1')
      expect(sidebarPrefetchReq?.headers['remix-frame']).toBe('true')
      expect(sidebarPrefetchReq?.headers['remix-target']).toBe('sidebar')
      let varyPriorities = await page.evaluate(
        () => (window as ConformanceWindow).__seenPrefetchPriorities ?? [],
      )
      expect(
        varyPriorities.some((p) => p.pathname === '/shared-variant' && p.priority === 'low'),
      ).toBe(true)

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
      expect(
        frameVaryRes
          .headers()
          ['vary']?.toLowerCase()
          .split(',')
          .map((name) => name.trim()),
      ).toContain('remix-frame')
      await expect(page.locator('[data-frame-vary="fragment"]')).toHaveText('Frame Vary Fragment')

      await page.goto(`${baseUrl}/frame-vary`)
      await expect(page.locator('[data-frame-vary="document"]')).toHaveText('Frame Vary Document')
      await expect(page.locator('[data-frame-vary="fragment"]')).toHaveCount(0)
    })

    test('5. Server-to-server subrequests filter headers same-origin, delete Remix-Target when unnamed, enforce strict allowlist cross-origin, follow redirects safely, and enforce SSRF protection', async () => {
      let baseUrl = getBaseUrl()
      let outerUrl = `${baseUrl}/private?secret=42`

      // Send a raw HTTP/1.1 chunked POST via node:http so ALL 19 hop-by-hop/conditional/body headers,
      // Connection-nominated headers, Proxy-Authenticate, and arbitrary Sec-Fetch-* headers are exercised
      let sameUrl = new URL(
        `${baseUrl}/subrequest-headers?outer=${encodeURIComponent(outerUrl)}&target=embedded&envelope=1`,
      )
      let sameRaw = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        let req = http.request(
          sameUrl,
          {
            method: 'POST',
            headers: {
              Cookie: 'sid=secret',
              Authorization: 'Bearer tok-1',
              'X-App-Trace': 'trace-42',
              Connection: 'X-Custom-Hop, Keep-Alive',
              'X-Custom-Hop': 'must-be-stripped',
              'Keep-Alive': 'timeout=5',
              TE: 'trailers',
              Upgrade: 'h2c',
              Expect: 'custom-expect',
              'Transfer-Encoding': 'chunked',
              'Proxy-Authenticate': 'Basic realm="proxy"',
              'Proxy-Authorization': 'Basic c2VjcmV0',
              'Proxy-Connection': 'keep-alive',
              'If-Match': '"m1"',
              'If-None-Match': '"etag-1"',
              'If-Modified-Since': 'Wed, 21 Oct 2015 07:28:00 GMT',
              'If-Range': '"r1"',
              'If-Unmodified-Since': 'Wed, 21 Oct 2015 07:28:00 GMT',
              Range: 'bytes=0-10',
              'Content-Type': 'application/json',
              'Content-Encoding': 'gzip',
              'Content-Language': 'en-US',
              'Content-Location': '/alt',
              Trailer: 'Expires',
              'Sec-Fetch-Mode': 'navigate',
              'Sec-Fetch-Site': 'same-origin',
              'Sec-Fetch-Dest': 'document',
              'Sec-Fetch-User': '?1',
              'Sec-Fetch-Storage-Access': 'active',
              'Remix-Version': '99',
              'Remix-Frame': 'false',
              'Remix-Top-Frame-Src': 'https://evil.test/spoof',
            },
          },
          (res) => {
            let chunks: Buffer[] = []
            res.on('data', (chunk: Buffer) => chunks.push(chunk))
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            )
          },
        )
        req.on('error', reject)
        req.write('outer-post-body-must-not-forward')
        req.end()
      })
      expect(sameRaw.status, `POST ${sameUrl.href} failed with HTTP ${sameRaw.status}`).toBe(200)
      let sameEnvelope = JSON.parse(sameRaw.body) as {
        method: string
        body: string
        headers: Record<string, string>
      }
      expect(sameEnvelope.method).toBe('GET')
      expect(sameEnvelope.body).toBe('')
      let same = sameEnvelope.headers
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
        'connection',
        'x-custom-hop',
        'keep-alive',
        'te',
        'upgrade',
        'expect',
        'transfer-encoding',
        'host',
        'content-length',
        'proxy-authenticate',
        'proxy-authorization',
        'proxy-connection',
        'if-match',
        'if-none-match',
        'if-modified-since',
        'if-range',
        'if-unmodified-since',
        'range',
        'content-type',
        'content-encoding',
        'content-language',
        'content-location',
        'trailer',
        'sec-fetch-mode',
        'sec-fetch-site',
        'sec-fetch-dest',
        'sec-fetch-user',
        'sec-fetch-storage-access',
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

      // Cross-origin POST subrequest coerces to GET, drops body, and sends ONLY the 5 allowlisted headers
      let crossUrl = `${baseUrl}/subrequest-headers?outer=${encodeURIComponent(outerUrl)}&target=embedded&cross=1&envelope=1`
      let crossRes = await fetch(crossUrl, {
        method: 'POST',
        body: 'cross-origin-post-body',
        headers: {
          Cookie: 'sid=secret',
          Authorization: 'Bearer top-secret',
          'X-App-Trace': 'trace-42',
          'Accept-Language': 'en-US',
        },
      })
      expect(crossRes.ok, `POST ${crossUrl} failed with HTTP ${crossRes.status}`).toBe(true)
      let crossEnv = (await crossRes.json()) as {
        method: string
        body: string
        headers: Record<string, string>
      }
      expect(crossEnv.method).toBe('GET')
      expect(crossEnv.body).toBe('')
      let cross = crossEnv.headers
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

      // Same-origin -> same-origin redirect retains credentials and Remix-Top-Frame-Src across all 5 redirect statuses
      for (let statusCode of [301, 302, 303, 307, 308]) {
        let sameRedirRes = await fetch(
          `${baseUrl}/subrequest-headers?outer=${encodeURIComponent(outerUrl)}&target=embedded&redirect=${statusCode}&envelope=1`,
          {
            headers: {
              Cookie: 'sid=secret',
              Authorization: 'Bearer top-secret',
            },
          },
        )
        expect(sameRedirRes.ok).toBe(true)
        let sameRedirEnv = (await sameRedirRes.json()) as {
          statusFollowed: number
          headers: Record<string, string>
        }
        expect(sameRedirEnv.statusFollowed).toBe(statusCode)
        expect(sameRedirEnv.headers['cookie']).toBe('sid=secret')
        expect(sameRedirEnv.headers['authorization']).toBe('Bearer top-secret')
        expect(sameRedirEnv.headers['remix-top-frame-src']).toBe(outerUrl)
      }

      // Same-origin -> different-port (strict (scheme, host, port)) and cross-origin redirects strip secrets
      for (let mode of ['cross', 'port', 'bounce']) {
        let redirectRes = await fetch(
          `${baseUrl}/subrequest-headers?outer=${encodeURIComponent(outerUrl)}&target=embedded&redirect=${mode}`,
          {
            headers: {
              Cookie: 'sid=secret',
              Authorization: 'Bearer top-secret',
              'X-App-Trace': 'trace-42',
            },
          },
        )
        expect(redirectRes.ok).toBe(true)
        let redirected = (await redirectRes.json()) as Record<string, string>
        expect(Object.keys(redirected).sort()).toEqual([
          'accept',
          'accept-encoding',
          'remix-frame',
          'remix-target',
          'remix-version',
        ])
      }

      // Bounded redirect cap (RECOMMENDED: 20) rejects redirect loops
      let loopRes = await fetch(
        `${baseUrl}/subrequest-headers?outer=${encodeURIComponent(outerUrl)}&redirect=loop`,
      )
      expect(loopRes.status).toBeGreaterThanOrEqual(500)

      // A missing route or a blanket denial must not pass the destination policy checks.
      let allowed = await fetch(`${baseUrl}/subrequest-ssrf?src=https%3A%2F%2Fexample.com%2F`)
      expect(allowed.status).toBe(200)
      for (let badSrc of [
        'file:///etc/passwd',
        'ftp://example.com/secret',
        'http://169.254.169.254/latest/meta-data/',
        'http://127.0.0.1/',
        'http://[::1]/',
        'http://10.0.0.1/internal',
        'http://192.168.1.1/admin',
      ]) {
        let ssrfRes = await fetch(`${baseUrl}/subrequest-ssrf?src=${encodeURIComponent(badSrc)}`)
        expect(ssrfRes.status, `Policy must reject ${badSrc}`).toBe(403)
      }
      let ssrfRedirRes = await fetch(
        `${baseUrl}/subrequest-headers?outer=${encodeURIComponent(outerUrl)}&redirect=ssrf`,
      )
      expect(ssrfRedirRes.status).toBe(403)
    })
  })

  test.describe('HTML Payload Layout, Flush Markers & Streaming Frames (§4–§5)', () => {
    test('6. Initial document validates wire layout, flushes shell before pending frame resolves, strips flush markers, and removes consumed data-rmx-data', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()

      // Validate raw HTTP document wire layout (§3.3, §4.1, §4.2, §5.1, Appendix A)
      let rawRes = await fetch(`${baseUrl}/`)
      expect(rawRes.ok).toBe(true)
      expect(rawRes.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()).toBe(
        'text/html',
      )
      expect(rawRes.headers.get('Remix-Version')).toBe('1')
      let rawHtml = await rawRes.text()
      expect(rawHtml.trimStart()).toMatch(/^<!doctype html>/i)
      let headEnd = rawHtml.toLowerCase().indexOf('</head>')
      let bodyEnd = rawHtml.toLowerCase().indexOf('</body>')
      let headSlice = rawHtml.slice(0, headEnd)
      expect(headSlice).toContain('data-rmx-import-map')
      expect(headSlice).toContain('data-rmx-module-preload')
      expect(headSlice).toContain('data-rmx-style')
      let dataIdx = rawHtml.indexOf('data-rmx-data')
      expect(dataIdx).toBeGreaterThan(headEnd)
      expect(dataIdx).toBeLessThan(bodyEnd)
      expect(rawHtml).toContain('<!-- rmx:flush document -->')

      // Appendix A: server deduplicates generated modulepreload and stylesheet tags across shared manifest entries
      let preloadHrefs = [
        ...headSlice.matchAll(/<link[^>]*data-rmx-module-preload[^>]*href="([^"]+)"/gi),
      ].map((m) => m[1])
      expect(preloadHrefs.length).toBeGreaterThan(0)
      expect(new Set(preloadHrefs).size).toBe(preloadHrefs.length)
      let sheetHrefs = [
        ...headSlice.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/gi),
      ].map((m) => m[1])
      expect(new Set(sheetHrefs).size).toBe(sheetHrefs.length)

      // §5.1: validate raw wire JSON schema in <script data-rmx-data> for resolved/pending/lazy frames
      let dataMatch = rawHtml.match(/<script[^>]*data-rmx-data[^>]*>([\s\S]*?)<\/script>/i)
      expect(dataMatch).not.toBeNull()
      let rawEnvelope = JSON.parse(dataMatch![1]) as {
        f?: Record<string, { status: string; src: string; name?: string; fallback?: boolean }>
      }
      let frameEntries = Object.values(rawEnvelope.f ?? {})
      expect(frameEntries.some((f) => f.status === 'resolved' && f.src.startsWith('/'))).toBe(true)
      expect(
        frameEntries.some((f) => f.status === 'pending' && f.fallback === true && Boolean(f.src)),
      ).toBe(true)
      expect(
        frameEntries.some((f) => f.status === 'lazy' && f.fallback === true && Boolean(f.src)),
      ).toBe(true)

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

      // Verify raw buffered responses genuinely omit flush markers and use leading <head> prefix
      let rawBufDoc = await (await fetch(`${baseUrl}/buffered-doc`)).text()
      expect(rawBufDoc).not.toMatch(/<!--\s*rmx:flush\b/i)
      let rawHtmlOnly = await (await fetch(`${baseUrl}/buffered-doc-html-only`)).text()
      expect(rawHtmlOnly).not.toMatch(/<!--\s*rmx:flush\b/i)
      expect(rawHtmlOnly.trimStart()).toMatch(/^<html\b/i)
      expect(rawHtmlOnly.toLowerCase()).not.toContain('<!doctype')
      let rawBufHead = await (await fetch(`${baseUrl}/frames/buffered-head`)).text()
      expect(rawBufHead).not.toMatch(/<!--\s*rmx:flush\b/i)
      expect(rawBufHead.trimStart().toLowerCase().startsWith('<head>')).toBe(true)
      let rawBufPlain = await (await fetch(`${baseUrl}/frames/buffered-plain`)).text()
      expect(rawBufPlain).not.toMatch(/<!--\s*rmx:flush\b/i)

      await page.goto(`${baseUrl}/buffered-start`)
      let bootId = await waitForRuntime(page)

      // Buffered document navigation (no <!-- rmx:flush document --> marker)
      await page.locator('#go-buffered-doc').click()
      await expect(page.locator('[data-buffered-doc]')).toHaveText('Buffered Document')
      await expect(page).toHaveTitle('Buffered Doc')
      expect(await waitForRuntime(page)).toBe(bootId)

      // Observe document.head to confirm leading <head> modulepreload is actually injected into <head>
      await page.evaluate(() => {
        let seen: ObservedPreloadLink[] = []
        ;(window as ConformanceWindow).__seenPreloads = seen
        let obs = new MutationObserver((records) => {
          for (let rec of records) {
            for (let node of rec.addedNodes) {
              if (node instanceof HTMLLinkElement && node.hasAttribute('data-rmx-module-preload')) {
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

      // Buffered fragment with leading <head> carrying style, modulepreload, and delta import map
      await page.locator('#load-head-fragment').click()
      await expect(page.locator('[data-head-fragment]')).toHaveText('Fragment With Head')
      await expect(page.locator('[data-head-fragment]')).toHaveCSS('color', 'rgb(120, 40, 160)')
      await expect(page.locator('[data-head-frag-echo]')).toHaveAttribute('data-echoed', 'true')
      await expect
        .poll(() =>
          page.evaluate(() =>
            ((window as ConformanceWindow).__seenPreloads ?? []).some(
              (p) => p.pathname === '/assets/counter.js',
            ),
          ),
        )
        .toBe(true)
      expect(await waitForRuntime(page)).toBe(bootId)

      // Leading <head> resources must not leak into fragment DOM
      await expect(page.locator('#buffered-frame-wrap head')).toHaveCount(0)
      await expect(page.locator('#buffered-frame-wrap style[data-rmx-style]')).toHaveCount(0)
      await expect(page.locator('#buffered-frame-wrap link[data-rmx-module-preload]')).toHaveCount(
        0,
      )
      await expect(page.locator('#buffered-frame-wrap script[data-rmx-import-map]')).toHaveCount(0)

      // Plain buffered fragment without leading <head> or flush marker
      await page.locator('#load-plain-fragment').click()
      await expect(page.locator('[data-plain-fragment]')).toHaveText('Plain Buffered Fragment')

      // Streaming fragment with leading <head> + flush marker + pending template
      await page.locator('#load-stream-head-fragment').click()
      await expect(page.locator('[data-stream-head-ready]')).toHaveText('Stream Head Ready')
      await expect(page.locator('[data-stream-head-ready]')).toHaveCSS('color', 'rgb(15, 130, 95)')
      await expect(page.locator('#buffered-frame-wrap head')).toHaveCount(0)

      // Buffered <HTML> document without <!DOCTYPE> inferred as document layout
      await page.locator('#go-buffered-html-only').click()
      await expect(page.locator('[data-html-only-doc]')).toHaveText('HTML Only Document')
      await expect(page).toHaveTitle('HTML Only Doc')
      expect(await waitForRuntime(page)).toBe(bootId)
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

      // Empty-fallback and text-only (element-free) lazy frames fetch immediately without scrolling
      await expect(page.locator('[data-empty-lazy-loaded]')).toHaveText('Empty Fallback Lazy Ready')
      await expect(page.locator('[data-text-lazy-loaded]')).toHaveText('Text Fallback Lazy Ready')

      await expect(page.locator('[data-lazy-fallback]')).toBeAttached()
      await expect(page.locator('[data-lazy-loaded]')).toHaveCount(0)

      let before = await getRecordedRequests()
      expect(before.some((r) => r.path === '/frames/lazy')).toBe(false)
      let textLazyReq = before.find((r) => r.path === '/frames/text-lazy')
      expect(textLazyReq?.headers['remix-target']).toBeUndefined()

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
      expect(lazyReq?.headers['remix-prefetch']).toBeUndefined()

      // Multi-element lazy fallback observes sibling fallback elements via IntersectionObserver
      await expect(page.locator('[data-multi-lazy-loaded]')).toHaveCount(0)
      await page.locator('#multi-lazy-fb2').scrollIntoViewIfNeeded()
      await expect(page.locator('[data-multi-lazy-loaded]')).toHaveText('Multi Lazy Loaded!')

      // Lazy frame returning 500 dispatches error and leaves fallback in place
      let errsBeforeLazy500 = await getErrorCount(page)
      await page.locator('#err-lazy-fb').scrollIntoViewIfNeeded()
      await expect.poll(() => getErrorCount(page)).toBe(errsBeforeLazy500 + 1)
      await expect(page.locator('#err-lazy-fb')).toBeVisible()

      // Below-the-fold lazy frame introduced via soft navigation stays idle until scrolled into view
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.locator('#to-soft-lazy').click()
      await expect(page.locator('[data-soft-lazy-page]')).toBeVisible()
      await expect(page.locator('#soft-lazy-fb')).toBeAttached()
      let softLazyBefore = (await getRecordedRequests()).filter(
        (r) => r.path === '/frames/multi-lazy' && r.headers['remix-target'] === 'soft-lazy',
      )
      expect(softLazyBefore.length).toBe(0)
      await page.locator('#soft-lazy-fb').scrollIntoViewIfNeeded()
      await expect(page.locator('#soft-lazy-section [data-multi-lazy-loaded]')).toHaveText(
        'Multi Lazy Loaded!',
      )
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

      // Whitespace-only data-rmx-error also preserves fallback and settles with 1 error
      await page.goto(`${baseUrl}/streaming-errors?mode=whitespace-error`, { waitUntil: 'load' })
      await expect.poll(() => getErrorCount(page)).toBe(1)
      await expect(page.locator('[data-broken-fallback]')).toBeVisible()

      // Unresolved pending frame at stream EOF fires error event, keeps fallback, and recovers on reload
      await page.goto(`${baseUrl}/streaming-errors?mode=eof`, { waitUntil: 'load' })
      await expect.poll(() => getErrorCount(page)).toBe(1)
      await expect(page.locator('[data-broken-fallback]')).toBeVisible()
      await page.locator('#recover-broken').click()
      await expect(page.locator('[data-broken-recovered]')).toHaveText('Recovered OK')
      expect(await getErrorCount(page)).toBe(1)

      // Multiple unresolved pending frames in one response each report an error at EOF
      await page.goto(`${baseUrl}/streaming-errors?mode=multi-eof`, { waitUntil: 'load' })
      await expect.poll(() => getErrorCount(page)).toBe(2)
      await expect(page.locator('[data-broken-fallback]')).toBeVisible()
      await expect(page.locator('[data-broken-fallback-2]')).toBeVisible()

      // Nested pending frame introduced inside a streamed <template> left unresolved at EOF reports error
      await page.goto(`${baseUrl}/streaming-errors?mode=nested-eof`, { waitUntil: 'load' })
      await expect(page.locator('[data-nested-eof-fb]')).toBeVisible()
      await expect.poll(() => getErrorCount(page)).toBe(1)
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

      // Nested pending frame inside a streamed <template> over fetch() delivers on the same stream
      await page.locator('#reload-deep-pending').click()
      await expect(page.locator('[data-fetch-deep-stage2]')).toHaveText('Fetch Deep Pending OK')
      await expect(page.locator('script[data-rmx-data]')).toHaveCount(0)

      // Late non-empty error template streamed over fetch() swaps error UI and removes fallback
      let errsBeforeErr = await getErrorCount(page)
      let errResPromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/frames/stream-err',
      )
      await page.locator('#reload-stream-err').click()
      await (await errResPromise).finished()
      await expect.poll(() => getErrorCount(page)).toBe(errsBeforeErr + 1)
      await expect(page.locator('[data-fetch-err-ui]')).toHaveText('Fetch Stream Failed')
      await expect(page.locator('[data-fetch-err-fb]')).toHaveCount(0)

      // Late empty and whitespace-only error templates streamed over fetch() preserve fallback without duplicate errors
      let errsBeforeEmptyErr = await getErrorCount(page)
      let emptyErrResPromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/frames/stream-empty-err',
      )
      await page.locator('#reload-stream-empty-err').click()
      await (await emptyErrResPromise).finished()
      await expect.poll(() => getErrorCount(page)).toBe(errsBeforeEmptyErr + 1)
      await expect(page.locator('[data-fetch-empty-err-fb]')).toBeVisible()

      let errsBeforeWsErr = await getErrorCount(page)
      let wsErrResPromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/frames/stream-ws-err',
      )
      await page.locator('#reload-stream-ws-err').click()
      await (await wsErrResPromise).finished()
      await expect.poll(() => getErrorCount(page)).toBe(errsBeforeWsErr + 1)
      await expect(page.locator('[data-fetch-ws-err-fb]')).toBeVisible()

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
      await expect(tabsRoot).toHaveAttribute('aria-labelledby', 'lbl-1 lbl-2 lbl-3')
      await expect(tabsRoot).toHaveAttribute('aria-controls', 'ctrl-1 ctrl-2 ctrl-3')
      await expect(tabsRoot).toHaveAttribute('aria-owns', 'own-1 own-2 own-3')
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

      // Even after child module downloaded and streamed panel arrived, NEITHER shell child NOR streamed descendant activated before parent
      await expect(page.locator('#race-tab-billing')).not.toHaveAttribute('aria-selected', 'true')
      await expect(page.locator('#streamed-team-panel')).not.toHaveAttribute('data-state', /.+/)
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

      // Detaching mixin while an on() invocation is in-flight aborts its AbortSignal
      await btn.click()
      await expect(btn).toHaveAttribute('data-started', '3')
      let abortedBeforeLeave = Number(
        (await page.locator('html').getAttribute('data-reentry-aborted')) ?? '0',
      )
      await page.locator('#leave-widget').click()
      await expect(page.locator('[data-page="a"]')).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute(
        'data-reentry-aborted',
        String(abortedBeforeLeave + 1),
      )
    })

    test('16. mount(Component) replaces fallback, inherits context and frame, preserves handle.props identity across reloads, and disposes on navigation', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/mixins-advanced`)
      await waitForReady(page)

      // Fallback <input type="date"> replaced; inherits outer handle.context and handle.frame
      await expect(page.locator('#date-widget input[type="date"]')).toHaveCount(0)
      await expect(page.locator('[data-widget-value]')).toHaveText('2026-12-09')
      await expect(page.locator('#date-widget')).toHaveAttribute('data-widget-mounts', '1')
      await expect(page.locator('#date-widget')).toHaveAttribute('data-widget-frame', 'widget-box')
      await expect(page.locator('#date-widget')).toHaveAttribute('data-widget-ctx-tab', 'billing')

      // Interact with widget internal state
      await page.locator('[data-widget-bump]').click()
      await expect(page.locator('[data-widget-bump]')).toHaveAttribute('data-clicks', '1')

      // Reload enclosing frame with new value prop -> widget stays mounted with same handle.props reference
      await page.locator('#reload-widget').click()
      await expect(page.locator('[data-widget-value]')).toHaveText('2027-01-15')
      await expect(page.locator('#date-widget')).toHaveAttribute('data-widget-mounts', '1')
      await expect(page.locator('#date-widget')).toHaveAttribute(
        'data-widget-props-identity',
        'true',
      )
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

      // Explicit data-rmx-history="push" appends a new history entry
      await page.goto(`${baseUrl}/nav-a`)
      let pushBootId = await waitForRuntime(page)
      let lenBeforePush = await page.evaluate(() => window.history.length)
      await page.locator('#to-b-push').click()
      await expect(page).toHaveURL(`${baseUrl}/nav-b?pushed=1`)
      expect(await waitForRuntime(page)).toBe(pushBootId)
      expect(await page.evaluate(() => window.history.length)).toBe(lenBeforePush + 1)
      await page.goBack()
      await expect(page).toHaveURL(`${baseUrl}/nav-a`)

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
      let sideReq = (await getRecordedRequests()).findLast(
        (r) => r.path === '/frames/retarget-other',
      )
      expect(sideReq?.headers['accept']).toBe('text/html')
      expect(sideReq?.headers['remix-version']).toBe('1')
      expect(sideReq?.headers['remix-frame']).toBe('true')
      expect(sideReq?.headers['remix-target']).toBe('side')
      expect(sideReq?.headers['remix-prefetch']).toBeUndefined()
      expect(await waitForRuntime(page)).toBe(linksBootId)
    })

    test('20. Intent (hover and focus) and viewport prefetch send Remix-Prefetch, warm assets via cleaned-up prefetch links across nested templates, and ignore non-OK and non-HTML responses', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()

      // Observe every injected <link rel="prefetch"> and fetch `priority: "low"` before page boot
      await page.addInitScript(() => {
        let seen: ObservedPrefetchLink[] = []
        let priorities: Array<{ pathname: string; priority: string | undefined }> = []
        ;(window as ConformanceWindow).__seenPrefetches = seen
        ;(window as ConformanceWindow).__seenPrefetchPriorities = priorities

        let origFetch = window.fetch.bind(window)
        window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
          let rawUrl =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          let headers = new Headers(
            init?.headers ?? (input instanceof Request ? input.headers : undefined),
          )
          if (headers.get('Remix-Prefetch') === 'true') {
            priorities.push({
              pathname: new URL(rawUrl, document.baseURI).pathname,
              priority: (init as (RequestInit & { priority?: string }) | undefined)?.priority,
            })
          }
          return origFetch(input, init)
        }) as typeof window.fetch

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
                    integrity: node.getAttribute('integrity'),
                    referrerPolicy: node.getAttribute('referrerpolicy'),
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

      // Viewport prefetch warms /assets/extra.css with priority: "low"
      await expect
        .poll(() =>
          page.evaluate(() =>
            ((window as ConformanceWindow).__seenPrefetches ?? []).some(
              (l) => l.pathname === '/assets/extra.css',
            ),
          ),
        )
        .toBe(true)

      // Below-the-fold viewport prefetch stays idle until scrolled into view
      expect((await getRecordedRequests()).some((r) => r.path === '/prefetch-viewport-below')).toBe(
        false,
      )

      // Quick pointerenter + pointerleave cancels ~100ms deferred intent prefetch
      await page.locator('#cancel-intent-link').evaluate((el) => {
        el.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }))
        el.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }))
      })

      // Intent hover warms all allowed §7.2 asset types across nested <template>, forwards attributes,
      // and skips already-active stylesheets/scripts, mismatched media, imagesrcset, disallowed preload `as`, and non-JS scripts
      await page.locator('#intent-link').hover()
      await expect
        .poll(() =>
          page.evaluate(() => {
            let list = (window as ConformanceWindow).__seenPrefetches ?? []
            return {
              prefetchedCss: list.find((l) => l.pathname === '/assets/prefetched.css') ?? null,
              nestedCss: list.some((l) => l.pathname === '/assets/nested-prefetched.css'),
              modulePreload: list.find((l) => l.pathname === '/assets/counter.js') ?? null,
              credModulePreload: list.find((l) => l.pathname === '/assets/cred-mod.js') ?? null,
              preloadImg: list.find((l) => l.pathname === '/assets/preload-img.svg') ?? null,
              preloadFont: list.find((l) => l.pathname === '/assets/preload-font.woff2') ?? null,
              preloadFetch: list.find((l) => l.pathname === '/assets/preload-data.json') ?? null,
              preloadScript: list.find((l) => l.pathname === '/assets/preload-script.js') ?? null,
              preloadStyle: list.find((l) => l.pathname === '/assets/preload-style.css') ?? null,
              moduleScript: list.some((l) => l.pathname === '/assets/badge.js'),
              plainScript: list.some((l) => l.pathname === '/assets/plain-script.js'),
              textJsScript: list.some((l) => l.pathname === '/assets/text-js.js'),
              appJsScript: list.some((l) => l.pathname === '/assets/app-js.js'),
              missing404: list.some((l) => l.pathname === '/assets/missing-404.css'),
              alreadyActiveCss: list.some((l) => l.pathname === '/assets/already-active.css'),
              alreadyActiveJs: list.some((l) => l.pathname === '/assets/already-active.js'),
              skipVideo: list.some((l) => l.pathname === '/assets/skip-video.mp4'),
              skipMedia: list.some((l) => l.pathname === '/assets/skip-media.svg'),
              skipSrcset: list.some((l) => l.pathname === '/assets/skip-srcset.svg'),
              skipJson: list.some((l) => l.pathname === '/assets/skip-json.json'),
            }
          }),
        )
        .toMatchObject({
          prefetchedCss: {
            pathname: '/assets/prefetched.css',
            integrity: 'sha384-test',
            referrerPolicy: 'no-referrer',
          },
          nestedCss: true,
          modulePreload: {
            pathname: '/assets/counter.js',
            as: 'script',
            crossOrigin: 'anonymous',
          },
          credModulePreload: {
            pathname: '/assets/cred-mod.js',
            as: 'script',
            crossOrigin: 'use-credentials',
          },
          preloadImg: {
            pathname: '/assets/preload-img.svg',
            as: 'image',
          },
          preloadFont: {
            pathname: '/assets/preload-font.woff2',
            as: 'font',
            crossOrigin: 'anonymous',
          },
          preloadFetch: {
            pathname: '/assets/preload-data.json',
            as: 'fetch',
          },
          preloadScript: {
            pathname: '/assets/preload-script.js',
            as: 'script',
          },
          preloadStyle: {
            pathname: '/assets/preload-style.css',
            as: 'style',
          },
          moduleScript: true,
          plainScript: true,
          textJsScript: true,
          appJsScript: true,
          missing404: true,
          alreadyActiveCss: false,
          alreadyActiveJs: false,
          skipVideo: false,
          skipMedia: false,
          skipSrcset: false,
          skipJson: false,
        })

      // Since #intent-link waited >=100ms and completed, verify the cancelled hover link NEVER prefetched
      expect((await getRecordedRequests()).some((r) => r.path === '/prefetch-cancel')).toBe(false)

      // Inline <script> inside prefetched HTML remained completely inert
      expect(await page.evaluate(() => (window as ConformanceWindow).__xss)).toBeUndefined()

      // All prefetch <link> elements (including the 404 error one) clean up on load/error per §7.2
      await expect(page.locator('head link[rel="prefetch"]')).toHaveCount(0)

      // Keyboard focus triggers intent prefetch
      let focusResPromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/prefetch-focus',
      )
      await page.locator('#focus-link').focus()
      let focusRes = await focusResPromise
      await focusRes.finished()

      // Scrolling below-the-fold viewport link into view triggers viewport prefetch
      let belowResPromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/prefetch-viewport-below',
      )
      await page.locator('#viewport-below-link').scrollIntoViewIfNeeded()
      await (await belowResPromise).finished()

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

      // All prefetch modes (intent hover, intent focus, initial viewport, below-fold viewport) used priority: "low"
      let prios = await page.evaluate(
        () => (window as ConformanceWindow).__seenPrefetchPriorities ?? [],
      )
      for (let p of [
        '/prefetch-viewport',
        '/prefetch-target',
        '/prefetch-focus',
        '/prefetch-viewport-below',
      ]) {
        expect(
          prios.some((x) => x.pathname === p && x.priority === 'low'),
          `priority:low on ${p}`,
        ).toBe(true)
      }

      let reqs = await getRecordedRequests()
      for (let p of ['/prefetch-target', '/prefetch-focus', '/prefetch-viewport-below']) {
        let req = reqs.find((r) => r.path === p)
        expect(req?.headers['accept']).toBe('text/html')
        expect(req?.headers['remix-prefetch']).toBe('true')
        expect(req?.headers['remix-frame']).toBe('true')
        expect(req?.headers['remix-version']).toBe('1')
        expect(req?.headers['remix-target']).toBeUndefined()
      }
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
        let preserveNextMixin = document.getElementById('preserve-next-mixin')!
        preserveNextMixin.textContent = 'Preserved Next Mixin Children'
        let currOnly = document.getElementById('preserve-current-only')!
        currOnly.setAttribute('data-rmx-preserve-dom', '')
        currOnly.textContent = 'Live Only Preserved Children'
        let attrBox = document.getElementById('preserve-attr-box')!
        attrBox.setAttribute('data-client-flag', 'client-owned')
        attrBox.setAttribute('data-client-two', 'client-two')

        // Watch data-rmx-mixin attribute on #diff-counter to prove diff-dom ignores it during attribute diffing
        ;(window as Window & { __mixinAttrMutated?: boolean }).__mixinAttrMutated = false
        let obs = new MutationObserver(() => {
          ;(window as Window & { __mixinAttrMutated?: boolean }).__mixinAttrMutated = true
        })
        obs.observe(document.getElementById('diff-counter')!, {
          attributes: true,
          attributeFilter: ['data-rmx-mixin'],
        })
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

      // Click #detach-on-target once before reload so we can prove detach removes its on() listener on surviving DOM
      await page.locator('#detach-on-target').click()
      await expect(page.locator('#detach-on-target')).toHaveAttribute('data-started', '1')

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

      // data-rmx-preserve-dom on `next` skipped children/attrs AND still reconciled live mixin props
      await expect(page.locator('#preserve-box')).toHaveText('Client Custom DOM')
      await expect(page.locator('#preserve-box')).toHaveAttribute('data-next-preserved', 'kept')
      await expect(page.locator('#preserve-next-mixin')).toHaveText('Preserved Next Mixin Children')
      await expect(page.locator('#preserve-next-mixin')).toHaveAttribute('data-scalar-owner', 'v2')

      // data-rmx-preserve-dom on `current` ONLY preserved children while still diffing attributes
      await expect(page.locator('#preserve-current-only')).toHaveText(
        'Live Only Preserved Children',
      )
      await expect(page.locator('#preserve-current-only')).toHaveAttribute('data-server-attr', 'v2')

      // Multi-token data-rmx-preserve-attrs kept both client-owned attributes
      await expect(page.locator('#preserve-attr-box')).toHaveAttribute(
        'data-client-flag',
        'client-owned',
      )
      await expect(page.locator('#preserve-attr-box')).toHaveAttribute(
        'data-client-two',
        'client-two',
      )

      // Surviving mixin re-merged owned class, style, and ARIA tokens over updated server base attrs
      await expect(page.locator('#surviving-base-target')).toHaveAttribute('class', /base-v2/)
      await expect(page.locator('#surviving-base-target')).toHaveAttribute('class', /extra-live/)
      await expect(page.locator('#surviving-base-target')).not.toHaveAttribute('class', /base-v1/)
      await expect(page.locator('#surviving-base-target')).toHaveAttribute('style', /margin:\s*3px/)
      await expect(page.locator('#surviving-base-target')).toHaveAttribute(
        'style',
        /padding:\s*5px/,
      )
      await expect(page.locator('#surviving-base-target')).toHaveAttribute(
        'aria-describedby',
        'base-tip-2 live-tip',
      )

      // Duplicate (module, export) mixins kept live instances without teardown (2->2), and handled shrink (2->1) & grow (1->2)
      await expect(page.locator('#dup-mixin-target')).toHaveAttribute('data-badge-mounts', '2')
      await expect(page.locator('#dup-mixin-target')).not.toHaveAttribute(
        'data-aborted-mixins',
        /.+/,
      )
      await expect(page.locator('#dup-mixin-target')).toHaveAttribute('class', /dup-a2/)
      await expect(page.locator('#dup-mixin-target')).toHaveAttribute('class', /dup-b2/)
      await expect(page.locator('#dup-mixin-target')).toHaveAttribute('data-scalar-owner', 'd2-v2')

      await expect(page.locator('#dup-shrink-target')).toHaveAttribute('data-badge-mounts', '2')
      await expect(page.locator('#dup-shrink-target')).toHaveAttribute('data-aborted-mixins', '1')
      await expect(page.locator('#dup-shrink-target')).toHaveAttribute('class', /shrink-a2/)
      await expect(page.locator('#dup-shrink-target')).not.toHaveAttribute('class', /shrink-b/)
      await expect(page.locator('#dup-shrink-target')).toHaveAttribute('data-scalar-owner', 's1-v2')

      await expect(page.locator('#dup-grow-target')).toHaveAttribute('data-badge-mounts', '2')
      await expect(page.locator('#dup-grow-target')).not.toHaveAttribute(
        'data-aborted-mixins',
        /.+/,
      )
      await expect(page.locator('#dup-grow-target')).toHaveAttribute('class', /grow-a2/)
      await expect(page.locator('#dup-grow-target')).toHaveAttribute('class', /grow-b2/)
      await expect(page.locator('#dup-grow-target')).toHaveAttribute('data-scalar-owner', 'g2-v2')

      // diff-dom ignored ephemeral data-rmx-mixin attribute during attribute diffing
      expect(
        await page.evaluate(
          () => (window as Window & { __mixinAttrMutated?: boolean }).__mixinAttrMutated,
        ),
      ).toBe(false)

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

      // Removed badge mixin aborted its signal and restored class, style, ARIA tokens, and removed scalar attr
      await expect(page.locator('#badge-target')).toHaveAttribute('data-aborted-mixins', '1')
      await expect(page.locator('#badge-target')).toHaveAttribute('class', 'base')
      await expect(page.locator('#badge-target')).toHaveAttribute('style', /margin:\s*1px/)
      await expect(page.locator('#badge-target')).not.toHaveAttribute('style', /padding/)
      await expect(page.locator('#badge-target')).toHaveAttribute('aria-describedby', 'base-tip')
      await expect(page.locator('#badge-target')).not.toHaveAttribute('data-scalar-owner', /.+/)

      // Detaching mixin on surviving element removed its on() click listener cleanly
      await expect(page.locator('#detach-on-target')).not.toHaveAttribute('data-started', /.+/)
      await page.locator('#detach-on-target').click()
      await expect(page.locator('#detach-on-target')).not.toHaveAttribute('data-started', /.+/)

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
      await page.locator('#dirty-radio-b').check()
      await page.locator('#dirty-textarea').fill('edited memo text')
      await page.locator('#dirty-select').selectOption('beta')
      await page.locator('#live-details summary').click()
      await expect(page.locator('#live-details')).toHaveAttribute('open', '')

      await page.evaluate(() => {
        ;(document.getElementById('live-dialog') as HTMLDialogElement).show()
        ;(document.getElementById('live-modal-dialog') as HTMLDialogElement).showModal()
        ;(document.getElementById('live-popover') as HTMLElement).showPopover()
        let host = document.getElementById('portal-host')!
        let start = document.createComment('rmx:portal')
        let body = document.createElement('span')
        body.id = 'live-portal-node'
        body.textContent = 'Client Portal Content'
        let end = document.createComment('/rmx:portal')
        host.append(start, body, end)
      })
      await expect(page.locator('#live-dialog')).toHaveAttribute('open', '')
      await expect(page.locator('#live-modal-dialog')).toHaveAttribute('open', '')

      // Trigger #reload-v2 via DOM click event because #live-modal-dialog makes background inert
      await page
        .locator('#reload-v2')
        .evaluate((el) =>
          el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
        )
      await expect(page.locator('[data-diff-version="2"]')).toBeVisible()

      await expect(page.locator('#dirty-input')).toHaveValue('unsaved typing')
      // Non-dirty text input, button input, and hidden input DO update from server v2
      await expect(page.locator('#clean-input')).toHaveValue('clean-v2')
      await expect(page.locator('#btn-input')).toHaveValue('Btn V2')
      await expect(page.locator('#dirty-checkbox')).toBeChecked()
      await expect(page.locator('#dirty-radio-b')).toBeChecked()
      await expect(page.locator('#server-hidden')).toHaveValue('hidden-v2')
      await expect(page.locator('#dirty-textarea')).toHaveValue('edited memo text')
      await expect(page.locator('#dirty-select')).toHaveValue('beta')
      await expect(page.locator('#live-details')).toHaveAttribute('open', '')
      await expect(page.locator('#live-dialog')).toHaveAttribute('open', '')
      await expect(page.locator('#live-modal-dialog')).toHaveAttribute('open', '')
      expect(
        await page.evaluate(() => document.getElementById('live-modal-dialog')!.matches(':modal')),
      ).toBe(true)
      expect(
        await page.evaluate(() =>
          document.getElementById('live-popover')!.matches(':popover-open'),
        ),
      ).toBe(true)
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

      // Non-primary clicks, modifiers (Shift/Ctrl/Meta/Alt), defaultPrevented clicks & submits, cross-origin links/forms/formaction/data-rmx-src,
      // non-HTTP schemes (mailto/tel/javascript/blob/data), non-_self target/formtarget (_blank/_parent/_top), and method="dialog" MUST NOT be intercepted
      let boundaryChecks = await page.evaluate(() => {
        function testClick(el: HTMLElement, init: MouseEventInit = {}, prePrevent = false) {
          let wasPrevented = true
          if (prePrevent) {
            el.addEventListener('click', (e) => e.preventDefault(), { once: true })
          }
          document.addEventListener(
            'click',
            (event) => {
              wasPrevented = event.defaultPrevented
              event.preventDefault()
            },
            { once: true },
          )
          el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }))
          return wasPrevented
        }

        function testSubmit(
          form: HTMLFormElement,
          submitter?: HTMLButtonElement,
          prePrevent = false,
        ) {
          let wasPrevented = true
          if (prePrevent) {
            form.addEventListener('submit', (e) => e.preventDefault(), { once: true })
          }
          document.addEventListener(
            'submit',
            (event) => {
              wasPrevented = event.defaultPrevented
              event.preventDefault()
            },
            { once: true },
          )
          form.dispatchEvent(
            new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter }),
          )
          return wasPrevented
        }

        let toB = document.getElementById('to-b')!
        let crossA = document.createElement('a')
        crossA.href = 'https://example.com/'
        let mailtoA = document.createElement('a')
        mailtoA.href = 'mailto:test@example.com'
        let telA = document.createElement('a')
        telA.href = 'tel:+15550100'
        let jsA = document.createElement('a')
        jsA.href = 'javascript:void(0)'
        let blobA = document.createElement('a')
        blobA.href = 'blob:https://example.com/1234'
        let dataA = document.createElement('a')
        dataA.href = 'data:text/plain,hello'
        let crossSrcA = document.createElement('a')
        crossSrcA.href = '/nav-b'
        crossSrcA.setAttribute('data-rmx-src', 'https://example.com/frame')
        let parentTargetA = document.createElement('a')
        parentTargetA.href = '/nav-b'
        parentTargetA.target = '_parent'
        let topTargetA = document.createElement('a')
        topTargetA.href = '/nav-b'
        topTargetA.target = '_top'

        let crossForm = document.createElement('form')
        crossForm.action = 'https://example.com/submit'
        let crossSrcForm = document.createElement('form')
        crossSrcForm.action = '/nav-b'
        crossSrcForm.setAttribute('data-rmx-src', 'https://example.com/frame')
        let formActionForm = document.createElement('form')
        formActionForm.action = '/nav-b'
        let crossFormActionBtn = document.createElement('button')
        crossFormActionBtn.type = 'submit'
        crossFormActionBtn.setAttribute('formaction', 'https://example.com/override')
        formActionForm.appendChild(crossFormActionBtn)
        let dialogForm = document.createElement('form')
        dialogForm.setAttribute('method', 'dialog')
        let targetForm = document.createElement('form')
        targetForm.action = '/nav-b'
        let blankSubmitter = document.createElement('button')
        blankSubmitter.type = 'submit'
        blankSubmitter.setAttribute('formtarget', '_blank')
        targetForm.appendChild(blankSubmitter)
        let blankForm = document.createElement('form')
        blankForm.action = '/nav-b'
        blankForm.target = '_blank'
        let parentForm = document.createElement('form')
        parentForm.action = '/nav-b'
        parentForm.target = '_parent'
        let topForm = document.createElement('form')
        topForm.action = '/nav-b'
        topForm.target = '_top'
        let prePreventForm = document.createElement('form')
        prePreventForm.action = '/nav-b'

        let added = [
          crossA,
          mailtoA,
          telA,
          jsA,
          blobA,
          dataA,
          crossSrcA,
          parentTargetA,
          topTargetA,
          crossForm,
          crossSrcForm,
          formActionForm,
          dialogForm,
          targetForm,
          blankForm,
          parentForm,
          topForm,
          prePreventForm,
        ]
        document.body.append(...added)
        let res = {
          shift: testClick(toB, { shiftKey: true }),
          ctrl: testClick(toB, { ctrlKey: true }),
          meta: testClick(toB, { metaKey: true }),
          alt: testClick(toB, { altKey: true }),
          middleButton: testClick(toB, { button: 1 }),
          prePreventedClick: testClick(toB, {}, true),
          prePreventedSubmit: testSubmit(prePreventForm, undefined, true),
          crossOriginLink: testClick(crossA),
          mailtoLink: testClick(mailtoA),
          telLink: testClick(telA),
          jsLink: testClick(jsA),
          blobLink: testClick(blobA),
          dataLink: testClick(dataA),
          crossOriginDataSrc: testClick(crossSrcA),
          parentTargetLink: testClick(parentTargetA),
          topTargetLink: testClick(topTargetA),
          crossOriginForm: testSubmit(crossForm),
          crossOriginFormDataSrc: testSubmit(crossSrcForm),
          crossOriginFormAction: testSubmit(formActionForm, crossFormActionBtn),
          dialogForm: testSubmit(dialogForm),
          formtargetBlank: testSubmit(targetForm, blankSubmitter),
          formTargetBlank: testSubmit(blankForm),
          formTargetParent: testSubmit(parentForm),
          formTargetTop: testSubmit(topForm),
        }
        for (let el of added) el.remove()
        return res
      })
      expect(boundaryChecks).toEqual({
        shift: false,
        ctrl: false,
        meta: false,
        alt: false,
        middleButton: false,
        prePreventedClick: true,
        prePreventedSubmit: true,
        crossOriginLink: false,
        mailtoLink: false,
        telLink: false,
        jsLink: false,
        blobLink: false,
        dataLink: false,
        crossOriginDataSrc: false,
        parentTargetLink: false,
        topTargetLink: false,
        crossOriginForm: false,
        crossOriginFormDataSrc: false,
        crossOriginFormAction: false,
        dialogForm: false,
        formtargetBlank: false,
        formTargetBlank: false,
        formTargetParent: false,
        formTargetTop: false,
      })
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

      // Same-origin link whose server returns 302 to a cross-origin URL uses mode: 'same-origin' and rejects
      await page.evaluate(() => {
        let calls: Array<{ url: string; mode: string | undefined; priority: string | undefined }> =
          []
        ;(window as ConformanceWindow).__seenFetchCalls = calls
        let origFetch = window.fetch.bind(window)
        window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
          let rawUrl =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          calls.push({
            url: new URL(rawUrl, document.baseURI).href,
            mode: init?.mode ?? (input instanceof Request ? input.mode : undefined),
            priority: undefined,
          })
          return origFetch(input, init)
        }) as typeof window.fetch
      })
      let errsBefore = await getErrorCount(page)
      await page.locator('#cross-redirect-link').click()
      await expect.poll(() => getErrorCount(page)).toBe(errsBefore + 1)
      await expect(page.locator('[data-page="a"]')).toBeVisible()
      let redirectFetchCalls = await page.evaluate(
        () => (window as ConformanceWindow).__seenFetchCalls ?? [],
      )
      expect(
        redirectFetchCalls.some(
          (c) => new URL(c.url).pathname === '/cross-origin-redirect' && c.mode === 'same-origin',
        ),
      ).toBe(true)

      // Unknown data-rmx-target on <a> and <form> falls back to native browser navigation
      await page.locator('#unknown-target-link').click()
      await expect(page.locator('[data-page="b"]')).toBeVisible()
      await expect(page).toHaveURL(`${baseUrl}/nav-b?unknown=1`)
      let postLinkBootId = await waitForRuntime(page)
      expect(postLinkBootId).not.toBe(bootId)

      await page.goto(`${baseUrl}/nav-a`)
      let preFormBootId = await waitForRuntime(page)
      await page.locator('#unknown-target-form-btn').click()
      await expect(page.locator('[data-page="b"]')).toBeVisible()
      await expect(page).toHaveURL(`${baseUrl}/nav-b?unknownForm=1`)
      expect(await waitForRuntime(page)).not.toBe(preFormBootId)
    })
  })

  test.describe('Assets, Styles & CSP Nonce Continuity (§8)', () => {
    test('24. Import maps index authored and managed maps, merge deltas before mixin activation, and force full reload on imports, scopes, integrity, or atomic conflict', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/import-map-start`)
      let bootId = await waitForRuntime(page)

      // Non-conflicting delta import map (imports, scopes, integrity) + identical re-declarations installs ONLY new deltas before mixin activation
      await page.locator('#go-delta').click()
      await expect(page.locator('[data-im-delta]')).toBeVisible()
      await expect(page.locator('#delta-bare-echo')).toHaveAttribute('data-echoed', 'true')
      await expect(page.locator('#delta-bare-echo')).toHaveText('Resolved Via Delta Map')
      expect(await waitForRuntime(page)).toBe(bootId)
      let installedDelta = await page.evaluate(() => {
        let scripts = [...document.head.querySelectorAll('script[data-rmx-import-map]')]
        let delta = scripts.find((s) => s.textContent?.includes('remix/extra-echo'))
        return delta ? JSON.parse(delta.textContent || '{}') : null
      })
      expect(installedDelta).toEqual({
        imports: { 'remix/extra-echo': '/assets/echo.js' },
        scopes: { '/delta-scope/': { pkg: '/assets/echo.js' } },
        integrity: { '/assets/other-unused.js': 'sha384-other-v1' },
      })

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

      // Atomic pre-validation: response with valid delta + conflict aborts WITHOUT installing the valid delta
      await page.goto(`${baseUrl}/import-map-start`)
      let bootId6 = await waitForRuntime(page)
      await page.evaluate(() => {
        let added: string[] = []
        ;(window as ConformanceWindow).__seenImportMapMutations = added
        let obs = new MutationObserver((records) => {
          for (let rec of records) {
            for (let node of rec.addedNodes) {
              if (node instanceof HTMLScriptElement && node.type === 'importmap') {
                added.push(node.textContent || '')
              }
            }
          }
        })
        obs.observe(document.head, { childList: true })
        window.addEventListener('beforeunload', () => {
          sessionStorage.setItem('rmx_atomic_added', JSON.stringify(added))
        })
      })
      await page.locator('#go-atomic-conflict').click()
      await expect(page.locator('[data-im-atomic-conflict]')).toBeVisible()
      expect(await waitForRuntime(page)).not.toBe(bootId6)
      let atomicAdded = await page.evaluate(() =>
        JSON.parse(sessionStorage.getItem('rmx_atomic_added') || '[]'),
      )
      expect(atomicAdded).toEqual([])

      // Named-frame import map conflict reloads window.location.href (NOT the fragment URL)
      await page.goto(`${baseUrl}/import-map-start`)
      let bootId7 = await waitForRuntime(page)
      await page.locator('#reload-frame-im-conflict').click()
      await expect.poll(() => waitForRuntime(page)).not.toBe(bootId7)
      await expect(page).toHaveURL(`${baseUrl}/import-map-start`)

      // Under nonce-based CSP: authorized delta import map stamps <docNonce> & resolves;
      // wrong-nonce conflict AND wrong-nonce non-conflicting delta maps are both ignored
      await page.goto(`${baseUrl}/csp-start`)
      let bootIdCsp = await waitForRuntime(page)
      await page.locator('#go-csp-im-delta').click()
      await expect(page.locator('#csp-im-echo')).toHaveText('CSP Delta OK')
      expect(await waitForRuntime(page)).toBe(bootIdCsp)
      let cspImCheck = await page.evaluate(() => {
        let scripts = [...document.head.querySelectorAll('script[data-rmx-import-map]')]
        let delta = scripts.find((s) => s.textContent?.includes('remix/csp-echo'))
        let evilDelta = scripts.find((s) => s.textContent?.includes('remix/evil-delta'))
        return {
          deltaNonce:
            (delta as HTMLScriptElement | undefined)?.nonce || delta?.getAttribute('nonce') || '',
          hasEvilDelta: Boolean(evilDelta),
        }
      })
      expect(cspImCheck).toEqual({ deltaNonce: 'doc111', hasEvilDelta: false })
    })

    test('25. Managed modulepreload links deduplicate by resolved URL (including multi-token/case-insensitive rel), enforce CSP nonce, and clean up on load and error', async ({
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

      // /assets/echo.js and ./assets/echo.js deduplicated to 1; missing-preload.js injected; wrong-nonce evil-preload.js rejected
      await expect
        .poll(() =>
          page.evaluate(() => {
            let list = (window as ConformanceWindow).__seenPreloads ?? []
            return {
              echo: list.filter((p) => p.pathname === '/assets/echo.js'),
              missing: list.filter((p) => p.pathname === '/assets/missing-preload.js'),
              evil: list.filter((p) => p.pathname === '/assets/evil-preload.js'),
            }
          }),
        )
        .toEqual({
          echo: [{ pathname: '/assets/echo.js', nonce: 'doc111' }],
          missing: [{ pathname: '/assets/missing-preload.js', nonce: 'doc111' }],
          evil: [],
        })

      // Both loaded and 404-errored managed modulepreload links clean up
      await expect(
        page.locator('head link[rel~="modulepreload" i][href*="/assets/echo.js"]'),
      ).toHaveCount(0)
      await expect(
        page.locator('head link[rel~="modulepreload" i][href*="/assets/missing-preload.js"]'),
      ).toHaveCount(0)

      // Cross-navigation deduplication: navigating to a second page repeating /assets/echo.js does NOT re-inject it
      await page.locator('#go-csp-preload-repeat').click()
      await expect(page.locator('[data-csp-preload-repeat]')).toBeVisible()
      let echoPreloadCount = await page.evaluate(
        () =>
          ((window as ConformanceWindow).__seenPreloads ?? []).filter(
            (p) => p.pathname === '/assets/echo.js',
          ).length,
      )
      expect(echoPreloadCount).toBe(1)
    })

    test('26. Optional <style data-rmx-style> adopts authorized styles into adoptedStyleSheets, deduplicates across loads, preserves range media queries, does not pin CSP-blocked styles, and escapes </STYLE> and <!--', async ({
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

      // Adopted .rmx-pill stays permanently pinned in adoptedStyleSheets across soft navigation omitting it
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.locator('#to-soft-lazy').click()
      await expect(page.locator('[data-soft-lazy-page]')).toBeVisible()
      let pillPinnedAfterNav = await page.evaluate(() => {
        for (let sheet of document.adoptedStyleSheets) {
          for (let rule of sheet.cssRules) {
            if (rule.cssText.includes('.rmx-pill')) return true
          }
        }
        return false
      })
      expect(pillPinnedAfterNav).toBe(true)

      // Uppercase </STYLE>, <!-- mXSS, and range media query (@media (width < 99999px)) stay safe and active
      await page.goto(`${baseUrl}/security`)
      await expect(page.locator('[data-escaped-style]')).toHaveCSS('color', 'rgb(30, 110, 50)')
      await expect(page.locator('[data-range-mq]')).toHaveCSS('font-weight', '700')
      expect(await page.evaluate(() => (window as ConformanceWindow).__xss)).toBeUndefined()

      // CSP-blocked <style data-rmx-style=".csp-bad"> is NOT falsely pinned, so a later authorized response adopts it
      await page.goto(`${baseUrl}/csp-start`)
      let bootId = await waitForRuntime(page)
      await page.locator('#go-csp-next').click()
      await expect(page.locator('[data-csp-bad]')).toBeVisible()
      await expect(page.locator('[data-csp-bad]')).not.toHaveCSS('color', 'rgb(255, 0, 0)')
      await page.locator('#go-csp-retry-bad').click()
      await expect(page.locator('[data-csp-retried]')).toHaveCSS('color', 'rgb(10, 140, 20)')
      expect(await waitForRuntime(page)).toBe(bootId)
    })

    test('27. CSP nonce continuity handles single-shared nonces, streamed templates, named-frame reloads, Report-Only fallback, dual-header rejection, comma-separated policies, directive precedence, cross-directive isolation, and forged meta nonces', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()

      // Verify raw initial CSP document wire format (§8.4(1)): meta[name="rmx-nonce"] & initial <link nonce> in <head>
      let rawCspStart = await (await fetch(`${baseUrl}/csp-start`)).text()
      let cspHeadEnd = rawCspStart.toLowerCase().indexOf('</head>')
      let cspHead = rawCspStart.slice(0, cspHeadEnd)
      expect(cspHead).toMatch(/<meta[^>]*name="rmx-nonce"[^>]*nonce="doc111"/i)
      expect(cspHead).toMatch(/<link[^>]*data-rmx-module-preload[^>]*nonce="doc111"/i)

      await page.goto(`${baseUrl}/csp-start`)
      let bootId = await waitForRuntime(page)

      // Observe document.head modulepreload links to verify streamed <template> link[nonce] translation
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

      // 0. Named-frame reload under CSP translates response nonce to doc111
      await page.locator('#reload-csp-frag').click()
      await expect(page.locator('[data-csp-frag-ok]')).toHaveCSS('color', 'rgb(0, 110, 140)')
      expect(await waitForRuntime(page)).toBe(bootId)

      // 1. Enforcing CSP with single shared nonce `next222` (shell + streamed template style, script, and link nonces)
      await page.locator('#go-csp-next').click()
      await expect(page.locator('[data-csp-next]')).toBeVisible()
      await expect(page.locator('[data-csp-streamed]')).toBeVisible()
      await expect(page.locator('[data-csp-bad]')).toBeVisible()
      await expect(page.locator('#csp-stream-echo')).toHaveText('Streamed Nonce Script OK')
      await expect
        .poll(() =>
          page.evaluate(() =>
            ((window as ConformanceWindow).__seenPreloads ?? []).some(
              (p) => p.pathname === '/assets/badge.js' && p.nonce === 'doc111',
            ),
          ),
        )
        .toBe(true)
      expect(await waitForRuntime(page)).toBe(bootId)

      let metas = await page.evaluate(() =>
        [...document.querySelectorAll('meta[name="rmx-nonce"]')].map(
          (m) => (m as HTMLMetaElement).nonce || m.getAttribute('nonce') || '',
        ),
      )
      expect(metas.length).toBeLessThanOrEqual(1)
      for (let m of metas) expect(m).toBe('doc111')

      await expect(page.locator('[data-csp-next]')).toHaveCSS('color', 'rgb(0, 128, 0)')
      await expect(page.locator('[data-csp-streamed]')).toHaveCSS('color', 'rgb(0, 90, 180)')
      await expect(page.locator('[data-csp-bad]')).not.toHaveCSS('color', 'rgb(255, 0, 0)')

      // 2. Report-Only fallback when enforcing CSP header is absent
      await page.goto(`${baseUrl}/csp-start`)
      let bootIdRo = await waitForRuntime(page)
      await page.locator('#go-csp-report-only').click()
      await expect(page.locator('[data-csp-ro]')).toHaveCSS('color', 'rgb(0, 128, 64)')
      expect(await waitForRuntime(page)).toBe(bootIdRo)

      // 3. Dual header: enforcing CSP without nonce + Report-Only with nonce MUST NOT fall back
      await page.goto(`${baseUrl}/csp-start`)
      let bootIdDual = await waitForRuntime(page)
      await page.locator('#go-csp-dual-header').click()
      await expect(page.locator('[data-csp-dual]')).toBeVisible()
      await expect(page.locator('[data-csp-dual]')).not.toHaveCSS('color', 'rgb(180, 30, 180)')
      expect(await waitForRuntime(page)).toBe(bootIdDual)

      // 4. Negative directive precedence: *-src-elem 'none' shadows *-src nonces
      await page.goto(`${baseUrl}/csp-start`)
      let bootIdPrec = await waitForRuntime(page)
      await page.locator('#go-csp-precedence').click()
      await expect(page.locator('[data-csp-prec]')).toBeVisible()
      await expect(page.locator('[data-csp-prec]')).not.toHaveCSS('color', 'rgb(190, 60, 20)')
      expect(await waitForRuntime(page)).toBe(bootIdPrec)

      // 5. Positive *-src-elem precedence over default-src 'none' AND default-src fallback
      await page.goto(`${baseUrl}/csp-start`)
      let bootIdPos = await waitForRuntime(page)
      await page.locator('#go-csp-pos-elem').click()
      await expect(page.locator('[data-csp-pe]')).toHaveCSS('color', 'rgb(35, 125, 85)')
      expect(await waitForRuntime(page)).toBe(bootIdPos)

      await page.goto(`${baseUrl}/csp-start`)
      let bootIdDef = await waitForRuntime(page)
      await page.locator('#go-csp-default-src').click()
      await expect(page.locator('[data-csp-def]')).toHaveCSS('color', 'rgb(15, 115, 175)')
      expect(await waitForRuntime(page)).toBe(bootIdDef)

      // 5b. Positive comma-separated multi-policy intersection (two policies agreeing on one shared nonce)
      await page.goto(`${baseUrl}/csp-start`)
      let bootIdMpa = await waitForRuntime(page)
      await page.locator('#go-csp-multi-policy-agree').click()
      await expect(page.locator('[data-csp-mpa]')).toHaveCSS('color', 'rgb(25, 135, 95)')
      expect(await waitForRuntime(page)).toBe(bootIdMpa)

      // 6. Cross-directive isolation (style-only and script-only, checking style, script[nonce], and link[nonce]),
      //    comma-separated conflicting multi-policy, multiple nonces in one directive, differing nonces, and missing CSP header
      for (let [linkId, sel, blockedColor, blockedSpec] of [
        ['#go-csp-cross-directive', '[data-csp-cross]', 'rgb(170, 20, 90)', 'remix/cross-blocked'],
        ['#go-csp-script-only', '[data-csp-so]', 'rgb(220, 60, 10)', 'remix/so-blocked'],
        ['#go-csp-multi-policy', '[data-csp-mp]', 'rgb(210, 40, 40)', ''],
        ['#go-csp-multi-nonce', '[data-csp-mn]', 'rgb(200, 10, 100)', ''],
        ['#go-csp-ambiguous', '[data-csp-ambiguous]', 'rgb(200, 50, 50)', ''],
        ['#go-csp-no-header', '[data-csp-nh]', 'rgb(185, 85, 15)', ''],
      ] as const) {
        await page.goto(`${baseUrl}/csp-start`)
        let b = await waitForRuntime(page)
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
        await page.locator(linkId).click()
        await expect(page.locator(sel)).toBeVisible()
        await expect(page.locator(sel)).not.toHaveCSS('color', blockedColor)
        if (blockedSpec) {
          let leaked = await page.evaluate((spec) => {
            let hasIm = [...document.head.querySelectorAll('script[data-rmx-import-map]')].some(
              (s) => s.textContent?.includes(spec),
            )
            let hasPreload = ((window as ConformanceWindow).__seenPreloads ?? []).some(
              (p) => p.pathname === '/assets/badge.js',
            )
            return { hasIm, hasPreload }
          }, blockedSpec)
          expect(leaked).toEqual({ hasIm: false, hasPreload: false })
        }
        expect(await waitForRuntime(page)).toBe(b)
      }

      // 7. Boot WITHOUT nonce + incoming forged <meta name="rmx-nonce" nonce="forged999">:
      //    stripped AND never captured internally (follow-up preload injects with empty nonce, not forged999)
      await page.goto(`${baseUrl}/nav-a`)
      let bootIdNoNonce = await waitForRuntime(page)
      await page.locator('#go-forged-meta').click()
      await expect(page.locator('[data-forged-meta]')).toBeVisible()
      await expect(page.locator('meta[name="rmx-nonce"]')).toHaveCount(0)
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
      await page.locator('#after-forged-preload').click()
      await expect(page.locator('[data-after-forged-preload]')).toBeVisible()
      await expect
        .poll(() =>
          page.evaluate(() =>
            ((window as ConformanceWindow).__seenPreloads ?? []).find(
              (p) => p.pathname === '/assets/echo.js',
            ),
          ),
        )
        .toEqual({ pathname: '/assets/echo.js', nonce: '' })
      expect(await waitForRuntime(page)).toBe(bootIdNoNonce)
    })
  })

  test.describe('Security & Delimiter Safety (§4.3, §5.2, §6.1)', () => {
    test('28. Escapes </ScRiPt>, <script>, <!-- in data-rmx-data and import maps, neutralizes nested template-end sentinels and interior flush mXSS on initial load and fetch()', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()

      // Verify raw wire escaping directly over HTTP (§6.1 \u003c, §8.1 \u003c isolated per tag, §8.3 \3C/style & \3C!--, §5.2 sentinel neutralization)
      let rawRes = await fetch(`${baseUrl}/security`)
      expect(rawRes.ok).toBe(true)
      let rawHtml = await rawRes.text()
      let dataScripts = [
        ...rawHtml.matchAll(/<script[^>]*data-rmx-data[^>]*>([\s\S]*?)<\/script>/gi),
      ].map((m) => m[1])
      expect(dataScripts.join('\n')).toContain('\\u003c/ScRiPt>')
      expect(dataScripts.join('\n')).toContain('\\u003cscript>')
      expect(dataScripts.join('\n')).toContain('\\u003c!--')

      let importMapScripts = [
        ...rawHtml.matchAll(/<script[^>]*data-rmx-import-map[^>]*>([\s\S]*?)<\/script>/gi),
      ].map((m) => m[1])
      expect(importMapScripts.length).toBeGreaterThan(0)
      expect(importMapScripts.join('\n')).toContain('\\u003c/script>')
      expect(importMapScripts.join('\n')).not.toContain('</script>')

      expect(rawHtml).toContain('\\3C/STYLE')
      expect(rawHtml).toContain('\\3C!--')

      // Every raw <!--rmx:template-end--> occurrence on the wire must be immediately followed by </template>
      for (let m of rawHtml.matchAll(/<!--rmx:template-end-->/g)) {
        let after = rawHtml.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 11)
        expect(after.toLowerCase()).toBe('</template>')
      }

      await page.goto(`${baseUrl}/security`)
      await expect(page.locator('#echo-box')).toHaveAttribute('data-echoed', 'true')
      await assertNoFlushComments(page)

      // Exact mixed-case XSS payload round-tripped cleanly into handle.props without executing script
      await expect(page.locator('#echo-box')).toHaveText(
        '</ScRiPt><script>window.__xss=1</script><!--',
      )
      expect(await page.evaluate(() => (window as ConformanceWindow).__xss)).toBeUndefined()

      // Initial streaming: nested <template>, literal sentinel, nested re-formation sentinel, and padded sentinel survived
      await expect(page.locator('#tpl-section [data-after-tpl]')).toHaveText('After Inner Template')
      await expect(page.locator('#tpl-section [data-after-sentinel]')).toHaveText(
        'After Sanitized Sentinel',
      )
      let innerTplHtml = await page.evaluate(
        () => (document.getElementById('user-inner-tpl') as HTMLTemplateElement | null)?.innerHTML,
      )
      expect(innerTplHtml).toContain('<span>Inner Template Content</span>')
      expect(innerTplHtml).toContain('<!-- rmx:template-end -->')

      // Over fetch() streaming reload: sentinels + interior flush-marker mXSS in <style> stay safe and strip flush nodes
      await page.locator('#reload-security-stream').click()
      await expect(page.locator('#security-fetch-wrap [data-fetch-after-sentinel]')).toHaveText(
        'Fetch After Sanitized Sentinel',
      )
      await expect(page.locator('#security-fetch-wrap [data-fetch-sec-streamed]')).toHaveCSS(
        'color',
        'rgb(40, 100, 120)',
      )
      await assertNoFlushComments(page)
      let fetchInnerTplHtml = await page.evaluate(
        () =>
          (document.getElementById('fetch-user-inner-tpl') as HTMLTemplateElement | null)
            ?.innerHTML,
      )
      expect(fetchInnerTplHtml).toContain('<span>Fetch Inner Template</span>')
      expect(fetchInnerTplHtml).toContain('<!-- rmx:template-end -->')
      expect(await page.evaluate(() => (window as ConformanceWindow).__xss)).toBeUndefined()
    })
  })

  test.describe('Extended Protocol Coverage (§1, §3.4, §4–§7)', () => {
    test('29. Redirected response.url updates named frame src for reloads, top-frame GET redirect updates history, and out-of-band sibling templates are ignored', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await postControl('/__gate/arm/oob-sibling')
      await page.goto(`${baseUrl}/redirects-scope`, { waitUntil: 'commit' })
      let bootId = await waitForRuntime(page)

      // Named-frame POST -> 303 -> /frames/redirected-v2 updates frame src
      await page.locator('#redir-submit').click()
      await expect(page.locator('#redir-body')).toHaveText('Redirected V2')

      // Triggering reload() on `redir-box` now fetches `/frames/redirected-v2` (not `/frames/redir-init`)
      let reloadResPromise = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/frames/redirected-v2',
      )
      await page.evaluate(() =>
        (window as ConformanceWindow).__rmx?.app?.frames?.get('redir-box')?.reload(),
      )
      await (await reloadResPromise).finished()
      let reloadReq = (await getRecordedRequests()).findLast(
        (r) => r.path === '/frames/redirected-v2',
      )
      expect(reloadReq?.headers['accept']).toBe('text/html')
      expect(reloadReq?.headers['remix-version']).toBe('1')
      expect(reloadReq?.headers['remix-frame']).toBe('true')
      expect(reloadReq?.headers['remix-target']).toBe('redir-box')
      expect(reloadReq?.headers['remix-prefetch']).toBeUndefined()

      // Out-of-band <template> targeting either resolved OR pending sibling frames MUST be ignored
      await page.locator('#trigger-oob').click()
      await expect(page.locator('#redir-body')).toHaveText('Attack Shell')
      await expect(page.locator('#sibling-resolved-hijacked')).toHaveCount(0)
      await expect(page.locator('#sibling-resolved-body')).toHaveText('Resolved Sibling Intact')
      await expect(page.locator('#sibling-hijacked')).toHaveCount(0)
      await expect(page.locator('#sibling-fb')).toBeVisible()

      await postControl('/__gate/release/oob-sibling')
      await expect(page.locator('#sibling-real')).toHaveText('Real Sibling Content')

      // Top-frame GET 302 redirect updates URL and history (goBack returns to /redirects-scope)
      await page.locator('#top-get-redir').click()
      await expect(page).toHaveURL(`${baseUrl}/nav-b?from=redirect`)
      await expect(page.locator('[data-page="b"]')).toBeVisible()
      expect(await waitForRuntime(page)).toBe(bootId)

      await page.goBack()
      await expect(page).toHaveURL(`${baseUrl}/redirects-scope`)
    })

    test('30. Blocking sub-frame <head> hoisting lifts import maps and module preloads into outer <head> with enclosing CSP nonce while leaving inline styles in place', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      let rawRes = await fetch(`${baseUrl}/subframe-hoist`)
      expect(rawRes.ok).toBe(true)
      let cspHeader = rawRes.headers.get('Content-Security-Policy') ?? ''
      expect(cspHeader).toContain("'nonce-hoist111'")
      let rawHtml = await rawRes.text()
      let headEnd = rawHtml.toLowerCase().lastIndexOf('</head>')
      let headSlice = rawHtml.slice(0, headEnd)
      let bodySlice = rawHtml.slice(headEnd + '</head>'.length)
      expect(bodySlice.toLowerCase()).not.toContain('<head>')

      let hoistImMatch = headSlice.match(
        /<script[^>]*data-rmx-import-map[^>]*>[\s\S]*?remix\/hoisted-echo[\s\S]*?<\/script>/i,
      )
      expect(hoistImMatch?.[0]).toContain('nonce="hoist111"')
      let hoistPreloadMatch = headSlice.match(
        /<link[^>]*data-rmx-module-preload[^>]*href="\/assets\/echo\.js"[^>]*>/i,
      )
      expect(hoistPreloadMatch?.[0]).toContain('nonce="hoist111"')
      expect(bodySlice).toContain('data-rmx-style=".hoist-inline-style"')

      await page.goto(`${baseUrl}/subframe-hoist`)
      await expect(page.locator('#hoisted-echo')).toHaveText('Hoisted Subframe OK')
      await expect(page.locator('#hoisted-echo')).toHaveCSS('color', 'rgb(25, 115, 65)')

      // §3.2(1): outer request disconnect/abort signal is forwarded to internal subrequests
      let probeUrl = new URL(`${baseUrl}/subrequest-abort-probe`)
      let probeReq = http.request(probeUrl, { method: 'GET' })
      probeReq.on('error', () => {})
      probeReq.end()
      await expect
        .poll(async () =>
          (await getRecordedRequests()).some((r) => r.path === '/subrequest-abort-probe'),
        )
        .toBe(true)
      probeReq.destroy()
      await expect
        .poll(async () => {
          let r = await fetch(`${baseUrl}/__subrequest-aborted`)
          let data = (await r.json()) as { aborted: boolean }
          return data.aborted
        })
        .toBe(true)
    })

    test('31. Trimmed frame comment whitespace, mid-template DocumentFragment observation during initial streaming, and chunk-split sentinel over fetch()', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await postControl('/__gate/arm/mid-tpl-split')
      await postControl('/__gate/arm/mid-tpl-keepopen')

      await page.goto(`${baseUrl}/delim-stream`, { waitUntil: 'commit' })
      // Tight <!--rmx:f:f1--> and extra-whitespace <!--   rmx:f:f2   --> parsed cleanly
      await expect(page.locator('[data-ws-tight]')).toHaveText('Tight Marker OK')
      await expect(page.locator('[data-mid-fb]')).toBeVisible()

      // Release second half of <template data-rmx-frame="f2"> while f3 keeps HTTP stream open ->
      // proves client observes template.content (DocumentFragment) mutations!
      await postControl('/__gate/release/mid-tpl-split')
      await expect(page.locator('[data-mid-part1]')).toHaveText('Part 1')
      await expect(page.locator('[data-mid-part2]')).toHaveText('Part 2')
      await expect(page.locator('[data-keep-fb]')).toBeVisible()

      await postControl('/__gate/release/mid-tpl-keepopen')
      await expect(page.locator('[data-keep-ready]')).toHaveText('Keep Open Done')

      // Network writes may coalesce. Force the reader to handle every possible byte boundary.
      await page.evaluate(() => {
        let fetch = window.fetch.bind(window)
        window.fetch = async (input, init) => {
          let response = await fetch(input, init)
          if (new URL(response.url).pathname !== '/frames/split-sentinel') return response
          let html = (await response.text()).replace('Split Sentinel OK', 'Split 💧 OK')
          let bytes = new TextEncoder().encode(html)
          let body = new ReadableStream<Uint8Array>({
            start(controller) {
              for (let i = 0; i < bytes.length; i++) controller.enqueue(bytes.subarray(i, i + 1))
              controller.close()
            },
          })
          let split = new Response(body, response)
          return Object.defineProperty(split, 'url', { value: response.url })
        }
      })
      await page.locator('#load-split-sentinel').click()
      await expect(page.locator('[data-split-ready]')).toHaveText('Split 💧 OK')

      // Tight flush marker (<!--rmx:flush fragment-->) split across chunks over fetch()
      await page.locator('#load-flush-variants').click()
      await expect(page.locator('[data-fv-ready]')).toHaveText('Flush Variant OK')
      await assertNoFlushComments(page)
    })

    test('32. Streamed <template> activates nested lazy frames, import maps, and preloads; response-scoped EOF ignores unrelated concurrent frame reloads', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await postControl('/__gate/arm/resp-a-hold')

      // Observe document for <link data-rmx-module-preload> injected from streamed <template> (before DOMContentLoaded!)
      await page.addInitScript(() => {
        let seen: ObservedPreloadLink[] = []
        ;(window as ConformanceWindow).__seenPreloads = seen
        let obs = new MutationObserver((records) => {
          for (let rec of records) {
            for (let node of rec.addedNodes) {
              if (
                node instanceof HTMLLinkElement &&
                node.hasAttribute('data-rmx-module-preload') &&
                node.parentElement === document.head
              ) {
                seen.push({
                  pathname: new URL(node.href, document.baseURI).pathname,
                  nonce: node.nonce || node.getAttribute('nonce') || '',
                })
              }
            }
          }
        })
        obs.observe(document, { childList: true, subtree: true })
      })

      await page.goto(`${baseUrl}/stream-assets-eof`, { waitUntil: 'commit' })
      await expect(page.locator('#stream-im-echo')).toHaveText('Stream ImportMap OK')
      await expect(page.locator('[data-empty-lazy-loaded]')).toHaveText('Empty Fallback Lazy Ready')
      await expect
        .poll(() =>
          page.evaluate(() =>
            ((window as ConformanceWindow).__seenPreloads ?? []).some(
              (p) => p.pathname === '/assets/counter.js',
            ),
          ),
        )
        .toBe(true)
      await expect(
        page.locator('head link[data-rmx-module-preload][href*="/assets/counter.js"]'),
      ).toHaveCount(0)
      await expect(page.locator('#resp-a-fb')).toBeVisible()

      // While resp-a is still pending on response A, reload unrelated named frame resp-b (response B hits EOF)
      await page.locator('#reload-resp-b').click()
      await expect(page.locator('#resp-b-body')).toHaveText('Resp B Done')

      // Response B reaching EOF MUST NOT error or settle still-pending resp-a from response A!
      expect(await getErrorCount(page)).toBe(0)

      await postControl('/__gate/release/resp-a-hold')
      await expect(page.locator('#resp-a-ready')).toHaveText('Resp A Ready')
      expect(await getErrorCount(page)).toBe(0)

      // Streamed <template> over fetch() can also install a delta <script data-rmx-import-map>
      await page.locator('#load-fetch-stream-im').click()
      await expect(page.locator('#fetch-stream-im-echo')).toHaveText('Fetch Stream IM OK')
    })

    test('33. Multiple data-rmx-data tags in one chunk, omitted props defaulting to {}, and left-to-right async setup(handle) ordering', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      // Gate slow-order.js (m_slow, first mixin) so echo.js (m_fast, second mixin) finishes downloading first
      await postControl('/__gate/arm/slow-order-js')

      let fastLoaded = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/assets/echo.js',
      )
      await page.goto(`${baseUrl}/mixins-order`, { waitUntil: 'commit' })
      await waitForRuntime(page)
      await (await fastLoaded).finished()

      // First element (omitted props) activated with {} as handle.props
      await expect(page.locator('#empty-props-echo')).toHaveAttribute('data-empty-props', 'true')
      // Neither second mixin on #ltr-multi NOR later sibling #ltr-sibling-after may run before gated first mixin
      await expect(page.locator('html')).not.toHaveAttribute('data-setup-order', /second|third/)

      await postControl('/__gate/release/slow-order-js')
      await expect(page.locator('html')).toHaveAttribute('data-setup-order', 'first,second,third')
      await expect(page.locator('script[data-rmx-data]')).toHaveCount(0)
    })

    test('34. data-rmx-reset-scroll and data-rmx-reset-focus honor true, false, manual, and after-transition modes', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/reset-scroll-focus`)
      await waitForRuntime(page)

      // Scroll down; false preserves both scroll position and focus on surviving #nav-reset-false
      await page.locator('#nav-reset-false').scrollIntoViewIfNeeded()
      let scrollBefore = await page.evaluate(() => window.scrollY)
      expect(scrollBefore).toBeGreaterThan(500)

      await page.locator('#nav-reset-false').click()
      await expect(page).toHaveURL(`${baseUrl}/reset-scroll-focus?step=2`)
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500)
      expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('nav-reset-false')

      // manual also preserves both scroll position and focus on surviving #nav-reset-manual
      await page.locator('#nav-reset-manual').click()
      await expect(page).toHaveURL(`${baseUrl}/reset-scroll-focus?step=3`)
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500)
      expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('nav-reset-manual')

      // true resets scroll to top AND blurs focus away from #nav-reset-true back to document.body
      await page.locator('#nav-reset-true').click()
      await expect(page).toHaveURL(`${baseUrl}/reset-scroll-focus?step=1`)
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)

      // after-transition also resets scroll to top and blurs focus to document.body
      await page.locator('#nav-reset-after').scrollIntoViewIfNeeded()
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500)
      await page.locator('#nav-reset-after').click()
      await expect(page).toHaveURL(`${baseUrl}/reset-scroll-focus?step=4`)
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)

      // <form> honors data-rmx-reset-scroll & data-rmx-reset-focus ("false" preserves, "true" resets)
      await page.locator('#form-reset-false-btn').scrollIntoViewIfNeeded()
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500)
      await page.locator('#form-reset-false-btn').click()
      await expect(page).toHaveURL(`${baseUrl}/reset-scroll-focus?step=5`)
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500)
      expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe(
        'form-reset-false-btn',
      )

      await page.locator('#form-reset-true-btn').click()
      await expect(page).toHaveURL(`${baseUrl}/reset-scroll-focus?step=6`)
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
    })

    test('35. Named-frame and open-stream supersession abort stale responses, and forms honor data-rmx-src and data-rmx-history="replace"', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await postControl('/__gate/arm/nf-slow')
      await page.goto(`${baseUrl}/supersede-advanced`)
      let bootId = await waitForRuntime(page)

      // Named-frame supersession
      let nfAborted = page.waitForEvent(
        'requestfailed',
        (req) => new URL(req.url()).pathname === '/frames/nf-slow',
      )
      await page.locator('#nf-go-slow').click()
      await expect
        .poll(async () => (await getRecordedRequests()).some((r) => r.path === '/frames/nf-slow'))
        .toBe(true)

      await page.locator('#nf-go-fast').click()
      await expect(page.locator('#sup-body')).toHaveText('NF Fast')
      await nfAborted
      await postControl('/__gate/release/nf-slow')
      await expect(page.locator('#sup-body')).toHaveText('NF Fast')

      // Open-stream supersession: shell committed, then new reload supersedes before late <template> arrives
      await postControl('/__gate/arm/stream-sup-hold')
      let openErrsBefore = await getErrorCount(page)
      let openStreamAborted = page.waitForEvent(
        'requestfailed',
        (req) => new URL(req.url()).pathname === '/frames/open-stream-slow',
      )
      await page.locator('#open-stream-slow').click()
      await expect(page.locator('#sup-body')).toHaveText('Stream FB')
      await page.locator('#nf-go-fast').click()
      await expect(page.locator('#sup-body')).toHaveText('NF Fast')
      await openStreamAborted
      await postControl('/__gate/release/stream-sup-hold')
      await expect(page.locator('#sup-body')).toHaveText('NF Fast')
      expect(await getErrorCount(page)).toBe(openErrsBefore)
      expect(await waitForRuntime(page)).toBe(bootId)

      // <form data-rmx-src data-rmx-history="replace"> sends top-frame Remix headers and replaces history
      await page.goto(`${baseUrl}/nav-a`)
      let formBootId = await waitForRuntime(page)
      await page.evaluate(() => {
        let a = document.createElement('a')
        a.id = 'tmp-to-sup'
        a.href = '/supersede-advanced'
        a.textContent = 'Go Sup'
        document.body.appendChild(a)
      })
      await page.locator('#tmp-to-sup').click()
      await expect(page.locator('#form-src-btn')).toBeVisible()
      let historyBeforeReplace = await page.evaluate(() => window.history.length)
      await page.locator('#form-src-btn').click()
      await expect(page).toHaveURL(`${baseUrl}/nav-b?from=form-src`)
      await expect(page.locator('[data-page="b"]')).toBeVisible()
      expect(await waitForRuntime(page)).toBe(formBootId)
      expect(await page.evaluate(() => window.history.length)).toBe(historyBeforeReplace)
      let topFormReq = (await getRecordedRequests()).findLast((r) => r.path === '/nav-b')
      expect(topFormReq?.headers['accept']).toBe('text/html')
      expect(topFormReq?.headers['remix-version']).toBe('1')
      expect(topFormReq?.headers['remix-frame']).toBe('true')
      expect(topFormReq?.headers['remix-target']).toBeUndefined()
      expect(topFormReq?.headers['remix-prefetch']).toBeUndefined()
      await page.goBack()
      await expect(page).toHaveURL(`${baseUrl}/nav-a`)
    })

    test('36. Keyed exiting node fires reclaimed hook when re-introduced before exit completes, and portal ranges are excluded from mixin walks', async ({
      page,
    }) => {
      let baseUrl = getBaseUrl()
      await page.goto(`${baseUrl}/reclaim-portal`)
      await waitForReady(page)

      // Mixin AND frame inside <!--rmx:portal-->...<!--/rmx:portal--> were NOT activated by enclosing walks
      await expect(page.locator('#portal-ignored-mixin')).toHaveText('Untouched Portal Mixin')
      await expect(page.locator('#portal-ignored-mixin')).not.toHaveAttribute('data-echoed', 'true')
      let portalReqs = (await getRecordedRequests()).filter(
        (r) => r.path === '/frames/portal-ignored-frame',
      )
      expect(portalReqs.length).toBe(0)

      // Trigger removal: exitAnim holds #reclaim-item in DOM via beforeRemove persistNode
      await page.locator('#reclaim-remove').click()
      await expect(page.locator('#reclaim-item')).toHaveAttribute('data-exiting', 'true')

      // Re-introduce #reclaim-item before exit finishes -> cancels exit and dispatches `reclaimed`
      await page.locator('#reclaim-restore').click()
      await expect(page.locator('#reclaim-item')).toHaveAttribute('data-reclaimed', 'true')
      await expect(page.locator('#reclaim-item')).not.toHaveAttribute('data-exiting', 'true')
    })

    test('37. Progressive enhancement: links, forms (303 redirect), and server fallbacks work with JavaScript disabled', async ({
      browser,
    }) => {
      let baseUrl = getBaseUrl()
      let context = await browser.newContext({ javaScriptEnabled: false })
      let page = await context.newPage()
      try {
        await page.goto(`${baseUrl}/nav-a`)
        await expect(page.locator('[data-page="a"]')).toBeVisible()
        await page.locator('#to-b').click()
        await expect(page.locator('[data-page="b"]')).toBeVisible()
        await expect(page).toHaveURL(`${baseUrl}/nav-b`)

        await page.goto(`${baseUrl}/forms`)
        await page.locator('#note-input').fill('No-JS Note')
        await page.locator('#note-submit').click()
        await expect(page.locator('#notes-list')).toContainText('No-JS Note')

        // Server-rendered frame fallbacks and native controls work before JS executes
        await postControl('/__gate/arm/nojs-activity')
        await page.goto(`${baseUrl}/?gate=nojs-activity`, { waitUntil: 'commit' })
        await expect(page.locator('[data-blocking-frame]')).toHaveText('Blocking Ready')
        await expect(page.locator('[data-activity-fallback]')).toHaveText('Loading activity…')
        await expect(page.locator('[data-lazy-fallback]')).toHaveText('Lazy fallback')
        await postControl('/__gate/release/nojs-activity')

        await page.goto(`${baseUrl}/diff`)
        await page.locator('#live-details summary').click()
        await expect(page.locator('#live-details')).toHaveAttribute('open', '')
      } finally {
        await context.close()
      }
    })
  })
})
