import type { Handle } from 'remix/component'

import type { User } from '../../data/schema.ts'
import { Layout } from '../../ui/layout.tsx'
import { AuthBlock } from '../public/shell-islands.tsx'
import { OrderHistoryLive, type OrderHistoryView } from './public/order-history-live.tsx'

export function OrderHistoryPage(
  handle: Handle<{
    user: User | null
    orders: OrderHistoryView[]
    totalCount: number
    page: number
    totalPages: number
  }>,
) {
  return () => {
    let { user, orders, totalCount, page, totalPages } = handle.props

    return (
      <Layout title="Orders | StarMaster" showSidebar={false} includeDeferredStyles>
        <div class="order-page">
          <div class="page-heading">
            <h1 id="main-heading" tabIndex={-1}>
              Orders
            </h1>
            {!user ? <p class="muted">Sign in to see past purchases and PO numbers.</p> : null}
          </div>

          {!user ? (
            <div class="summary-box" style={{ maxWidth: '24rem' }}>
              <AuthBlock
                prefix="history"
                title="Log in to view order history"
                returnTo="/order-history"
              />
            </div>
          ) : (
            <OrderHistoryLive
              initialOrders={orders}
              initialTotalCount={totalCount}
              page={page}
              totalPages={totalPages}
            />
          )}
        </div>
      </Layout>
    )
  }
}
