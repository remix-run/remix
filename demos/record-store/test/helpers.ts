import * as assert from 'remix/assert'
import { createCookie } from 'remix/cookie'
import { notInList } from 'remix/data-table'
import { SetCookie, Cookie } from 'remix/headers'
import { createMemorySessionStorage } from 'remix/session-storage/memory'
import type { Page } from 'playwright'

import { db, loadAppMigrations, loadAppSeed } from '../app/db.ts'
import { albums } from '../app/data/schema.ts'
import { createRecordStoreRouter } from '../app/router.ts'

export async function createTestRouter(options: { albumIds?: number[] } = {}) {
  await db.reset({ migrations: await loadAppMigrations(), seed: await loadAppSeed() })
  if (options.albumIds) {
    await db.deleteMany(albums, { where: notInList('id', options.albumIds) })
  }

  let sessionCookie = createCookie('session', {
    secrets: ['s3cr3t-k3y-for-d3mo'],
    httpOnly: true,
    sameSite: 'Lax',
    maxAge: 2592000,
    path: '/',
  })
  let sessionStorage = createMemorySessionStorage()

  return createRecordStoreRouter({
    sessionCookie,
    sessionStorage,
  })
}

/**
 * Extract a specific cookie value from Set-Cookie headers
 */
export function getCookie(response: Response, name: string): string | null {
  let setCookieHeaders = response.headers.getSetCookie()

  for (let header of setCookieHeaders) {
    let setCookie = new SetCookie(header)
    if (setCookie.name === name) {
      return setCookie.value ?? null
    }
  }

  return null
}

/**
 * Extract session cookie from Set-Cookie headers
 */
export function getSessionCookie(response: Response): string | null {
  return getCookie(response, 'session')
}

/**
 * Create a request with a session cookie
 */
export function requestWithSession(
  url: string,
  sessionCookie: string,
  init?: RequestInit,
): Request {
  let cookie = new Cookie({ session: sessionCookie })

  return new Request(url, {
    ...init,
    headers: {
      ...init?.headers,
      Cookie: cookie.toString(),
    },
  })
}

/**
 * Assert that HTML contains a substring
 */
export function assertContains(html: string, text: string): void {
  if (!html.includes(text)) {
    throw new Error(`Expected HTML to contain "${text}"`)
  }
}

/**
 * Assert that HTML does not contain a substring
 */
export function assertNotContains(html: string, text: string): void {
  if (html.includes(text)) {
    throw new Error(`Expected HTML to not contain "${text}"`)
  }
}

/**
 * Login and return the session cookie
 */
export async function login(router: any, email: string, password: string): Promise<string> {
  let loginResponse = await router.fetch('https://remix.run/login', {
    method: 'POST',
    body: new URLSearchParams({ email, password }),
    redirect: 'manual',
  })

  let sessionId = getSessionCookie(loginResponse)
  if (!sessionId) {
    throw new Error('Failed to get session cookie from login response')
  }

  return sessionId
}

/**
 * Login as admin and return the session cookie
 */
export function loginAsAdmin(router: any): Promise<string> {
  return login(router, 'admin@recordstore.com', 'admin123')
}

/**
 * Login as customer and return the session cookie
 */
export function loginAsCustomer(router: any): Promise<string> {
  return login(router, 'customer@example.com', 'password123')
}

export async function expectSelectedImage(page: Page, imageNumber: number): Promise<void> {
  await page.waitForFunction((selected) => {
    let image = document.querySelector(`img[alt="Image ${selected} of 3"]`)
    let viewport = image?.parentElement?.parentElement?.parentElement
    return (
      image instanceof HTMLImageElement &&
      image.complete &&
      image.naturalWidth > 0 &&
      viewport != null &&
      Math.abs(image.getBoundingClientRect().left - viewport.getBoundingClientRect().left) < 1
    )
  }, imageNumber)
  assert.equal(
    await page.getByRole('img', { name: `Image ${imageNumber} of 3` }).getAttribute('loading'),
    'eager',
  )
}

export async function waitForApp(page: Page): Promise<void> {
  await page.evaluate(async () => {
    let script = document.querySelector<HTMLScriptElement>('script[type="module"][src]')
    if (!script) throw new Error('Missing app entry')
    let { app } = await import(script.src)
    await app.ready()
  })
}
