import * as assert from 'remix/assert'
import { createElement } from 'remix/component'
import { renderToString } from 'remix/component/server'
import { describe, it } from 'remix/test'

import { CartButton } from '../../fragments/public/cart-button.tsx'
import { CartItems } from '../fragments/public/cart-items.tsx'

describe('cart server rendering', () => {
  it('renders an add-to-cart button without subscribing to browser frame reloads', async (t) => {
    let listeners = t.mock.method(EventTarget.prototype, 'addEventListener')
    let html = await renderToString(createElement(CartButton, { inCart: false, id: 1 }))

    assert.match(html, /Add to Cart/)
    assert.match(html, /action="\/fragments\/cart-button\/1"/)
    assert.equal(
      listeners.mock.calls.some((call) => call.arguments[0] === 'reloadStart'),
      false,
    )
  })

  it('renders cart items without subscribing to browser frame reloads', async (t) => {
    let listeners = t.mock.method(EventTarget.prototype, 'addEventListener')
    let html = await renderToString(
      createElement(CartItems, {
        items: [
          {
            albumId: 1,
            slug: 'overpass-stereo',
            title: 'Overpass Stereo',
            price: 15.99,
            quantity: 1,
          },
        ],
        total: 15.99,
        canCheckout: false,
      }),
    )

    assert.match(html, /Overpass Stereo/)
    assert.match(html, /Total: \$15\.99/)
    assert.equal(
      listeners.mock.calls.some((call) => call.arguments[0] === 'reloadStart'),
      false,
    )
  })
})
