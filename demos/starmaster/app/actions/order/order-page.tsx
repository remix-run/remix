import type { Handle } from 'remix/component'

import type { User } from '../../data/schema.ts'
import { Layout } from '../../ui/layout.tsx'
import { OrderWorkspace, type CartViewItem } from './public/cart-controls.tsx'

export function OrderPage(
  handle: Handle<{
    items: CartViewItem[]
    user: User | null
  }>,
) {
  return () => {
    let { items, user } = handle.props

    return (
      <Layout title="Cart | StarMaster" showSidebar={false} includeDeferredStyles>
        <div class="order-page">
          <div class="page-heading">
            <h1 id="main-heading" tabIndex={-1}>
              Cart
            </h1>
          </div>

          <OrderWorkspace initialItems={items} isLoggedIn={user !== null} />
        </div>
      </Layout>
    )
  }
}
