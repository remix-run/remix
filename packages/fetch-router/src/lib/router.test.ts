import * as assert from '@remix-run/assert'
import { RoutePattern } from '@remix-run/route-pattern'
import { createMultiMatcher, type MultiMatcher } from '@remix-run/route-pattern/match'
import { describe, it } from '@remix-run/test'

import { createRoutes as route } from '../routes.ts'
import type { Action, Controller } from './controller.ts'
import type { Middleware, NextFunction } from './middleware.ts'
import { createContextKey, type RequestContext } from './request-context.ts'
import { createRouter, type MatchData } from './router.ts'

describe('router.fetch()', () => {
  it('can be passed as a direct function reference', async () => {
    let router = createRouter()
    router.get('/', () => new Response('Home'))

    let fetch = router.fetch

    assert.equal(fetch.length, 1)
    assert.equal(await (await fetch('https://remix.run')).text(), 'Home')
  })

  it('fetches a route', async () => {
    let router = createRouter()
    router.get('/', () => new Response('Home'))

    let response = await router.fetch('https://remix.run')

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Home')
  })

  it('uses a URL input', async () => {
    let router = createRouter()
    router.get('/users/:id', ({ params }) => new Response(`User ${params.id}`))

    let response = await router.fetch(new URL('https://remix.run/users/42'))

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'User 42')
  })

  it('uses a Request input directly', async () => {
    let router = createRouter()
    let request = new Request('https://remix.run')

    router.get('/', (context) => {
      assert.equal(context.request, request)
      return new Response('Home')
    })

    let response = await router.fetch(request)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Home')
  })

  it('fetches a route with middleware', async () => {
    let routes = route({
      home: '/',
    })

    let requestLog: string[] = []
    let router = createRouter()

    router.get(routes.home, {
      middleware: [
        (_, next) => {
          requestLog.push('middleware')
          return next()
        },
      ],
      handler() {
        return new Response('Home')
      },
    })

    let response = await router.fetch('https://remix.run')

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Home')
    assert.deepEqual(requestLog, ['middleware'])
  })

  it('allows router middleware to short-circuit before route matching', async () => {
    let requestLog: string[] = []
    let router = createRouter({
      middleware: [
        () => {
          requestLog.push('router-short-circuit')
          return new Response('Unauthorized', { status: 401 })
        },
      ],
    })

    router.get('/', {
      middleware: [
        (_, next) => {
          requestLog.push('action-middleware')
          return next()
        },
      ],
      handler() {
        requestLog.push('handler')
        return new Response('Home')
      },
    })

    let response = await router.fetch('https://remix.run')
    assert.equal(response.status, 401)
    assert.equal(await response.text(), 'Unauthorized')
    assert.deepEqual(requestLog, ['router-short-circuit'])
  })

  it('fetches a route with specific method actions', async () => {
    let routes = route({
      home: '/',
    })

    let router = createRouter()

    router.get(routes.home, () => new Response('GET'))
    router.head(routes.home, () => new Response('HEAD'))
    router.post(routes.home, () => new Response('POST'))
    router.put(routes.home, () => new Response('PUT'))
    router.patch(routes.home, () => new Response('PATCH'))
    router.delete(routes.home, () => new Response('DELETE'))
    router.options(routes.home, () => new Response('OPTIONS'))

    for (let method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      let response = await router.fetch('https://remix.run', { method })
      assert.equal(response.status, 200)
      assert.equal(await response.text(), method)
    }
  })

  it('replaces corresponding options set in the original Request when init is provided', async () => {
    let router = createRouter()
    let originalRequest = new Request('https://remix.run', {
      method: 'POST',
      headers: { From: 'user@remix.run', 'X-Original': 'yes' },
    })

    router.put('/', (context) => {
      assert.notEqual(context.request, originalRequest)
      return Response.json({
        method: context.method,
        from: context.headers.get('From'),
        original: context.headers.get('X-Original'),
      })
    })

    let response = await router.fetch(originalRequest, {
      method: 'PUT',
      headers: { From: 'admin@remix.run' },
    })

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      method: 'PUT',
      from: 'admin@remix.run',
      original: null,
    })
    assert.equal(originalRequest.method, 'POST')
    assert.equal(originalRequest.headers.get('From'), 'user@remix.run')
  })

  it('returns a rejected promise rather than throwing synchronously on invalid URL input', async () => {
    let router = createRouter()
    router.get('/', () => new Response('Home'))

    let promise = router.fetch('not a valid url')
    await assert.rejects(promise, TypeError)
  })

  it('runs router middleware even when there are no routes', async () => {
    let requestLog: string[] = []
    let router = createRouter({
      middleware: [
        (_, next) => {
          requestLog.push('middleware')
          return next()
        },
      ],
    })

    let response = await router.fetch('https://remix.run/nonexistent')
    assert.equal(response.status, 404)
    assert.equal(await response.text(), 'Not Found: /nonexistent')
    assert.deepEqual(requestLog, ['middleware'])
  })

  it('runs router middleware even when no route matches', async () => {
    let requestLog: string[] = []
    let router = createRouter({
      middleware: [
        (_, next) => {
          requestLog.push('middleware')
          return next()
        },
      ],
    })

    router.get('/', () => new Response('Home'))

    let response = await router.fetch('https://remix.run/nonexistent')
    assert.equal(response.status, 404)
    assert.equal(await response.text(), 'Not Found: /nonexistent')
    assert.deepEqual(requestLog, ['middleware'])
  })
})

describe('router.map() with single routes', () => {
  it('maps a single route to a request handler', async () => {
    let routes = route({
      home: '/',
    })

    let router = createRouter()

    router.map(routes.home, () => new Response('Home'))

    let response = await router.fetch('https://remix.run')

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Home')
  })

  it('maps a single route to an action with middleware', async () => {
    let routes = route({
      profile: '/profile/:id',
    })

    let requestLog: string[] = []
    let router = createRouter()

    function middleware(context: RequestContext<{ id: string }>, next: NextFunction) {
      requestLog.push(`middleware ${context.params.id}`)
      return next()
    }

    router.map(routes.profile, {
      middleware: [middleware],
      handler() {
        requestLog.push('action')
        return new Response('OK')
      },
    })

    let response = await router.fetch('https://remix.run/profile/1')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'OK')

    assert.deepEqual(requestLog, ['middleware 1', 'action'])
  })

  it('matches any request method', async () => {
    let router = createRouter()

    router.map('/', ({ method }) => new Response(method))

    for (let method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      let response = await router.fetch('https://remix.run', { method })
      assert.equal(response.status, 200)
      assert.equal(await response.text(), method)
    }
  })

  it('maps pre-parsed RoutePattern instances', async () => {
    let router = createRouter()

    router.map(RoutePattern.parse('/users/:id'), ({ params }) => new Response(`User ${params.id}`))

    let response = await router.fetch('https://remix.run/users/99')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'User 99')
  })

  it('rejects invalid action values for single routes', () => {
    let router = createRouter()

    assert.throws(
      () => router.map('/home', { handler: 'not-a-fn' } as any),
      /Expected a request handler function or action object with a function `handler` property/,
    )
  })
})

