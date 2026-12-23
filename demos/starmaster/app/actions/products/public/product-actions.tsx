import { clientEntry, on, type Handle } from 'remix/component'

import { broadcastCartCount, broadcastLive } from '../../public/shell-islands.tsx'

export const ProductActions = clientEntry(
  import.meta.url,
  function ProductActions(
    handle: Handle<{
      productSlug: string
      isLoggedIn: boolean
      initialSaved: boolean
    }>,
  ) {
    let adding = false
    let cartMsg = ''
    let wishMsg = ''
    let saved = handle.props.initialSaved
    let syncedSlug = handle.props.productSlug
    let cartClearTimer: ReturnType<typeof setTimeout> | undefined
    let wishClearTimer: ReturnType<typeof setTimeout> | undefined

    handle.signal.addEventListener('abort', () => {
      if (cartClearTimer) clearTimeout(cartClearTimer)
      if (wishClearTimer) clearTimeout(wishClearTimer)
    })

    function setTimedCartMessage(msg: string) {
      cartMsg = msg
      if (cartClearTimer) clearTimeout(cartClearTimer)
      cartClearTimer = setTimeout(() => {
        cartMsg = ''
        handle.update()
      }, 3000)
    }

    function setTimedWishMessage(msg: string) {
      wishMsg = msg
      if (wishClearTimer) clearTimeout(wishClearTimer)
      wishClearTimer = setTimeout(() => {
        wishMsg = ''
        handle.update()
      }, 3000)
    }

    return () => {
      if (handle.props.productSlug !== syncedSlug) {
        syncedSlug = handle.props.productSlug
        saved = handle.props.initialSaved
        cartMsg = ''
        wishMsg = ''
      }

      let { productSlug, isLoggedIn } = handle.props

      return (
        <div class="product-actions">
          <form
            method="post"
            action={`/api/cart/add?productSlug=${encodeURIComponent(productSlug)}`}
            mix={on('submit', (event) => {
              event.preventDefault()
              if (adding) return
              adding = true
              setTimedCartMessage('Item added to cart')
              handle.update()

              // Yield to browser paint for sub-frame INP before issuing background POST
              setTimeout(async () => {
                try {
                  let res = await fetch(
                    `/api/cart/add?productSlug=${encodeURIComponent(productSlug)}`,
                    {
                      method: 'POST',
                      headers: { Accept: 'application/json' },
                    },
                  )
                  if (res.ok) {
                    let data = (await res.json()) as { itemCount: number; subtotalCents: number }
                    broadcastCartCount(data.itemCount, data.subtotalCents)
                  }
                } finally {
                  adding = false
                  handle.update()
                }
              }, 0)
            })}
          >
            <button
              type="submit"
              class="btn-primary add-to-cart-btn"
              aria-busy={adding ? 'true' : 'false'}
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
                <circle cx="9" cy="21" r="1" />
                <circle cx="20" cy="21" r="1" />
                <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
              </svg>
              <span>Add to cart</span>
            </button>
          </form>

          {isLoggedIn ? (
            <form
              method="post"
              action="/wishlist/toggle"
              mix={on('submit', async (event) => {
                event.preventDefault()
                saved = !saved
                setTimedWishMessage(saved ? 'Added to wishlist' : 'Removed from wishlist')
                handle.update()
                let body = new FormData()
                body.set('productSlug', productSlug)
                let res = await fetch('/wishlist/toggle', {
                  method: 'POST',
                  body,
                  headers: { Accept: 'application/json' },
                })
                if (res.ok) {
                  let data = (await res.json()) as { saved: boolean }
                  saved = data.saved
                  setTimedWishMessage(saved ? 'Added to wishlist' : 'Removed from wishlist')
                  broadcastLive({ type: 'wishlist' })
                  handle.update()
                }
              })}
            >
              <input type="hidden" name="productSlug" value={productSlug} />
              <button
                id="add-to-wishlist-btn"
                type="submit"
                class={saved ? 'btn-icon btn-icon--active' : 'btn-icon'}
                aria-pressed={saved ? 'true' : 'false'}
                aria-label={saved ? 'Remove from wishlist' : 'Save to wishlist'}
                title={saved ? 'Remove from wishlist' : 'Save to wishlist'}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill={saved ? 'currentColor' : 'none'}
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
                </svg>
              </button>
            </form>
          ) : null}

          <p id="add-to-cart-msg" class="form-msg" role="status" aria-live="polite">
            {cartMsg}
          </p>
          {isLoggedIn ? (
            <p id="add-to-wishlist-msg" class="form-msg" role="status" aria-live="polite">
              {wishMsg}
            </p>
          ) : null}
        </div>
      )
    }
  },
)
