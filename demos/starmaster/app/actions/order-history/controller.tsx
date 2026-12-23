import { createController } from 'remix/router'
import { Auth } from 'remix/middleware/auth'

import type { User } from '../../data/schema.ts'
import { routes } from '../../routes.ts'
import { getUserOrders } from '../../utils/cart.ts'
import { OrderHistoryPage } from './order-history-page.tsx'

function wantsJson(request: Request): boolean {
  return (request.headers.get('Accept') ?? '').includes('application/json')
}

export default createController(routes.orderHistory, {
  actions: {
    async index({ db, url, request, render, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      let rawPage = Number.parseInt(url.searchParams.get('page') ?? '1', 10)
      let requestedPage = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1

      let paginated = user
        ? await getUserOrders(db, user.id, requestedPage, 5)
        : { orders: [], totalCount: 0, page: 1, totalPages: 1 }

      let viewOrders = paginated.orders.map(({ order, items }) => ({
        id: order.id,
        poNumber: order.po_number,
        totalCents: order.total_cents,
        itemCount: order.item_count,
        createdAt: order.created_at,
        items: items.map((item) => ({
          id: item.id,
          productSlug: item.product_slug,
          categorySlug: item.category_slug,
          subcategorySlug: item.subcategory_slug,
          name: item.name,
          imageKey: item.image_key,
          priceCents: item.price_cents,
          quantity: item.quantity,
        })),
      }))

      if (wantsJson(request)) {
        return Response.json(
          {
            orders: viewOrders,
            totalCount: paginated.totalCount,
            page: paginated.page,
            totalPages: paginated.totalPages,
          },
          { headers: { 'Cache-Control': 'no-store' } },
        )
      }

      return render(
        <OrderHistoryPage
          user={user}
          orders={viewOrders}
          totalCount={paginated.totalCount}
          page={paginated.page}
          totalPages={paginated.totalPages}
        />,
        { headers: { 'Cache-Control': 'private, no-cache' } },
      )
    },
  },
})
