import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie, type CookieOptions } from '@remix-run/cookie'
import { SetCookie } from '@remix-run/headers/set-cookie'
import { createSession, Session } from '@remix-run/session'
import { createCookieSessionStorage } from '@remix-run/session/cookie-storage'
import { createMemorySessionStorage } from '@remix-run/session/memory-storage'
import { createRouter } from '@remix-run/fetch-router'

import { inheritSession, session as sessionMiddleware } from './session.ts'

function createSessionRouter(cookieOptions?: CookieOptions) {
  let cookie = createCookie('__sess', { secrets: ['secret1'], ...cookieOptions })
  let router = createRouter({
    middleware: [sessionMiddleware(cookie, createCookieSessionStorage())],
  })
  return { cookie, router }
}

function createRequest(fromResponse?: Response, url = 'https://remix.run'): Request {
  let headers = new Headers()
  if (fromResponse) {
    let setCookie = fromResponse.headers.getSetCookie()
    if (setCookie.length > 0) {
      let cookie = new SetCookie(setCookie[0])
      headers.append('Cookie', `${cookie.name}=${cookie.value}`)
    }
  }
  return new Request(url, { headers })
}

describe('session middleware', () => {
  it('defaults HttpOnly to true and Secure to the request protocol', async () => {
    let { router } = createSessionRouter()
    router.map('/', ({ session }) => {
      session.set('userId', '123')
      return new Response('ok')
    })

    let httpsCookie = new SetCookie(
      (await router.fetch('https://remix.run')).headers.getSetCookie()[0],
    )
    assert.equal(httpsCookie.httpOnly, true)
    assert.equal(httpsCookie.secure, true)

    let httpCookie = new SetCookie(
      (await router.fetch('http://localhost')).headers.getSetCookie()[0],
    )
    assert.equal(httpCookie.httpOnly, true)
    assert.equal(httpCookie.secure, undefined)
  })

  it('preserves explicit Secure cookie overrides', async () => {
    let { router: insecureRouter } = createSessionRouter({ secure: false })
    insecureRouter.map('/', ({ session }) => {
      session.set('userId', '123')
      return new Response('ok')
    })

    let httpsResponse = await insecureRouter.fetch('https://remix.run')
    assert.equal(new SetCookie(httpsResponse.headers.getSetCookie()[0]).secure, undefined)

    let { router: secureRouter } = createSessionRouter({ secure: true })
    secureRouter.map('/', ({ session }) => {
      session.set('userId', '123')
      return new Response('ok')
    })

    let httpResponse = await secureRouter.fetch('http://localhost')
    assert.equal(new SetCookie(httpResponse.headers.getSetCookie()[0]).secure, true)
  })

  it('respects and warns about explicitly disabling HTTP-only', async (t) => {
    let consoleWarn = t.mock.method(console, 'warn', () => {})
    let { router } = createSessionRouter({ httpOnly: false })

    router.map('/', ({ session }) => {
      session.set('userId', '123')
      return new Response('ok')
    })

    let response = await router.fetch('https://remix.run')
    let setCookie = new SetCookie(response.headers.getSetCookie()[0])

    assert.equal(setCookie.httpOnly, undefined)
    assert.equal(consoleWarn.mock.calls.length, 1)
    assert.deepEqual(consoleWarn.mock.calls[0].arguments, [
      'Session cookie "__sess" is configured with httpOnly: false and may be accessible to client-side JavaScript.',
    ])
  })

  it('persists session data across requests and omits Set-Cookie on unmodified reads', async () => {
    let { router } = createSessionRouter()

    router.map('/', ({ session }) => {
      session.set('count', Number(session.get('count') ?? 0) + 1)
      return new Response(`Count: ${session.get('count')}`)
    })
    router.map('/read', ({ session }) => new Response(`Count: ${session.get('count')}`))

    let response1 = await router.fetch('https://remix.run')
    assert.equal(await response1.text(), 'Count: 1')

    let readResponse = await router.fetch(createRequest(response1, 'https://remix.run/read'))
    assert.equal(await readResponse.text(), 'Count: 1')
    assert.deepEqual(readResponse.headers.getSetCookie(), [])

    let response2 = await router.fetch(createRequest(response1))
    assert.equal(await response2.text(), 'Count: 2')
  })

  it('appends Set-Cookie when the handler returns an immutable fetch() response', async () => {
    let { router } = createSessionRouter()

    router.map('/', ({ session }) => {
      session.set('userId', '123')
      return fetch('data:text/plain,ok')
    })
    router.map('/read', ({ session }) => new Response(String(session.get('userId') ?? 'none')))

    let response = await router.fetch('https://remix.run')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'ok')

    let setCookies = response.headers.getSetCookie()
    assert.equal(setCookies.length, 1)
    assert.equal(new SetCookie(setCookies[0]).name, '__sess')

    let followUp = await router.fetch(createRequest(response, 'https://remix.run/read'))
    assert.equal(await followUp.text(), '123')
  })

  it('throws if the session cookie is not signed', () => {
    let cookie = createCookie('__sess', { secrets: [] })
    let storage = createCookieSessionStorage()

    assert.throws(() => {
      sessionMiddleware(cookie, storage)
    }, new Error('Session cookie must be signed'))
  })

  it('throws at request time if the session is already started', async () => {
    let cookie = createCookie('__sess', { secrets: ['secret1'] })
    let storage = createCookieSessionStorage()

    let router = createRouter({
      middleware: [sessionMiddleware(cookie, storage), sessionMiddleware(cookie, storage)],
    })

    router.map('/', () => new Response('Home'))

    await assert.rejects(async () => {
      await router.fetch('https://remix.run')
    }, new Error('Existing session found, refusing to overwrite'))
  })

  it('throws at request time if the session is modified by another middleware/handler', async () => {
    let { router } = createSessionRouter()

    router.map('/', (context) => {
      context.set(Session, createSession())
      return new Response('Home')
    })

    await assert.rejects(async () => {
      await router.fetch('https://remix.run')
    }, new Error('Cannot save session that was initialized by another middleware/handler'))
  })

  it('does not overwrite cookies set by other middleware/handlers', async () => {
    let { router } = createSessionRouter()

    router.map('/', ({ session }) => {
      session.set('count', Number(session.get('count') ?? 0) + 1)
      return new Response(`Count: ${session.get('count')}`, {
        headers: {
          'Set-Cookie': `count=${session.get('count')}`,
        },
      })
    })

    let response = await router.fetch('https://remix.run')

    let setCookies = response.headers.getSetCookie()
    assert.equal(setCookies.length, 2)
    assert.equal(setCookies[0], 'count=1')
    assert.equal(new SetCookie(setCookies[1]).name, '__sess')
  })

  it('shares the session and its flash messages with internal requests that inherit it', async () => {
    let cookie = createCookie('__sess', { secrets: ['secret1'] })
    let router = createRouter({
      middleware: [sessionMiddleware(cookie, createMemorySessionStorage())],
    })
    router.map('/flash', ({ session }) => {
      session.flash('message', 'Saved!')
      return new Response('ok')
    })
    router.map('/message', ({ session }) => new Response(String(session.get('message') ?? 'none')))
    router.map('/', async (context) => {
      let first = new Request(new URL('/message', context.url), { headers: context.headers })
      inheritSession(first, context)
      let second = new Request(new URL('/message', context.url), { headers: context.headers })
      inheritSession(second, context)
      let independent = new Request(new URL('/message', context.url), { headers: context.headers })
      let texts = [
        await (await context.router.fetch(first)).text(),
        await (await context.router.fetch(second)).text(),
        await (await context.router.fetch(independent)).text(),
      ]
      return new Response(texts.join(','))
    })

    let flashResponse = await router.fetch('https://remix.run/flash')
    let response = await router.fetch(createRequest(flashResponse))
    // The independent request saw storage after the first internal request cleared the flash.
    assert.equal(await response.text(), 'Saved!,Saved!,none')

    let nextRequest = new Request('https://remix.run/message', {
      headers: createRequest(flashResponse).headers,
    })
    assert.equal(await (await router.fetch(nextRequest)).text(), 'none')
  })

  it('ignores sessions inherited from another session middleware', async () => {
    let outerRouter = createRouter({
      middleware: [
        sessionMiddleware(
          createCookie('__outer', { secrets: ['secret1'] }),
          createMemorySessionStorage(),
        ),
      ],
    })
    let innerRouter = createRouter({
      middleware: [
        sessionMiddleware(
          createCookie('__inner', { secrets: ['secret1'] }),
          createMemorySessionStorage(),
        ),
      ],
    })
    innerRouter.map('/', ({ session }) => new Response(String(session.get('userId') ?? 'none')))
    outerRouter.map('/', async (context) => {
      context.session.set('userId', '123')
      let request = new Request('https://remix.run', { headers: context.headers })
      inheritSession(request, context)
      return innerRouter.fetch(request)
    })

    let response = await outerRouter.fetch('https://remix.run')
    assert.equal(await response.text(), 'none')
  })
})