describe('router.map()', () => {
  it('maps route maps to controllers', async () => {
    let routes = route({
      home: '/',
      blog: {
        index: { method: 'GET', pattern: '/blog' },
        create: { method: 'POST', pattern: '/blog' },
        show: '/blog/:id',
      },
    })

    let router = createRouter()

    router.map(routes, {
      actions: {
        home() {
          return new Response('Home')
        },
      },
    })

    router.map(routes.blog, {
      actions: {
        index() {
          return new Response('Blog')
        },
        create() {
          return new Response('Blog Post Created')
        },
        show({ params }) {
          return new Response(`Blog Post ${params.id}`)
        },
      },
    })

    let response = await router.fetch('https://remix.run')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Home')

    response = await router.fetch('https://remix.run/blog')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Blog')

    response = await router.fetch('https://remix.run/blog', { method: 'POST' })
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Blog Post Created')

    response = await router.fetch('https://remix.run/blog/1')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Blog Post 1')
  })

  it('maps a route map to actions with middleware', async () => {
    let routes = route({
      home: '/',
    })

    let requestLog: string[] = []
    let router = createRouter()

    function middleware(_: RequestContext, next: NextFunction) {
      requestLog.push('middleware')
      return next()
    }

    router.map(routes, {
      middleware: [middleware],
      actions: {
        home() {
          requestLog.push('action')
          return new Response('OK')
        },
      },
    })

    let response = await router.fetch('https://remix.run/')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'OK')

    assert.deepEqual(requestLog, ['middleware', 'action'])
  })

  it('requires controllers to define actions under `actions`', async () => {
    let routes = route({
      home: '/',
    })

    let router = createRouter()

    // This is a compile-time type check only - we use a never-executed block
    // to verify that TypeScript catches the error without running the code.
    if (false as boolean) {
      let invalidController: Controller<typeof routes, RequestContext> = {
        // @ts-expect-error - controllers must define actions under `actions`
        home() {
          return new Response('OK')
        },
      }

      router.map(routes, invalidController)
    }
  })

  it('rejects controllers without an object actions property', () => {
    let routes = route({
      home: '/',
    })

    let router = createRouter()

    assert.throws(
      () =>
        router.map(routes, {
          actions: undefined,
        } as any),
      /Expected a controller with an object `actions` property/,
    )
  })

  it('rejects action objects without function handlers', () => {
    let routes = route({
      home: '/',
    })

    let router = createRouter()

    assert.throws(
      () =>
        router.map(routes, {
          actions: {
            home: {
              handler: 1,
            },
          },
        } as any),
      /Expected a request handler function or action object with a function `handler` property/,
    )
  })

  it('rejects nested route map keys in controller actions', () => {
    let routes = route({
      home: '/',
      blog: {
        index: '/blog',
      },
    })

    let router = createRouter()

    assert.throws(
      () =>
        router.map(routes, {
          actions: {
            home() {
              return new Response('Home')
            },
            blog: {
              actions: {
                index() {
                  return new Response('Blog')
                },
              },
            },
          },
        } as any),
      /Cannot map nested route map key `blog` in controller actions/,
    )
  })

  it('rejects unknown controller action keys', () => {
    let routes = route({
      home: '/',
    })

    let router = createRouter()

    assert.throws(
      () =>
        router.map(routes, {
          actions: {
            home() {
              return new Response('Home')
            },
            missing() {
              return new Response('Missing')
            },
          },
        } as any),
      /Unknown action `missing` in controller/,
    )
  })

  it('requires direct leaf actions in controllers', () => {
    let routes = route({
      home: '/',
      about: '/about',
    })

    let router = createRouter()

    assert.throws(
      () =>
        router.map(routes, {
          actions: {
            home() {
              return new Response('Home')
            },
          },
        } as any),
      /Missing action `about` in controller/,
    )
  })

  it('applies controller middleware only to direct route actions', async () => {
    let routes = route({
      home: '/',
      blog: {
        index: '/blog',
      },
    })

    let requestLog: string[] = []
    let router = createRouter()

    router.map(routes, {
      middleware: [
        (_, next) => {
          requestLog.push('outer middleware')
          return next()
        },
      ],
      actions: {
        home() {
          requestLog.push('home')
          return new Response('Home')
        },
      },
    })

    router.map(routes.blog, {
      actions: {
        index() {
          requestLog.push('blog-index')
          return new Response('Blog')
        },
      },
    })

    let response = await router.fetch('https://remix.run/')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Home')
    assert.deepEqual(requestLog, ['outer middleware', 'home'])

    requestLog = []

    response = await router.fetch('https://remix.run/blog')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Blog')
    assert.deepEqual(requestLog, ['blog-index'])
  })

  it('allows selective middleware by mapping specific nested route subtrees separately', async () => {
    let routes = route({
      public: '/public',
      admin: {
        dashboard: '/admin/dashboard',
        users: '/admin/users',
      },
    })

    let requestLog: string[] = []
    let router = createRouter()

    // Public route - no middleware
    router.map(routes.public, () => {
      requestLog.push('public')
      return new Response('Public')
    })

    // Admin routes - with auth middleware
    router.map(routes.admin, {
      middleware: [
        (_, next) => {
          requestLog.push('auth')
          return next()
        },
      ],
      actions: {
        dashboard() {
          requestLog.push('dashboard')
          return new Response('Dashboard')
        },
        users() {
          requestLog.push('users')
          return new Response('Users')
        },
      },
    })

    let response = await router.fetch('https://remix.run/public')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Public')
    assert.deepEqual(requestLog, ['public'])

    requestLog = []
    response = await router.fetch('https://remix.run/admin/dashboard')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Dashboard')
    assert.deepEqual(requestLog, ['auth', 'dashboard'])

    requestLog = []
    response = await router.fetch('https://remix.run/admin/users')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Users')
    assert.deepEqual(requestLog, ['auth', 'users'])
  })

  it('runs both router and controller middleware', async () => {
    let routes = route({
      home: '/',
    })

    let requestLog: string[] = []
    let router = createRouter({
      middleware: [
        (_, next) => {
          requestLog.push('router middleware')
          return next()
        },
      ],
    })

    router.map(routes, {
      middleware: [
        (_, next) => {
          requestLog.push('controller middleware')
          return next()
        },
      ],
      actions: {
        home() {
          requestLog.push('action')
          return new Response('OK')
        },
      },
    })

    let response = await router.fetch('https://remix.run/')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'OK')

    assert.deepEqual(requestLog, ['router middleware', 'controller middleware', 'action'])
  })
})

