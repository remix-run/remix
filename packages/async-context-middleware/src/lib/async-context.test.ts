import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  createContextKey,
  createRouter,
  type ContextWithEntries,
  type RequestContext,
} from '@remix-run/fetch-router'
import { route } from '@remix-run/fetch-router/routes'

import { asyncContext, getContext } from './async-context.ts'

const CurrentUser = createContextKey<unknown>()

type AppContext = ContextWithEntries<
  RequestContext,
  [{ key: typeof CurrentUser; value: { id: string }; property: 'currentUser' }]
>

declare module '@remix-run/fetch-router' {
  interface RouterTypes {
    context: AppContext
  }
}

describe('asyncContext', () => {
  it('stores the request context in AsyncLocalStorage across async boundaries', async () => {
    let routes = route({
      home: '/',
    })

    let router = createRouter({
      middleware: [asyncContext()],
    })

    async function readBodyWithContext() {
      let body = await getContext().request.text()
      return { body, context: getContext() }
    }

    router.map(routes.home, async (context) => {
      assert.equal(getContext(), context)
      let result = await readBodyWithContext()
      assert.equal(result.context, context)
      return new Response(result.body)
    })

    let response = await router.fetch('https://remix.run', {
      method: 'POST',
      body: 'Home',
    })

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Home')
  })

  it('isolates request context across concurrent requests', async () => {
    let routes = route({
      item: '/items/:id',
    })

    let router = createRouter({
      middleware: [asyncContext()],
    })

    let firstEntered = Promise.withResolvers<void>()
    let releaseFirst = Promise.withResolvers<void>()

    router.map(routes.item, async (context) => {
      assert.equal(getContext(), context)

      if (context.params.id === '1') {
        firstEntered.resolve()
        await releaseFirst.promise
      }

      let afterAwait = getContext()
      assert.equal(afterAwait, context)
      return new Response(afterAwait.url.pathname)
    })

    let firstPromise = router.fetch('https://remix.run/items/1')
    await firstEntered.promise

    let secondResponse = await router.fetch('https://remix.run/items/2')
    releaseFirst.resolve()
    let firstResponse = await firstPromise

    assert.equal(await secondResponse.text(), '/items/2')
    assert.equal(await firstResponse.text(), '/items/1')
  })

  it('throws when getContext() is called outside asyncContext middleware', async () => {
    let expectedError = {
      name: 'Error',
      message: 'No request context found. Make sure the asyncContext middleware is installed.',
    }

    assert.throws(() => getContext(), expectedError)

    let routes = route({
      home: '/',
    })

    let router = createRouter({
      middleware: [asyncContext()],
    })

    router.map(routes.home, () => new Response('Home'))

    let response = await router.fetch('https://remix.run')
    assert.equal(response.status, 200)

    assert.throws(() => getContext(), expectedError)
  })
})

if (false as boolean) {
  let user = getContext().get(CurrentUser)
  void user.id
  let currentUser = getContext().currentUser
  void currentUser.id
  let param: string = getContext().params.anything
  void param

  // @ts-expect-error Property 'missing' does not exist on type '{ id: string }'
  void user.missing
}
