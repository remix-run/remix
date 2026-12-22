import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

process.env.SESSION_SECRET = 'test-session-secret'

const { db, loadAppMigrations } = await import('./db.ts')
const { router } = await import('./router.ts')
const { routes } = await import('./routes.ts')

await db.reset({ migrations: await loadAppMigrations() })

describe('security middleware', () => {
  it('rejects auth mutations with missing or invalid CSRF tokens', async () => {
    let anonymousSession = await createAnonymousSession()

    await assertCsrfProtected((csrfToken) =>
      formRequest(routes.auth.signup.action.href(), {
        cookie: anonymousSession.cookie,
        csrfToken,
        fields: {
          username: uniqueUsername('csrf-signup'),
          password: 'password123',
        },
        method: 'POST',
      }),
    )

    await assertCsrfProtected((csrfToken) =>
      formRequest(routes.auth.login.action.href(), {
        cookie: anonymousSession.cookie,
        csrfToken,
        fields: {
          username: 'csrf-login',
          password: 'password123',
        },
        method: 'POST',
      }),
    )

    let authenticatedSession = await createAuthenticatedSession()

    await assertCsrfProtected((csrfToken) =>
      formRequest(routes.auth.logout.href(), {
        cookie: authenticatedSession.cookie,
        csrfToken,
        method: 'POST',
      }),
    )
  })

  it('rejects schedule mutations with missing or invalid CSRF tokens', async () => {
    let session = await createAuthenticatedSession()
    let schedule = await createSchedule(session, 'csrf baseline schedule')

    await assertCsrfProtected((csrfToken) =>
      jsonRequest(routes.schedules.create.href(), {
        body: { name: 'csrf schedule' },
        cookie: session.cookie,
        csrfToken,
        method: 'POST',
      }),
    )

    await assertCsrfProtected((csrfToken) =>
      jsonRequest(routes.schedules.update.href({ scheduleId: String(schedule.id) }), {
        body: {
          name: schedule.name,
          baseRevision: schedule.revision,
          blocks: [],
        },
        cookie: session.cookie,
        csrfToken,
        method: 'PUT',
      }),
    )

    await assertCsrfProtected((csrfToken) =>
      jsonRequest(routes.schedules.destroy.href({ scheduleId: String(schedule.id) }), {
        cookie: session.cookie,
        csrfToken,
        method: 'DELETE',
      }),
    )
  })

  it('accepts valid CSRF tokens for auth and schedule mutations', async () => {
    let anonymousSession = await createAnonymousSession()

    let signupResponse = await router.fetch(
      formRequest(routes.auth.signup.action.href(), {
        cookie: anonymousSession.cookie,
        csrfToken: anonymousSession.csrfToken,
        fields: {
          username: uniqueUsername('valid-signup'),
          password: 'password123',
        },
        method: 'POST',
      }),
    )
    assert.equal(signupResponse.status, 303)

    let cookie = mergeCookie(anonymousSession.cookie, signupResponse.headers)
    let homeResponse = await router.fetch(pageRequest(routes.home.index.href(), { cookie }))
    cookie = mergeCookie(cookie, homeResponse.headers)
    let csrfToken = extractCsrfToken(await homeResponse.text())

    let createScheduleResponse = await router.fetch(
      jsonRequest(routes.schedules.create.href(), {
        body: { name: 'valid csrf schedule' },
        cookie,
        csrfToken,
        method: 'POST',
      }),
    )
    assert.equal(createScheduleResponse.status, 201)
  })
})

type SessionFixture = {
  cookie: string
  csrfToken: string
}

async function createAnonymousSession(): Promise<SessionFixture> {
  let response = await router.fetch(pageRequest(routes.auth.signup.index.href()))
  let cookie = mergeCookie('', response.headers)
  let csrfToken = extractCsrfToken(await response.text())

  return { cookie, csrfToken }
}