describe('action middleware', () => {
  it('runs after router middleware', async () => {
    let requestLog: string[] = []
    let router = createRouter({
      middleware: [
        (_, next) => {
          requestLog.push('router middleware')
          return next()
        },
      ],
    })

    router.get('/', {
      middleware: [
        (_, next) => {
          requestLog.push('action middleware 1')
          return next()
        },
        (_, next) => {
          requestLog.push('action middleware 2')
          return next()
        },
      ],
      handler() {
        requestLog.push('action')
        return new Response('OK')
      },
    })

    let response = await router.fetch('https://remix.run/')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'OK')
    assert.deepEqual(requestLog, [
      'router middleware',
      'action middleware 1',
      'action middleware 2',
      'action',
    ])
  })

  it('runs only on the route it is defined on', async () => {
    let requestLog: string[] = []
    let router = createRouter()

    router.get('/a', {
      middleware: [
        (_, next) => {
          requestLog.push('action middleware a')
          return next()
        },
      ],
      handler() {
        requestLog.push('action-a')
        return new Response('A')
      },
    })

    router.get('/b', () => {
      requestLog.push('action-b')
      return new Response('B')
    })

    let response = await router.fetch('https://remix.run/a')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'A')
    assert.deepEqual(requestLog, ['action middleware a', 'action-a'])

    requestLog = []
    response = await router.fetch('https://remix.run/b')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'B')
    assert.deepEqual(requestLog, ['action-b'])
  })

  it('works with empty middleware array', async () => {
    let requestLog: string[] = []
    let router = createRouter()

    router.get('/', {
      middleware: [],
      handler() {
        requestLog.push('action')
        return new Response('OK')
      },
    })

    let response = await router.fetch('https://remix.run/')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'OK')
    assert.deepEqual(requestLog, ['action'])
  })

  it('works with action objects that omit middleware', async () => {
    let requestLog: string[] = []
    let router = createRouter()

    router.get('/', {
      handler() {
        requestLog.push('action')
        return new Response('OK')
      },
    })

    let response = await router.fetch('https://remix.run/')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'OK')
    assert.deepEqual(requestLog, ['action'])
  })

  it('handles middleware that returns a response (short-circuits)', async () => {
    let requestLog: string[] = []
    let router = createRouter()

    router.get('/', {
      middleware: [
        (_, next) => {
          requestLog.push('m1')
          return next()
        },
        () => {
          requestLog.push('m2-short-circuit')
          return new Response('Blocked', { status: 403 })
        },
        (_, next) => {
          requestLog.push('m3')
          return next()
        },
      ],
      handler() {
        requestLog.push('action')
        return new Response('OK')
      },
    })

    let response = await router.fetch('https://remix.run/')
    assert.equal(response.status, 403)
    assert.equal(await response.text(), 'Blocked')
    assert.deepEqual(requestLog, ['m1', 'm2-short-circuit'])
  })

  it('runs both controller and action middleware', async () => {
    let routes = route({
      admin: {
        dashboard: '/admin/dashboard',
        users: '/admin/users',
      },
    })

    let requestLog: string[] = []
    let router = createRouter()

    router.map(routes.admin, {
      middleware: [
        (_, next) => {
          requestLog.push('auth')
          return next()
        },
        (_, next) => {
          requestLog.push('admin')
          return next()
        },
      ],
      actions: {
        dashboard() {
          requestLog.push('dashboard-action')
          return new Response('Dashboard')
        },
        users: {
          middleware: [
            (_, next) => {
              requestLog.push('users-action-middleware')
              return next()
            },
          ],
          handler() {
            requestLog.push('users-action')
            return new Response('Users')
          },
        },
      },
    })

    let response1 = await router.fetch('https://remix.run/admin/dashboard')
    assert.equal(response1.status, 200)
    assert.equal(await response1.text(), 'Dashboard')
    assert.deepEqual(requestLog, ['auth', 'admin', 'dashboard-action'])

    requestLog = []

    let response2 = await router.fetch('https://remix.run/admin/users')
    assert.equal(response2.status, 200)
    assert.equal(await response2.text(), 'Users')
    assert.deepEqual(requestLog, ['auth', 'admin', 'users-action-middleware', 'users-action'])
  })

  it('supports route-map action objects that omit middleware', async () => {
    let routes = route({
      home: '/',
    })

    let router = createRouter()

    router.map(routes.home, {
      handler() {
        return new Response('Home')
      },
    })

    let response = await router.fetch('https://remix.run/')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Home')
  })

  it('allows Action object form without middleware', () => {
    let routes = route({
      home: '/',
    })

    if (false as boolean) {
      let action: Action<typeof routes.home> = {
        handler() {
          return new Response('Home')
        },
      }

      void action
    }
  })
})

describe('404 handling', () => {
  it('returns a 404 response when no route matches', async () => {
    let router = createRouter()
    router.get('/home', () => new Response('Home'))

    let response = await router.fetch('https://remix.run/nonexistent')

    assert.equal(response.status, 404)
    assert.equal(await response.text(), 'Not Found: /nonexistent')
  })

  it('supports a custom defaultHandler', async () => {
    let router = createRouter({
      defaultHandler({ url }) {
        return new Response(`Custom 404: ${url.pathname}`, {
          status: 404,
          headers: { 'X-Custom': 'true' },
        })
      },
    })

    router.get('/home', () => new Response('Home'))

    let response = await router.fetch('https://remix.run/missing')

    assert.equal(response.status, 404)
    assert.equal(await response.text(), 'Custom 404: /missing')
    assert.equal(response.headers.get('X-Custom'), 'true')
  })

  it('calls defaultHandler only when no routes match', async () => {
    let defaultCalls = 0
    let router = createRouter({
      defaultHandler() {
        defaultCalls++
        return new Response('Not Found', { status: 404 })
      },
    })

    router.get('/', () => new Response('Home'))
    router.get('/about', () => new Response('About'))

    let homeResponse = await router.fetch('https://remix.run/')
    assert.equal(homeResponse.status, 200)
    assert.equal(await homeResponse.text(), 'Home')
    assert.equal(defaultCalls, 0)

    let aboutResponse = await router.fetch('https://remix.run/about')
    assert.equal(aboutResponse.status, 200)
    assert.equal(await aboutResponse.text(), 'About')
    assert.equal(defaultCalls, 0)

    let missingResponse = await router.fetch('https://remix.run/missing')
    assert.equal(missingResponse.status, 404)
    assert.equal(await missingResponse.text(), 'Not Found')
    assert.equal(defaultCalls, 1)
  })
})

