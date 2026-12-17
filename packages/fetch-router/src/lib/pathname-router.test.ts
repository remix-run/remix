import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createRoutes as route } from '../routes.ts'
import type { Middleware } from './middleware.ts'
import { createContextKey } from './request-context.ts'
import { createPathnameRouter } from './pathname-router.ts'

describe('createPathnameRouter', () => {
  it('routes static, param, structured, optional, and trailing wildcard paths', async () => {
    let router = createPathnameRouter()

    router.get('/', () => new Response('home'))
    router.get('/users/:id', ({ params }) => new Response(`user:${params.id}`))
    router.get('/files/:name.:ext', ({ params }) => new Response(`${params.name}|${params.ext}`))
    router.get('/api(/v:version)/items', ({ params }) => new Response(`v=${params.version ?? '0'}`))
    router.get('/assets/*path', ({ params }) => new Response(`asset:${params.path}`))

    assert.equal(await (await router.fetch('https://remix.run/')).text(), 'home')
    assert.equal(await (await router.fetch('https://remix.run/users/42')).text(), 'user:42')
    assert.equal(await (await router.fetch('https://remix.run/files/logo.svg')).text(), 'logo|svg')
    assert.equal(await (await router.fetch('https://remix.run/api/items')).text(), 'v=0')
    assert.equal(await (await router.fetch('https://remix.run/api/v2/items')).text(), 'v=2')
    assert.equal(
      await (await router.fetch('https://remix.run/assets/img/hero.png')).text(),
      'asset:img/hero.png',
    )
    assert.equal((await router.fetch('https://remix.run/missing')).status, 404)
  })

  it('supports HEAD fallback, explicit HEAD ties, ANY routes, and 405 Method Not Allowed', async () => {
    let router = createPathnameRouter()

    router.get(
      '/posts/:id',
      ({ params }) => new Response(`get:${params.id}`, { headers: { 'X-Src': 'get' } }),
    )
    router.post('/posts/:id', ({ params }) => new Response(`post:${params.id}`))
    router.get('/items/:id', () => new Response('item-get'))
    router.route(
      'ANY',
      '/items/:id',
      () => new Response('item-any', { headers: { 'X-Src': 'any' } }),
    )

    let headFallback = await router.fetch('https://remix.run/posts/7', { method: 'HEAD' })
    assert.equal(headFallback.status, 200)
    assert.equal(headFallback.headers.get('X-Src'), 'get')
    assert.equal(headFallback.body, null)

    let headAnyTie = await router.fetch('https://remix.run/items/7', { method: 'HEAD' })
    assert.equal(headAnyTie.status, 200)
    assert.equal(headAnyTie.headers.get('X-Src'), 'any')
    assert.equal(await headAnyTie.text(), 'item-any')

    router.head('/users/:id', () => new Response(null, { headers: { 'X-Src': 'head-param' } }))
    router.get('/users/me', () => new Response('me-body', { headers: { 'X-Src': 'get-static' } }))

    let headStaticOverParam = await router.fetch('https://remix.run/users/me', { method: 'HEAD' })
    assert.equal(headStaticOverParam.status, 200)
    assert.equal(headStaticOverParam.headers.get('X-Src'), 'get-static')
    assert.equal(headStaticOverParam.body, null)

    let notAllowed = await router.fetch('https://remix.run/posts/7', { method: 'DELETE' })
    assert.equal(notAllowed.status, 405)
    assert.equal(notAllowed.headers.get('Allow'), 'GET, HEAD, POST')
  })

  it('supports mount, route maps, controllers, and typed middleware', async () => {
    let RequestId = createContextKey<string>()
    let withRequestId: Middleware<{
      key: typeof RequestId
      value: string
      property: 'requestId'
    }> = (context, next) => {
      context.set(RequestId, 'req-123', { property: 'requestId' })
      return next()
    }

    let routes = route({
      home: '/',
      users: {
        show: '/users/:id',
      },
    })

    let router = createPathnameRouter({ middleware: [withRequestId] })

    router.map(routes, {
      actions: {
        home({ requestId }) {
          return new Response(`home:${requestId}`)
        },
      },
    })

    router.map(routes.users, {
      actions: {
        show({ params, requestId }) {
          return new Response(`user:${params.id}:${requestId}`)
        },
      },
    })

    router.mount('/admin/:org', (admin) => {
      admin.get(
        '/settings',
        ({ params, requestId }) => new Response(`admin:${params.org}:${requestId}`),
      )
    })

    assert.equal(await (await router.fetch('https://remix.run/')).text(), 'home:req-123')
    assert.equal(await (await router.fetch('https://remix.run/users/9')).text(), 'user:9:req-123')
    assert.equal(
      await (await router.fetch('https://remix.run/admin/acme/settings')).text(),
      'admin:acme:req-123',
    )
  })

  it('supports ignoreCase for both static and dynamic routes', async () => {
    let router = createPathnameRouter({ ignoreCase: true })

    router.get('/About', () => new Response('about'))
    router.get('/Users/:id', ({ params }) => new Response(`user:${params.id}`))

    assert.equal(await (await router.fetch('https://remix.run/about')).text(), 'about')
    assert.equal(await (await router.fetch('https://remix.run/ABOUT')).text(), 'about')
    assert.equal(await (await router.fetch('https://remix.run/users/Alice')).text(), 'user:alice')
  })

  it('rejects origin and search patterns at registration time', () => {
    let router = createPathnameRouter()

    assert.throws(
      () => router.get('https://api.remix.run/users', () => new Response('ok')),
      TypeError,
    )
    assert.throws(() => router.get('/search?q=1', () => new Response('ok')), TypeError)
  })
})
