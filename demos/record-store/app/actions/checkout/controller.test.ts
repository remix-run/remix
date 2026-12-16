import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import {
  assertContains,
  createTestRouter,
  getSessionCookie,
  loginAsCustomer,
  requestWithSession,
} from '../../../test/helpers.ts'

const router = await createTestRouter()

describe('checkout handlers', () => {
  it('GET /checkout redirects when not authenticated', async () => {
    let response = await router.fetch('https://remix.run/checkout')

    assert.equal(response.status, 302)
    assert.equal(response.headers.get('Location'), '/login?returnTo=%2Fcheckout')
  })

  it('POST /checkout creates order when authenticated with items in cart', async () => {
    let sessionCookie = await loginAsCustomer(router)

    // Add item to cart
    let addRequest = requestWithSession('https://remix.run/cart/api/add', sessionCookie, {
      method: 'POST',
      body: new URLSearchParams({
        albumId: '1',
        slug: 'overpass-stereo',
      }),
    })
    let addResponse = await router.fetch(addRequest)

    // Get updated session cookie after cart modification
    sessionCookie = getSessionCookie(addResponse) ?? sessionCookie

    // Submit checkout
    let checkoutRequest = requestWithSession('https://remix.run/checkout', sessionCookie, {
      method: 'POST',
      body: new URLSearchParams({
        street: '123 Test St',
        city: 'Test City',
        state: 'TS',
        zip: '12345',
      }),
    })
    let checkoutResponse = await router.fetch(checkoutRequest)
    let confirmationUrl = checkoutResponse.headers.get('Location')
    sessionCookie = getSessionCookie(checkoutResponse) ?? sessionCookie

    assert.equal(checkoutResponse.status, 302)
    assert.match(confirmationUrl ?? '', /^\/checkout\/\d+\/confirmation$/)

    let orderId = confirmationUrl?.match(/^\/checkout\/(\d+)\/confirmation$/)?.[1]
    assert.ok(orderId)

    let orderDetailsRequest = requestWithSession(
      `https://remix.run/account/orders/${orderId}`,
      sessionCookie,
    )
    let orderDetailsResponse = await router.fetch(orderDetailsRequest)

    assert.equal(orderDetailsResponse.status, 200)
    let orderDetailsHtml = await orderDetailsResponse.text()
    assertContains(orderDetailsHtml, 'Overpass Stereo')

    let cartResponse = await router.fetch(
      requestWithSession('https://remix.run/cart/items', sessionCookie),
    )
    assert.equal(cartResponse.status, 200)
    assertContains(await cartResponse.text(), 'Your cart is empty.')
  })

  it('POST /checkout returns shipping errors without clearing the cart', async () => {
    let sessionCookie = await loginAsCustomer(router)
    let addResponse = await router.fetch(
      requestWithSession('https://remix.run/cart/api/add', sessionCookie, {
        method: 'POST',
        body: new URLSearchParams({ albumId: '1', slug: 'overpass-stereo' }),
      }),
    )
    sessionCookie = getSessionCookie(addResponse) ?? sessionCookie

    let response = await router.fetch(
      requestWithSession('https://remix.run/checkout', sessionCookie, {
        method: 'POST',
        body: new URLSearchParams({ street: '123 Test St', city: '', state: 'TS', zip: '12345' }),
      }),
    )

    assert.equal(response.status, 400)
    let html = await response.text()
    assertContains(html, 'value="123 Test St"')
    assertContains(html, 'aria-invalid="true"')
    assertContains(html, 'Overpass Stereo')
  })
})