describe('405 handling', () => {
  it('returns a 405 response when routes match the URL but not the method', async () => {
    let router = createRouter()
    router.get('/home', () => new Response('Home'))

    let response = await router.fetch('https://remix.run/home', { method: 'POST' })

    assert.equal(response.status, 405)
    assert.equal(response.headers.get('Allow'), 'GET, HEAD')
    assert.equal(await response.text(), 'Method Not Allowed: POST')
  })

  it('includes every method allowed for the URL in the Allow header without duplicates', async () => {
    let router = createRouter()
    router.get('/posts/:id', () => new Response('Show'))
    router.head('/posts/:id', () => new Response(null))
    router.put('/posts/:id', () => new Response('Update'))
    router.delete('/posts/:id', () => new Response('Destroy'))

    let response = await router.fetch('https://remix.run/posts/1', { method: 'POST' })

    assert.equal(response.status, 405)
    assert.equal(response.headers.get('Allow'), 'GET, HEAD, PUT, DELETE')
    assert.equal(await response.text(), 'Method Not Allowed: POST')
  })

  it('returns 405 for GET when only a HEAD route matches', async () => {
    let router = createRouter()
    router.head('/health', () => new Response(null, { status: 204 }))

    let response = await router.fetch('https://remix.run/health')

    assert.equal(response.status, 405)
    assert.equal(response.headers.get('Allow'), 'HEAD')
    assert.equal(await response.text(), 'Method Not Allowed: GET')
  })

  it('falls through to a less specific route that allows the method', async () => {
    let router = createRouter()
    router.get('/posts/featured', () => new Response('Featured'))
    router.route('ANY', '/posts/:id', () => new Response('Any post'))

    let response = await router.fetch('https://remix.run/posts/featured', { method: 'POST' })

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Any post')
  })

  it('does not return 405 when no route matches the URL', async () => {
    let router = createRouter()
    router.get('/home', () => new Response('Home'))

    let response = await router.fetch('https://remix.run/missing', { method: 'POST' })

    assert.equal(response.status, 404)
    assert.equal(response.headers.get('Allow'), null)
    assert.equal(await response.text(), 'Not Found: /missing')
  })

  it('lets an ANY catch-all route handle mismatched methods without a 405', async () => {
    let router = createRouter()
    router.get('/home', () => new Response('Home'))
    router.route('ANY', '/*rest', () => new Response('Catch-all'))

    let response = await router.fetch('https://remix.run/home', { method: 'POST' })

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Catch-all')
  })
})

describe('HEAD request handling', () => {
  it('serves HEAD requests with a GET route and strips the response body', async () => {
    let router = createRouter()
    router.get(
      '/file',
      () =>
        new Response('content', {
          headers: { 'Content-Type': 'text/plain', 'X-Extra': 'yes' },
        }),
    )

    let response = await router.fetch('https://remix.run/file', { method: 'HEAD' })

    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Type'), 'text/plain')
    assert.equal(response.headers.get('X-Extra'), 'yes')
    assert.equal(response.body, null)
  })

  it('prefers an explicit HEAD route over a GET route for the same pattern', async () => {
    let router = createRouter()
    router.get('/file', () => new Response('content'))
    router.head('/file', () => new Response(null, { headers: { 'X-Head': 'explicit' } }))

    let response = await router.fetch('https://remix.run/file', { method: 'HEAD' })

    assert.equal(response.status, 200)
    assert.equal(response.headers.get('X-Head'), 'explicit')
  })

  it('prefers a more specific GET route over a less specific HEAD route', async () => {
    let router = createRouter()
    router.head('/*rest', () => new Response(null, { headers: { 'X-Head': 'catch-all' } }))
    router.get('/file', () => new Response('content', { headers: { 'X-Get': 'specific' } }))

    let response = await router.fetch('https://remix.run/file', { method: 'HEAD' })

    assert.equal(response.status, 200)
    assert.equal(response.headers.get('X-Get'), 'specific')
    assert.equal(response.body, null)
  })

  it('runs action middleware when a GET route serves a HEAD request', async () => {
    let requestLog: string[] = []
    let router = createRouter()
    router.get('/file', {
      middleware: [
        (_, next) => {
          requestLog.push('middleware')
          return next()
        },
      ],
      handler() {
        requestLog.push('handler')
        return new Response('content')
      },
    })

    let response = await router.fetch('https://remix.run/file', { method: 'HEAD' })

    assert.equal(response.status, 200)
    assert.equal(response.body, null)
    assert.deepEqual(requestLog, ['middleware', 'handler'])
  })

  it('lets router middleware see the GET response body when a GET route serves a HEAD request', async () => {
    let middlewareBody: string | undefined
    let router = createRouter({
      middleware: [
        async (_, next) => {
          let response = await next()
          middlewareBody = await response.clone().text()
          return response
        },
      ],
    })
    router.get('/file', () => new Response('content'))

    let response = await router.fetch('https://remix.run/file', { method: 'HEAD' })

    assert.equal(middlewareBody, 'content')
    assert.equal(response.body, null)
  })

  it('returns a 405 response for HEAD requests when only other methods match', async () => {
    let router = createRouter()
    router.post('/submit', () => new Response('Submitted'))

    let response = await router.fetch('https://remix.run/submit', { method: 'HEAD' })

    assert.equal(response.status, 405)
    assert.equal(response.headers.get('Allow'), 'POST')
    assert.equal(await response.text(), 'Method Not Allowed: HEAD')
  })

  it('strips HEAD fallback body when async router middleware sets context.method to HEAD after awaiting', async () => {
    let router = createRouter({
      middleware: [
        async (context, next) => {
          await Promise.resolve()
          context.method = 'HEAD'
          return next()
        },
      ],
    })

    router.get('/file', () => new Response('body content', { headers: { 'X-File': '1' } }))

    let response = await router.fetch('https://remix.run/file', { method: 'POST' })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('X-File'), '1')
    assert.equal(response.body, null)
  })
})

describe('error handling', () => {
  it('propagates errors thrown in request handlers', async () => {
    let router = createRouter()
    router.get('/', () => {
      throw new Error('Action error')
    })

    await assert.rejects(async () => {
      await router.fetch('https://remix.run/')
    }, new Error('Action error'))
  })

  it('propagates async errors thrown in route actions', async () => {
    let router = createRouter()
    router.get('/', async () => {
      await Promise.resolve()
      throw new Error('Async action error')
    })

    await assert.rejects(async () => {
      await router.fetch('https://remix.run/')
    }, new Error('Async action error'))
  })

  it('propagates errors thrown in router middleware', async () => {
    let router = createRouter({
      middleware: [
        () => {
          throw new Error('Router middleware error')
        },
      ],
    })

    router.get('/', () => new Response('OK'))

    await assert.rejects(async () => {
      await router.fetch('https://remix.run/')
    }, new Error('Router middleware error'))
  })

  it('propagates errors thrown in action middleware', async () => {
    let router = createRouter()

    router.get('/', {
      middleware: [
        () => {
          throw new Error('Action middleware error')
        },
      ],
      handler() {
        return new Response('OK')
      },
    })

    await assert.rejects(async () => {
      await router.fetch('https://remix.run/')
    }, new Error('Action middleware error'))
  })

  it('propagates errors thrown in the default handler', async () => {
    let router = createRouter({
      defaultHandler() {
        throw new Error('Default handler error')
      },
    })

    router.get('/home', () => new Response('Home'))

    await assert.rejects(async () => {
      await router.fetch('https://remix.run/missing')
    }, new Error('Default handler error'))
  })

  it('allows middleware to catch and handle errors from downstream', async () => {
    let router = createRouter({
      middleware: [
        async (_, next) => {
          try {
            return await next()
          } catch (error) {
            return new Response(`Caught: ${(error as Error).message}`, { status: 500 })
          }
        },
      ],
    })

    router.get('/', () => {
      throw new Error('Action error')
    })

    let response = await router.fetch('https://remix.run/')
    assert.equal(response.status, 500)
    assert.equal(await response.text(), 'Caught: Action error')
  })
})

