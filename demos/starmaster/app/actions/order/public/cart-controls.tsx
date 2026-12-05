import { clientEntry, on, type Handle } from 'remix/component'

import {
  AuthBlock,
  broadcastCartCount,
  broadcastLive,
  showToast,
} from '../../public/shell-islands.tsx'

export interface CartViewItem {
  productSlug: string
  categorySlug: string
  subcategorySlug: string
  name: string
  description: string
  priceCents: number
  imageKey: string
  quantity: number
}

function formatMoney(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

export const OrderWorkspace = clientEntry(
  import.meta.url,
  function OrderWorkspace(
    handle: Handle<{
      initialItems: CartViewItem[]
      isLoggedIn: boolean
    }>,
  ) {
    let items = handle.props.initialItems.map((i) => ({ ...i }))
    let pendingSlug = ''
    let placingOrder = false
    let mounted = false

    function computeTotals() {
      let count = 0
      let subtotal = 0
      for (let item of items) {
        count += item.quantity
        subtotal += item.priceCents * item.quantity
      }
      return { count, subtotal }
    }

    async function reloadFromServer() {
      try {
        let res = await fetch('/api/cart', { headers: { Accept: 'application/json' } })
        if (!res.ok) return
        let data = (await res.json()) as { items: CartViewItem[]; itemCount: number }
        items = data.items
        handle.update()
      } catch {
        // Ignore transient errors
      }
    }

    handle.queueTask(() => {
      if (mounted) return
      mounted = true
      window.addEventListener(
        'starmaster:live-cart',
        () => {
          void reloadFromServer()
        },
        { signal: handle.signal },
      )
    })

    async function setQuantity(slug: string, nextQty: number) {
      pendingSlug = slug
      if (nextQty <= 0) {
        items = items.filter((i) => i.productSlug !== slug)
      } else {
        items = items.map((i) => (i.productSlug === slug ? { ...i, quantity: nextQty } : i))
      }
      let { count, subtotal } = computeTotals()
      broadcastCartCount(count, subtotal)
      handle.update()

      try {
        let body = new FormData()
        body.set('productSlug', slug)
        body.set('quantity', String(nextQty))
        let res = await fetch(nextQty <= 0 ? '/api/cart/remove' : '/api/cart/update', {
          method: 'POST',
          body,
          headers: { Accept: 'application/json' },
        })
        if (res.ok) {
          let data = (await res.json()) as { itemCount: number; subtotalCents: number }
          broadcastCartCount(data.itemCount, data.subtotalCents)
        }
      } finally {
        pendingSlug = ''
        handle.update()
      }
    }

    async function submitOrder() {
      if (placingOrder || items.length === 0) return
      placingOrder = true
      handle.update()
      try {
        let res = await fetch('/order', {
          method: 'POST',
          headers: { Accept: 'application/json' },
        })
        if (res.ok) {
          let data = (await res.json()) as { ok: boolean; orderId?: number; poNumber?: string }
          if (data.ok) {
            items = []
            broadcastCartCount(0, 0)
            broadcastLive({ type: 'orders', orderId: data.orderId, poNumber: data.poNumber })
            showToast('Order placed.', { href: '/order-history', label: 'View order history' })
          }
        }
      } finally {
        placingOrder = false
        handle.update()
      }
    }

    return () => {
      let { subtotal } = computeTotals()
      let { isLoggedIn } = handle.props

      return (
        <div id="order-cart-region" class="order-grid">
          <div id="order-cart-items" class="order-items">
            {items.length === 0 ? (
              <div class="empty-cart" role="status">
                <p class="muted">Your cart is empty. Add products from the catalog.</p>
                <a href="/" class="btn-outline">
                  Go to home
                </a>
                <a href="/order-history" class="btn-outline" data-no-prefetch>
                  View order history
                </a>
              </div>
            ) : (
              <>
                <div class="delivery-note">
                  <p class="delivery-note-accent">Delivers in 2–4 weeks</p>
                  <p class="muted">Need this sooner?</p>
                </div>
                {items.map((item) => (
                  <article key={item.productSlug} class="cart-item">
                    <a
                      href={`/products/${encodeURIComponent(item.categorySlug)}/${encodeURIComponent(item.subcategorySlug)}/${encodeURIComponent(item.productSlug)}`}
                      class="cart-item-link"
                    >
                      <img
                        src={`/img/96/${encodeURIComponent(item.imageKey)}`}
                        alt={item.name}
                        width={96}
                        height={96}
                        decoding="async"
                      />
                      <div>
                        <h2>{item.name}</h2>
                        <p class="muted">{item.description}</p>
                      </div>
                    </a>
                    <div class="cart-item-controls">
                      <div class="qty-group" role="group" aria-label={`Quantity for ${item.name}`}>
                        <button
                          type="button"
                          class="qty-btn"
                          aria-label={`Decrease quantity for ${item.name}`}
                          disabled={pendingSlug === item.productSlug}
                          mix={on(
                            'click',
                            () => void setQuantity(item.productSlug, item.quantity - 1),
                          )}
                        >
                          −
                        </button>
                        <span class="qty-val" aria-live="polite">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          class="qty-btn"
                          aria-label={`Increase quantity for ${item.name}`}
                          disabled={pendingSlug === item.productSlug}
                          mix={on(
                            'click',
                            () => void setQuantity(item.productSlug, item.quantity + 1),
                          )}
                        >
                          +
                        </button>
                      </div>
                      <div class="cart-item-pricing">
                        <div>
                          <div class="cart-item-unit">{formatMoney(item.priceCents)} each</div>
                          <div class="cart-item-line">
                            {formatMoney(item.priceCents * item.quantity)}
                          </div>
                        </div>
                        <button
                          type="button"
                          class="btn-danger"
                          aria-label={`Remove ${item.name}`}
                          title={`Remove ${item.name}`}
                          mix={on('click', () => void setQuantity(item.productSlug, 0))}
                        >
                          <svg
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            aria-hidden="true"
                          >
                            <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                          </svg>
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </>
            )}
          </div>

          <aside class="order-summary">
            <div id="order-cart-summary" class="summary-box">
              <p class="summary-total">
                <span>Merchandise</span>
                <span id="order-subtotal-amount">{formatMoney(subtotal)}</span>
              </p>
              <p class="muted">Demo checkout. Shipping and tax are not calculated.</p>
            </div>

            <div id="order-cart-actions">
              {!isLoggedIn ? (
                <div class="summary-box">
                  <AuthBlock prefix="order" title="Log in to place an order" returnTo="/order" />
                </div>
              ) : items.length > 0 ? (
                <div class="summary-box">
                  <form
                    method="post"
                    action="/order"
                    mix={on('submit', (event) => {
                      event.preventDefault()
                      void submitOrder()
                    })}
                  >
                    <button
                      id="place-order-btn"
                      type="submit"
                      class="btn-primary"
                      style={{ width: '100%' }}
                      disabled={placingOrder}
                    >
                      {placingOrder ? 'Placing Order…' : 'Place Order'}
                    </button>
                  </form>
                </div>
              ) : null}
            </div>
          </aside>
        </div>
      )
    }
  },
)
