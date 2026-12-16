import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createRouter } from '@remix-run/fetch-router'
import { formData } from '@remix-run/form-data-middleware'

import { methodOverride } from './method-override.ts'
import type { MethodOverrideOptions } from './method-override.ts'

function createMethodRouter(
  options?: MethodOverrideOptions,
  includeFormData = true,
): ReturnType<typeof createRouter> {
  let middleware = includeFormData
    ? [formData(), methodOverride(options)]
    : [methodOverride(options)]
  let router = createRouter({ middleware })

  router.get('/', (context) => new Response(`${context.request.method}->${context.method}`))
  router.post('/', (context) => new Response(`${context.request.method}->${context.method}`))
  router.put('/', (context) => new Response(`${context.request.method}->${context.method}`))
  router.patch('/', (context) => new Response(`${context.request.method}->${context.method}`))
  router.delete('/', (context) => new Response(`${context.request.method}->${context.method}`))

  return router
}

describe('methodOverride middleware', () => {
  it('overrides context.method from the default _method field and preserves request.method', async () => {
    let router = createMethodRouter()

    let deleteResponse = await router.fetch('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '_method=DELETE',
    })
    assert.equal(deleteResponse.status, 200)
    assert.equal(await deleteResponse.text(), 'POST->DELETE')

    let lowercaseResponse = await router.fetch('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '_method=patch',
    })
    assert.equal(lowercaseResponse.status, 200)
    assert.equal(await lowercaseResponse.text(), 'POST->PATCH')

    let multipartBody = new FormData()
    multipartBody.set('_method', 'PUT')
    let multipartResponse = await router.fetch('https://remix.run', {
      method: 'POST',
      body: multipartBody,
    })
    assert.equal(multipartResponse.status, 200)
    assert.equal(await multipartResponse.text(), 'POST->PUT')
  })

  it('supports a custom fieldName and ignores the default _method field', async () => {
    let router = createMethodRouter({ fieldName: '__method' })

    let customFieldResponse = await router.fetch('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '__method=DELETE',
    })
    assert.equal(customFieldResponse.status, 200)
    assert.equal(await customFieldResponse.text(), 'POST->DELETE')

    let defaultFieldResponse = await router.fetch('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '_method=DELETE',
    })
    assert.equal(defaultFieldResponse.status, 200)
    assert.equal(await defaultFieldResponse.text(), 'POST->POST')
  })

  it('preserves the original method when the override field is missing, invalid, or non-string', async () => {
    let router = createMethodRouter()

    let missingResponse = await router.fetch('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'name=alice',
    })
    assert.equal(missingResponse.status, 200)
    assert.equal(await missingResponse.text(), 'POST->POST')

    let invalidResponse = await router.fetch('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '_method=INVALID',
    })
    assert.equal(invalidResponse.status, 200)
    assert.equal(await invalidResponse.text(), 'POST->POST')

    let emptyResponse = await router.fetch('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '_method=',
    })
    assert.equal(emptyResponse.status, 200)
    assert.equal(await emptyResponse.text(), 'POST->POST')

    let fileBody = new FormData()
    fileBody.set('_method', new File(['DELETE'], 'method.txt', { type: 'text/plain' }))
    let fileResponse = await router.fetch('https://remix.run', {
      method: 'POST',
      body: fileBody,
    })
    assert.equal(fileResponse.status, 200)
    assert.equal(await fileResponse.text(), 'POST->POST')
  })

  it('is a no-op when FormData is not present on the context', async () => {
    let router = createMethodRouter()

    let getResponse = await router.fetch('https://remix.run', { method: 'GET' })
    assert.equal(getResponse.status, 200)
    assert.equal(await getResponse.text(), 'GET->GET')

    let jsonResponse = await router.fetch('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ _method: 'DELETE' }),
    })
    assert.equal(jsonResponse.status, 200)
    assert.equal(await jsonResponse.text(), 'POST->POST')

    let routerWithoutFormData = createMethodRouter(undefined, false)
    let noMiddlewareResponse = await routerWithoutFormData.fetch('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '_method=DELETE',
    })
    assert.equal(noMiddlewareResponse.status, 200)
    assert.equal(await noMiddlewareResponse.text(), 'POST->POST')
  })
})