describe('errorHandler', () => {
  it('handles errors thrown in request handlers', async () => {
    let router = createRouter({
      errorHandler(error, { url }) {
        return new Response(`Error at ${url.pathname}: ${(error as Error).message}`, {
          status: 500,
        })
      },
    })
    router.get('/', () => {
      throw new Error('Action error')
    })

    let response = await router.fetch('https://remix.run/')

    assert.equal(response.status, 500)
    assert.equal(await response.text(), 'Error at /: Action error')
  })

  it('handles async errors thrown in route actions', async () => {
    let router = createRouter({
      async errorHandler(error) {
        await Promise.resolve()
        return new Response(`Caught: ${(error as Error).message}`, { status: 500 })
      },
    })
    router.get('/', async () => {
      await Promise.resolve()
      throw new Error('Async action error')
    })

    let response = await router.fetch('https://remix.run/')

    assert.equal(response.status, 500)
    assert.equal(await response.text(), 'Caught: Async action error')
  })

  it('handles errors thrown in action and controller middleware', async () => {
    let routes = route({ home: '/' })
    let router = createRouter({
      errorHandler(error) {
        return new Response(`Caught: ${(error as Error).message}`, { status: 500 })
      },
    })
    router.get('/action', {
      middleware: [
        () => {
          throw new Error('Action middleware error')
        },
      ],
      handler() {
        return new Response('OK')
      },
    })
    router.map(routes, {
      middleware: [
        () => {
          throw new Error('Controller middleware error')
        },
      ],
      actions: {
        home() {
          return new Response('Home')
        },
      },
    })

    let actionResponse = await router.fetch('https://remix.run/action')
    assert.equal(await actionResponse.text(), 'Caught: Action middleware error')

    let controllerResponse = await router.fetch('https://remix.run/')
    assert.equal(await controllerResponse.text(), 'Caught: Controller middleware error')
  })

  it('handles errors thrown in the default handler', async () => {
    let router = createRouter({
      defaultHandler() {
        throw new Error('Default handler error')
      },
      errorHandler(error) {
        return new Response(`Caught: ${(error as Error).message}`, { status: 500 })
      },
    })

    let response = await router.fetch('https://remix.run/missing')

    assert.equal(response.status, 500)
    assert.equal(await response.text(), 'Caught: Default handler error')
  })

  it('receives the context provided by router middleware', async () => {
    let CurrentUser = createContextKey<string>()
    let loadCurrentUser: Middleware<{
      key: typeof CurrentUser
      value: string
      property: 'currentUser'
    }> = (context, next) => {
      context.set(CurrentUser, 'mj', { property: 'currentUser' })
      return next()
    }
    let router = createRouter({
      middleware: [loadCurrentUser],
      errorHandler(_, { currentUser }) {
        return new Response(`Sorry, ${currentUser}`, { status: 500 })
      },
    })
    router.get('/', () => {
      throw new Error('Action error')
    })

    let response = await router.fetch('https://remix.run/')

    assert.equal(await response.text(), 'Sorry, mj')
  })

  it('passes the error response back through router middleware', async () => {
    let router = createRouter({
      middleware: [
        async (_, next) => {
          let response = await next()
          response.headers.set('X-Middleware', 'seen')
          return response
        },
      ],
      errorHandler() {
        return new Response('Something went wrong', { status: 500 })
      },
    })
    router.get('/', () => {
      throw new Error('Action error')
    })

    let response = await router.fetch('https://remix.run/')

    assert.equal(response.status, 500)
    assert.equal(response.headers.get('X-Middleware'), 'seen')
  })

  it('strips the error response body when a GET route serves a HEAD request', async () => {
    let router = createRouter({
      errorHandler() {
        return new Response('Something went wrong', { status: 500 })
      },
    })
    router.get('/', () => {
      throw new Error('Action error')
    })

    let response = await router.fetch('https://remix.run/', { method: 'HEAD' })

    assert.equal(response.status, 500)
    assert.equal(response.body, null)
  })

  it('does not handle errors thrown in router middleware', async () => {
    let errorHandlerCalls = 0
    let router = createRouter({
      middleware: [
        () => {
          throw new Error('Router middleware error')
        },
      ],
      errorHandler() {
        errorHandlerCalls++
        return new Response('Something went wrong', { status: 500 })
      },
    })
    router.get('/', () => new Response('OK'))

    await assert.rejects(async () => {
      await router.fetch('https://remix.run/')
    }, new Error('Router middleware error'))
    assert.equal(errorHandlerCalls, 0)
  })

  it('lets router middleware catch errors thrown in the error handler', async () => {
    let router = createRouter({
      middleware: [
        async (_, next) => {
          try {
            return await next()
          } catch (error) {
            return new Response(`Caught: ${(error as Error).message}`, { status: 500 })
          }
        },
      ],
      errorHandler() {
        throw new Error('Error handler error')
      },
    })
    router.get('/', () => {
      throw new Error('Action error')
    })

    let response = await router.fetch('https://remix.run/')

    assert.equal(await response.text(), 'Caught: Error handler error')
  })

  it('does not handle errors from aborted requests', async () => {
    let errorHandlerCalls = 0
    let controller = new AbortController()
    let abortReason = new Error('Client disconnected')
    let router = createRouter({
      errorHandler() {
        errorHandlerCalls++
        return new Response('Something went wrong', { status: 500 })
      },
    })
    router.get('/', () => {
      controller.abort(abortReason)
      throw new Error('Action error')
    })
    router.get('/async', async () => {
      await Promise.resolve()
      controller.abort(abortReason)
      throw new Error('Async action error')
    })

    await assert.rejects(
      router.fetch('https://remix.run/', { signal: controller.signal }),
      abortReason,
    )
    controller = new AbortController()
    await assert.rejects(
      router.fetch('https://remix.run/async', { signal: controller.signal }),
      abortReason,
    )
    assert.equal(errorHandlerCalls, 0)
  })

  it('does not handle errors from aborted requests when middleware replaces the request', async () => {
    let errorHandlerCalls = 0
    let controller = new AbortController()
    let abortReason = new Error('Client disconnected')
    let router = createRouter({
      middleware: [
        (context, next) => {
          context.request = new Request(context.request.url)
          return next()
        },
      ],
      errorHandler() {
        errorHandlerCalls++
        return new Response('Something went wrong', { status: 500 })
      },
    })
    router.get('/', () => {
      controller.abort(abortReason)
      throw new Error('Action error')
    })

    await assert.rejects(
      router.fetch('https://remix.run/', { signal: controller.signal }),
      abortReason,
    )
    assert.equal(errorHandlerCalls, 0)
  })

  it('receives the params of the matched route', async () => {
    let router = createRouter({
      errorHandler(_, { params }) {
        return Response.json(params, { status: 500 })
      },
    })
    router.get('/albums/:albumId', () => {
      throw new Error('Action error')
    })

    let response = await router.fetch('https://remix.run/albums/42')

    assert.deepEqual(await response.json(), { albumId: '42' })
  })

  it('handles errors thrown by a custom matcher', async () => {
    let matcher = createMultiMatcher<MatchData>()
    matcher.matchAll = () => {
      throw new Error('Matcher error')
    }
    let router = createRouter({
      matcher,
      errorHandler(error) {
        return new Response(`Caught: ${(error as Error).message}`, { status: 500 })
      },
    })

    let response = await router.fetch('https://remix.run/')

    assert.equal(await response.text(), 'Caught: Matcher error')
  })

  it('rejects with the abort reason when the request aborts in the error handler', async () => {
    let controller = new AbortController()
    let abortReason = new Error('Client disconnected')
    let cancelReason: unknown
    let router = createRouter({
      async errorHandler() {
        controller.abort(abortReason)
        return new Response(
          new ReadableStream({
            cancel(reason) {
              cancelReason = reason
            },
          }),
          { status: 500 },
        )
      },
    })
    router.get('/', () => {
      throw new Error('Action error')
    })

    await assert.rejects(
      router.fetch('https://remix.run/', { signal: controller.signal }),
      abortReason,
    )
    assert.equal(cancelReason, abortReason)
  })

  it('does not run when the request handler succeeds', async () => {
    let errorHandlerCalls = 0
    let router = createRouter({
      errorHandler() {
        errorHandlerCalls++
        return new Response('Something went wrong', { status: 500 })
      },
    })
    router.get('/', () => new Response('Home'))

    let response = await router.fetch('https://remix.run/')

    assert.equal(await response.text(), 'Home')
    assert.equal(errorHandlerCalls, 0)
  })
})

