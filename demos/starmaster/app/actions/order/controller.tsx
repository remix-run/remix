import { createController } from 'remix/router'
import { Auth } from 'remix/middleware/auth'
import { redirect } from 'remix/response/redirect'
import { Session } from 'remix/session'

import type { User } from '../../data/schema.ts'
import { routes } from '../../routes.ts'
import { getCartOwnerKey, getCartSummary, placeOrder } from '../../utils/cart.ts'
import { OrderPage } from './order-page.tsx'

function wantsJson(request: Request): boolean {
  return (request.headers.get('Accept') ?? '').includes('application/json')
}

export default createController(routes.order, {
  actions: {
    async index({ db, render, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      let session = get(Session)
      let guestToken =
        typeof session?.get('cartToken') === 'string' ? (session.get('cartToken') as string) : null
      let ownerKey = getCartOwnerKey(user, guestToken)
      let summary = await getCartSummary(db, ownerKey)

      let items = summary.items.map((row) => ({
        productSlug: row.product_slug,
        categorySlug: row.category_slug,
        subcategorySlug: row.subcategory_slug,
        name: row.name,
        description: row.description,
        priceCents: row.price_cents,
        imageKey: row.image_key,
        quantity: row.quantity,
      }))

      return render(<OrderPage items={items} user={user} />, {
        headers: { 'Cache-Control': 'private, no-cache' },
      })
    },

    async place({ db, request, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      if (!user) {
        return wantsJson(request)
          ? Response.json({ ok: false, error: 'Sign in required' }, { status: 401 })
          : redirect('/order')
      }

      let formData = get(FormData)
      let poNumber = formData?.get('poNumber')?.toString() ?? ''
      let order = await placeOrder(db, user.id, poNumber)
      if (!order) {
        return wantsJson(request)
          ? Response.json({ ok: false, error: 'Cart is empty' }, { status: 400 })
          : redirect('/order')
      }

      if (wantsJson(request)) {
        return Response.json({
          ok: true,
          orderId: order.id,
          poNumber: order.po_number,
        })
      }
      return redirect('/order-history')
    },
  },
})
