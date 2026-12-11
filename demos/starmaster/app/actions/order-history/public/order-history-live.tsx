import { clientEntry, type Handle } from 'remix/component'

export interface OrderHistoryView {
  id: number
  poNumber: string
  totalCents: number
  itemCount: number
  createdAt: number
  items: Array<{
    id: number
    productSlug: string
    categorySlug: string
    subcategorySlug: string
    name: string
    imageKey: string
    priceCents: number
    quantity: number
  }>
}

function formatMoney(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

function formatLocalDate(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

export const OrderHistoryLive = clientEntry(
  import.meta.url,
  function OrderHistoryLive(
    handle: Handle<{
      initialOrders: OrderHistoryView[]
      initialTotalCount: number
      page: number
      totalPages: number
    }>,
  ) {
    let orders = handle.props.initialOrders
    let totalCount = handle.props.initialTotalCount
    let page = handle.props.page
    let totalPages = handle.props.totalPages
    let mounted = false

    async function refreshOrders() {
      try {
        let res = await fetch(`/order-history?page=${page}`, {
          headers: { Accept: 'application/json' },
        })
        if (!res.ok) return
        let data = (await res.json()) as {
          orders: OrderHistoryView[]
          totalCount: number
          page: number
          totalPages: number
        }
        orders = data.orders
        totalCount = data.totalCount
        page = data.page
        totalPages = data.totalPages
        handle.update()
      } catch {
        // Ignore transient errors
      }
    }

    handle.queueTask(() => {
      if (mounted) return
      mounted = true
      window.addEventListener(
        'starmaster:live-orders',
        () => {
          void refreshOrders()
        },
        { signal: handle.signal },
      )
    })

    return () => {
      let lede =
        totalCount === 0
          ? 'Your placed orders will show up here.'
          : totalCount === 1
            ? '1 previous order'
            : `${totalCount.toLocaleString('en-US')} previous orders`

      return (
        <div>
          <p id="order-history-lede" class="muted" style={{ marginBottom: '1.1rem' }}>
            {lede}
          </p>

          {orders.length === 0 ? (
            <div class="empty-cart">
              <p>
                <strong>No orders yet</strong>
              </p>
              <p class="muted">When you place an order from the cart, it will appear here.</p>
              <a href="/order" class="btn-outline" data-no-prefetch>
                Go to cart
              </a>
            </div>
          ) : (
            <div id="order-history-region">
              {orders.map((order, idx) => (
                <details key={order.id} class="history-order-disclosure" open={idx === 0}>
                  <summary class="history-order-summary">
                    <div class="history-order-meta">
                      <span class="history-chevron" aria-hidden="true">
                        ▸
                      </span>
                      <strong>Order #{order.id}</strong>
                      <span class="subcategory-meta">PO {order.poNumber}</span>
                      <span class="muted">
                        {order.itemCount} {order.itemCount === 1 ? 'item' : 'items'}
                      </span>
                    </div>
                    <div class="history-order-meta">
                      <time dateTime={new Date(order.createdAt).toISOString()} class="muted">
                        {formatLocalDate(order.createdAt)}
                      </time>
                      <strong>{formatMoney(order.totalCents)}</strong>
                    </div>
                  </summary>
                  <ul class="history-order-items">
                    {order.items.map((item) => (
                      <li key={item.id} class="history-order-item">
                        <img
                          src={`/img/96/${encodeURIComponent(item.imageKey || item.productSlug)}`}
                          alt=""
                          width={72}
                          height={72}
                          decoding="async"
                        />
                        <div>
                          <h3>
                            <a
                              href={`/products/${encodeURIComponent(item.categorySlug)}/${encodeURIComponent(item.subcategorySlug)}/${encodeURIComponent(item.productSlug)}`}
                            >
                              {item.name}
                            </a>
                          </h3>
                        </div>
                        <dl class="history-item-dl">
                          <div>
                            <dt>Qty</dt>
                            <dd>{item.quantity}</dd>
                          </div>
                          <div>
                            <dt>Line total</dt>
                            <dd>
                              {formatMoney(item.priceCents * item.quantity)}{' '}
                              <span class="muted">@ {formatMoney(item.priceCents)}</span>
                            </dd>
                          </div>
                        </dl>
                      </li>
                    ))}
                  </ul>
                </details>
              ))}

              {totalPages > 1 ? (
                <nav class="pagination" aria-label="Order history pagination">
                  {page > 1 ? (
                    <a
                      href={`/order-history?page=${page - 1}`}
                      class="btn-outline"
                      data-no-prefetch
                    >
                      Prev
                    </a>
                  ) : null}
                  <span class="muted">
                    Page {page} of {totalPages}
                  </span>
                  {page < totalPages ? (
                    <a
                      href={`/order-history?page=${page + 1}`}
                      class="btn-outline"
                      data-no-prefetch
                    >
                      Next
                    </a>
                  ) : null}
                </nav>
              ) : null}
            </div>
          )}
        </div>
      )
    }
  },
)