describe('trailing slash handling', () => {
  it('matches routes with and without trailing slashes for single-path routes', async () => {
    let router = createRouter()
    router.get('/about', () => new Response('About'))
    router.get('/contact/', () => new Response('Contact'))

    // Route defined without trailing slash
    let response1 = await router.fetch('https://remix.run/about')
    assert.equal(response1.status, 200)
    assert.equal(await response1.text(), 'About')

    let response2 = await router.fetch('https://remix.run/about/')
    assert.equal(response2.status, 404) // Trailing slash doesn't match

    // Route defined with trailing slash
    let response3 = await router.fetch('https://remix.run/contact/')
    assert.equal(response3.status, 200)
    assert.equal(await response3.text(), 'Contact')

    let response4 = await router.fetch('https://remix.run/contact')
    assert.equal(response4.status, 404) // Without trailing slash doesn't match
  })

  it('matches routes with and without trailing slashes for createRoutes', async () => {
    let routes = route('api', {
      users: '/users',
      posts: '/posts/',
    })

    let router = createRouter()
    router.get(routes.users, () => new Response('Users'))
    router.get(routes.posts, () => new Response('Posts'))

    // Route defined without trailing slash in createRoutes
    let response1 = await router.fetch('https://remix.run/api/users')
    assert.equal(response1.status, 200)
    assert.equal(await response1.text(), 'Users')

    let response2 = await router.fetch('https://remix.run/api/users/')
    assert.equal(response2.status, 404) // Trailing slash doesn't match

    // Route defined with trailing slash in createRoutes
    let response3 = await router.fetch('https://remix.run/api/posts/')
    assert.equal(response3.status, 200)
    assert.equal(await response3.text(), 'Posts')

    let response4 = await router.fetch('https://remix.run/api/posts')
    assert.equal(response4.status, 404) // Without trailing slash doesn't match
  })

  it('handles root path with and without trailing slash', async () => {
    let router = createRouter()
    router.get('/', () => new Response('Home'))

    // Root with trailing slash
    let response1 = await router.fetch('https://remix.run/')
    assert.equal(response1.status, 200)
    assert.equal(await response1.text(), 'Home')

    // Root without trailing slash (edge case)
    let response2 = await router.fetch('https://remix.run')
    assert.equal(response2.status, 200)
    assert.equal(await response2.text(), 'Home')
  })

  it('handles nested routes with trailing slash combinations', async () => {
    let routes = route('admin', {
      dashboard: '/',
      users: {
        index: '/users',
        show: '/users/:id',
      },
    })

    let router = createRouter()
    router.get(routes.dashboard, () => new Response('Admin Dashboard'))
    router.get(routes.users.index, () => new Response('Users List'))
    router.get(routes.users.show, ({ params }) => new Response(`User ${params.id}`))

    // Dashboard (base path - createRoutes('admin', { dashboard: '/' }) produces '/admin')
    let response1 = await router.fetch('https://remix.run/admin')
    assert.equal(response1.status, 200)
    assert.equal(await response1.text(), 'Admin Dashboard')

    let response2 = await router.fetch('https://remix.run/admin/')
    assert.equal(response2.status, 404) // Trailing slash doesn't match '/admin'

    // Nested users index
    let response3 = await router.fetch('https://remix.run/admin/users')
    assert.equal(response3.status, 200)
    assert.equal(await response3.text(), 'Users List')

    let response4 = await router.fetch('https://remix.run/admin/users/')
    assert.equal(response4.status, 404) // Trailing slash doesn't match

    // Nested users show
    let response5 = await router.fetch('https://remix.run/admin/users/123')
    assert.equal(response5.status, 200)
    assert.equal(await response5.text(), 'User 123')

    let response6 = await router.fetch('https://remix.run/admin/users/123/')
    assert.equal(response6.status, 404) // Trailing slash doesn't match
  })
})