async function createAuthenticatedSession(): Promise<SessionFixture> {
  let session = await createAnonymousSession()

  let signupResponse = await router.fetch(
    formRequest(routes.auth.signup.action.href(), {
      cookie: session.cookie,
      csrfToken: session.csrfToken,
      fields: {
        username: uniqueUsername('auth'),
        password: 'password123',
      },
      method: 'POST',
    }),
  )

  assert.equal(signupResponse.status, 303)
  let cookie = mergeCookie(session.cookie, signupResponse.headers)

  let homeResponse = await router.fetch(
    pageRequest(routes.home.index.href(), {
      cookie,
    }),
  )

  cookie = mergeCookie(cookie, homeResponse.headers)
  let csrfToken = extractCsrfToken(await homeResponse.text())

  return { cookie, csrfToken }
}

async function createSchedule(session: SessionFixture, name: string) {
  let response = await router.fetch(
    jsonRequest(routes.schedules.create.href(), {
      body: { name },
      cookie: session.cookie,
      csrfToken: session.csrfToken,
      method: 'POST',
    }),
  )

  assert.equal(response.status, 201)

  let json = await response.json()
  return json.schedule as {
    id: number
    name: string
    revision: number
  }
}

async function assertCsrfProtected(buildRequest: (csrfToken?: string) => Request) {
  await assertCsrfRejection(buildRequest(undefined), 'missing')
  await assertCsrfRejection(buildRequest('invalid-token'), 'invalid')
}

async function assertCsrfRejection(request: Request, reason: 'invalid' | 'missing') {
  let response = await router.fetch(request)

  assert.equal(response.status, 403)
  assert.equal(await response.text(), `Forbidden: ${reason} CSRF token`)
}

function pageRequest(path: string, init?: { cookie?: string }) {
  let headers = new Headers({ Accept: 'text/html' })
  if (init?.cookie) headers.set('Cookie', init.cookie)

  return new Request(url(path), { headers })
}

function formRequest(
  path: string,
  init: {
    cookie?: string
    csrfToken?: string
    fields?: Record<string, string>
    method: string
  },
) {
  let formData = new FormData()

  for (let [name, value] of Object.entries(init.fields ?? {})) {
    formData.set(name, value)
  }

  if (init.csrfToken !== undefined) {
    formData.set('_csrf', init.csrfToken)
  }

  let headers = new Headers()
  if (init.cookie) headers.set('Cookie', init.cookie)

  return new Request(url(path), {
    body: formData,
    headers,
    method: init.method,
  })
}

function jsonRequest(
  path: string,
  init: {
    body?: unknown
    cookie?: string
    csrfToken?: string
    method: string
  },
) {
  let headers = new Headers({ Accept: 'application/json' })
  if (init.body !== undefined) headers.set('Content-Type', 'application/json')
  if (init.cookie) headers.set('Cookie', init.cookie)
  if (init.csrfToken !== undefined) headers.set('X-Csrf-Token', init.csrfToken)

  return new Request(url(path), {
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    headers,
    method: init.method,
  })
}

function url(path: string) {
  return new URL(path, 'http://localhost').href
}

function extractCsrfToken(html: string) {
  let match = html.match(/<input[^>]*name="_csrf"[^>]*value="([^"]+)"/)
  assert.ok(match, 'Expected rendered page to include a CSRF input')
  return match[1]!
}

function mergeCookie(currentCookie: string, headers: Headers) {
  let setCookie = headers.get('Set-Cookie')
  if (!setCookie) return currentCookie

  let cookiePair = setCookie.split(';', 1)[0]!
  if (!currentCookie) return cookiePair

  let cookieName = cookiePair.split('=', 1)[0]
  let existingPairs = currentCookie
    .split('; ')
    .filter((pair) => pair.split('=', 1)[0] !== cookieName)

  return [...existingPairs, cookiePair].join('; ')
}

let usernameCounter = 0

function uniqueUsername(prefix: string) {
  return `${prefix.slice(0, 16)}-${process.pid}-${usernameCounter++}`
}