describe('router.mount()', () => {
  it('registers routes below a static pathname prefix', async () => {
    let router = createRouter()

    router.mount('/admin', (admin) => {
      admin.get('/', () => new Response('Admin'))
      admin.get('/users/:id', ({ params }) => new Response(`User ${params.id}`))
    })

    let indexResponse = await router.fetch('https://remix.run/admin')
    assert.equal(indexResponse.status, 200)
    assert.equal(await indexResponse.text(), 'Admin')

    let userResponse = await router.fetch('https://remix.run/admin/users/123')
    assert.equal(userResponse.status, 200)
    assert.equal(await userResponse.text(), 'User 123')

    let outsideResponse = await router.fetch('https://remix.run/users/123')
    assert.equal(outsideResponse.status, 404)
  })

  it('registers routes below a route pattern prefix with params', async () => {
    let router = createRouter()

    router.mount('/orgs/:orgId', (org) => {
      org.get('/', ({ params }) => new Response(`Org ${params.orgId}`))
      org.get(
        '/users/:userId',
        ({ params }) => new Response(`Org ${params.orgId} User ${params.userId}`),
      )
    })

    let indexResponse = await router.fetch('https://remix.run/orgs/acme')
    assert.equal(indexResponse.status, 200)
    assert.equal(await indexResponse.text(), 'Org acme')

    let userResponse = await router.fetch('https://remix.run/orgs/acme/users/123')
    assert.equal(userResponse.status, 200)
    assert.equal(await userResponse.text(), 'Org acme User 123')
  })

  it('uses route-pattern semantics for mounted route patterns', async () => {
    let router = createRouter()

    router.mount('/files/*path?download=true', (files) => {
      files.get('/raw/:id', ({ params }) => new Response(`Path ${params.path} File ${params.id}`))
    })

    let response = await router.fetch('https://remix.run/files/a/b/raw/123?download=true')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Path a/b File 123')

    let missingSearchResponse = await router.fetch('https://remix.run/files/a/b/raw/123')
    assert.equal(missingSearchResponse.status, 404)
  })

  it('uses the right-most param when mounted and child routes share a param name', async () => {
    let router = createRouter()

    router.mount('/orgs/:id', (org) => {
      org.get('/users/:id', ({ params }) => new Response(`User ${params.id}`))
    })

    let response = await router.fetch('https://remix.run/orgs/acme/users/123')

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'User 123')
  })

  it('maps route maps and controllers below the mount prefix', async () => {
    let adminRoutes = route({
      index: '/',
      users: {
        show: '/users/:id',
      },
    })

    let router = createRouter()

    router.mount('/admin', (admin) => {
      admin.map(adminRoutes, {
        actions: {
          index() {
            return new Response('Admin')
          },
        },
      })

      admin.map(adminRoutes.users, {
        actions: {
          show({ params }) {
            return new Response(`User ${params.id}`)
          },
        },
      })
    })

    let indexResponse = await router.fetch('https://remix.run/admin')
    assert.equal(indexResponse.status, 200)
    assert.equal(await indexResponse.text(), 'Admin')

    let userResponse = await router.fetch('https://remix.run/admin/users/123')
    assert.equal(userResponse.status, 200)
    assert.equal(await userResponse.text(), 'User 123')
  })

  it('composes nested mount prefixes', async () => {
    let router = createRouter()

    router.mount('/api', (api) => {
      api.mount('/v1', (v1) => {
        v1.get('/status', () => new Response('ok'))
      })
    })

    let response = await router.fetch('https://remix.run/api/v1/status')

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'ok')
  })

  it('preserves router, controller, and action middleware order', async () => {
    let events: string[] = []
    let routes = route({
      update: { method: 'POST', pattern: '/update' },
    })

    let router = createRouter({
      middleware: [
        async (_, next) => {
          events.push('router before')
          let response = await next()
          events.push('router after')
          return response
        },
      ],
    })

    router.mount('/admin', (admin) => {
      admin.map(routes, {
        middleware: [
          async (_, next) => {
            events.push('controller before')
            let response = await next()
            events.push('controller after')
            return response
          },
        ],
        actions: {
          update: {
            middleware: [
              async (_, next) => {
                events.push('action before')
                let response = await next()
                events.push('action after')
                return response
              },
            ],
            handler() {
              events.push('handler')
              return new Response('Updated')
            },
          },
        },
      })
    })

    let response = await router.fetch('https://remix.run/admin/update', { method: 'POST' })

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Updated')
    assert.deepEqual(events, [
      'router before',
      'controller before',
      'action before',
      'handler',
      'action after',
      'controller after',
      'router after',
    ])
  })

  it('lets existing controller middleware short-circuit mounted handlers', async () => {
    let router = createRouter()
    let handled = false

    router.mount('/admin', (admin) => {
      admin.get('/dashboard', {
        middleware: [() => new Response('Unauthorized', { status: 401 })],
        handler() {
          handled = true
          return new Response('Dashboard')
        },
      })
    })

    let response = await router.fetch('https://remix.run/admin/dashboard')

    assert.equal(response.status, 401)
    assert.equal(await response.text(), 'Unauthorized')
    assert.equal(handled, false)
  })

  it('shares matcher specificity between parent and mounted routes', async () => {
    let router = createRouter()

    router.mount('/api', (api) => {
      api.get('/:id', ({ params }) => new Response(`Mounted ${params.id}`))
    })

    router.get('/api/health', () => new Response('Parent health'))

    let healthResponse = await router.fetch('https://remix.run/api/health')
    assert.equal(healthResponse.status, 200)
    assert.equal(await healthResponse.text(), 'Parent health')

    let mountedResponse = await router.fetch('https://remix.run/api/users')
    assert.equal(mountedResponse.status, 200)
    assert.equal(await mountedResponse.text(), 'Mounted users')
  })

  it('uses the parent default handler for unknown mounted paths', async () => {
    let router = createRouter({
      defaultHandler({ url }) {
        return new Response(`Missing ${url.pathname}`, { status: 404 })
      },
    })

    router.mount('/admin', (admin) => {
      admin.get('/', () => new Response('Admin'))
    })

    let response = await router.fetch('https://remix.run/admin/missing')

    assert.equal(response.status, 404)
    assert.equal(await response.text(), 'Missing /admin/missing')
  })

  it('sets context.router to the parent router in mounted handlers', async () => {
    let router = createRouter()

    router.mount('/admin', (admin) => {
      admin.get('/', (context) => {
        assert.equal(context.router, router)
        return new Response('Admin')
      })
    })

    let response = await router.fetch('https://remix.run/admin')

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Admin')
  })

  it('adds mounted routes to custom matchers with their prefixed patterns', () => {
    let addedPatterns: string[] = []
    let inner = createMultiMatcher<MatchData>()
    let customMatcher: MultiMatcher<MatchData> = {
      ignoreCase: inner.ignoreCase,
      add(pattern, data) {
        addedPatterns.push(typeof pattern === 'string' ? pattern : pattern.toString())
        inner.add(pattern, data)
      },
      match: inner.match.bind(inner),
      matchAll: inner.matchAll.bind(inner),
    }

    let router = createRouter({ matcher: customMatcher })

    router.mount('/admin/:adminId', (admin) => {
      admin.get('/', () => new Response('Admin'))
      admin.get('/users/:id', () => new Response('User'))
      admin.mount('/settings', (settings) => {
        settings.get('/profile', () => new Response('Profile'))
      })
    })

    assert.deepEqual(addedPatterns, [
      '/admin/:adminId',
      '/admin/:adminId/users/:id',
      '/admin/:adminId/settings/profile',
    ])
  })
})

describe('custom matcher', () => {
  it('uses a custom matcher for route matching, 405 responses, and HEAD fallback', async () => {
    let router = createRouter({ matcher: createMultiMatcher<MatchData>({ ignoreCase: true }) })
    router.get('/home', () => new Response('Home', { headers: { 'X-Page': 'home' } }))

    let getResponse = await router.fetch('https://remix.run/HOME')
    assert.equal(getResponse.status, 200)
    assert.equal(await getResponse.text(), 'Home')

    let headResponse = await router.fetch('https://remix.run/Home', { method: 'HEAD' })
    assert.equal(headResponse.status, 200)
    assert.equal(headResponse.headers.get('X-Page'), 'home')
    assert.equal(headResponse.body, null)

    let postResponse = await router.fetch('https://remix.run/HOME', { method: 'POST' })
    assert.equal(postResponse.status, 405)
    assert.equal(postResponse.headers.get('Allow'), 'GET, HEAD')
  })

  it('adds routes to the custom matcher', () => {
    let addedPatterns: string[] = []

    let inner = createMultiMatcher<MatchData>()
    let customMatcher: MultiMatcher<MatchData> = {
      ignoreCase: inner.ignoreCase,
      add(pattern, data) {
        addedPatterns.push(typeof pattern === 'string' ? pattern : pattern.toString())
        inner.add(pattern, data)
      },
      match: inner.match.bind(inner),
      matchAll: inner.matchAll.bind(inner),
    }

    let router = createRouter({ matcher: customMatcher })
    router.get('/home', () => new Response('Home'))
    router.get('/about', () => new Response('About'))

    assert.deepEqual(addedPatterns, ['/home', '/about'])
  })
})

describe('per-method route matching', () => {
  it('prefers an ANY route over a GET fallback for HEAD requests with equal specificity', async () => {
    let router = createRouter()
    router.get('/posts/:id', () => new Response('from-get'))
    router.route(
      'ANY',
      '/posts/:id',
      () => new Response('from-any', { headers: { 'X-Route': 'any' } }),
    )

    let response = await router.fetch('https://remix.run/posts/42', { method: 'HEAD' })

    assert.equal(response.status, 200)
    assert.equal(response.headers.get('X-Route'), 'any')
    assert.equal(await response.text(), 'from-any')
  })

  it('preserves registration order between ANY and method-specific routes', async () => {
    let router = createRouter()
    router.route('ANY', '/a/:id', () => new Response('any-first'))
    router.get('/a/:id', () => new Response('get-second'))
    router.get('/b/:id', () => new Response('get-first'))
    router.route('ANY', '/b/:id', () => new Response('any-second'))

    assert.equal(await (await router.fetch('https://remix.run/a/1')).text(), 'any-first')
    assert.equal(await (await router.fetch('https://remix.run/b/1')).text(), 'get-first')
    assert.equal(
      await (await router.fetch('https://remix.run/b/1', { method: 'POST' })).text(),
      'any-second',
    )
  })

  it('routes using context.url and context.method mutated by router middleware', async () => {
    let router = createRouter({
      middleware: [
        (context, next) => {
          if (context.url.pathname === '/legacy') {
            context.url = new URL('https://remix.run/modern/7')
          }
          if (context.headers.get('X-Method-Override') === 'DELETE') {
            context.method = 'DELETE'
          }
          return next()
        },
      ],
    })

    router.delete('/modern/:id', ({ params }) => new Response(`deleted:${params.id}`))

    let response = await router.fetch('https://remix.run/legacy', {
      method: 'POST',
      headers: { 'X-Method-Override': 'DELETE' },
    })

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'deleted:7')
  })

  it('supports registering routes after initial fetches including ANY and HEAD routes', async () => {
    let router = createRouter()
    router.get('/v1/users/:id', ({ params }) => new Response(`user:${params.id}`))

    assert.equal(await (await router.fetch('https://remix.run/v1/users/1')).text(), 'user:1')

    router.head('/v1/users/:id', () => new Response(null, { headers: { 'X-Head': 'explicit' } }))
    router.route(
      'ANY',
      '/v1/any/:id',
      ({ method, params }) => new Response(`${method}:${params.id}`),
    )

    let headResponse = await router.fetch('https://remix.run/v1/users/1', { method: 'HEAD' })
    assert.equal(headResponse.headers.get('X-Head'), 'explicit')
    assert.equal(
      await (await router.fetch('https://remix.run/v1/any/3', { method: 'PATCH' })).text(),
      'PATCH:3',
    )
  })

  it('matches static routes with query strings, percent-encoded paths, and dot segments', async () => {
    let router = createRouter()
    router.get('/users', ({ url }) => new Response(`users:${url.searchParams.get('page') ?? ''}`))
    router.get('/.well-known/health', () => new Response('ok'))

    assert.equal(await (await router.fetch('https://remix.run/users?page=2')).text(), 'users:2')
    assert.equal(await (await router.fetch('https://remix.run/%75sers')).text(), 'users:')
    assert.equal(await (await router.fetch('https://remix.run/.well-known/health')).text(), 'ok')
  })

  it('preserves specificity when origin, search, or optional routes share a static path', async () => {
    let originRouter = createRouter()
    originRouter.get('/users', () => new Response('plain'))
    originRouter.get('https://api.remix.run/users', () => new Response('api'))

    assert.equal(await (await originRouter.fetch('https://remix.run/users')).text(), 'plain')
    assert.equal(await (await originRouter.fetch('https://api.remix.run/users')).text(), 'api')

    let searchRouter = createRouter()
    searchRouter.get('/users', () => new Response('plain'))
    searchRouter.get('/users?admin', () => new Response('admin'))

    assert.equal(await (await searchRouter.fetch('https://remix.run/users')).text(), 'plain')
    assert.equal(await (await searchRouter.fetch('https://remix.run/users?admin')).text(), 'admin')

    let optionalRouter = createRouter()
    let seenParams: Record<string, string | undefined> | undefined
    optionalRouter.get('/users(/:id)', ({ params }) => {
      seenParams = params
      return new Response('opt')
    })
    optionalRouter.get('/users', () => new Response('static'))

    assert.equal(await (await optionalRouter.fetch('https://remix.run/users')).text(), 'opt')
    assert.deepEqual(seenParams, { id: undefined })
  })

  it('preserves registration order between ANY and method-specific static routes', async () => {
    let router = createRouter()
    router.route('ANY', '/first', () => new Response('any-first'))
    router.get('/first', () => new Response('get-second'))
    router.get('/second', () => new Response('get-first'))
    router.route('ANY', '/second', () => new Response('any-second'))

    assert.equal(await (await router.fetch('https://remix.run/first')).text(), 'any-first')
    assert.equal(await (await router.fetch('https://remix.run/second')).text(), 'get-first')
    assert.equal(
      await (await router.fetch('https://remix.run/second', { method: 'POST' })).text(),
      'any-second',
    )
  })

  it('preserves params set by router middleware on static and parameterized routes', async () => {
    let router = createRouter({
      middleware: [
        (context, next) => {
          ;(context.params as Record<string, string>).tenant = 'acme'
          return next()
        },
      ],
    })

    router.get('/static', ({ params }) => Response.json(params))
    router.get('/items/:id', ({ params }) => Response.json(params))

    assert.deepEqual(await (await router.fetch('https://remix.run/static')).json(), {
      tenant: 'acme',
    })
    assert.deepEqual(await (await router.fetch('https://remix.run/items/42')).json(), {
      tenant: 'acme',
      id: '42',
    })
  })
})
