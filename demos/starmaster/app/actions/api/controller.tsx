import { createController } from 'remix/router'
import { Auth } from 'remix/middleware/auth'
import { redirect } from 'remix/response/redirect'
import { Session } from 'remix/session'

import { searchCatalog } from '../../data/catalog.ts'
import type { User } from '../../data/schema.ts'
import { routes } from '../../routes.ts'
import {
  addToCart,
  getCartOwnerKey,
  getCartSummary,
  removeCartItem,
  updateCartItemQuantity,
} from '../../utils/cart.ts'

function wantsJson(request: Request): boolean {
  return (request.headers.get('Accept') ?? '').includes('application/json')
}

function ensureCartOwnerKey(user: User | null, session: Session): string {
  if (user) return `user:${user.id}`
  let existing = session.get('cartToken')
  if (typeof existing === 'string' && existing.length > 0) {
    return `guest:${existing}`
  }
  let token = crypto.randomUUID()
  session.set('cartToken', token)
  return `guest:${token}`
}

export default createController(routes.api, {
  actions: {
    search({ url }) {
      let q = url.searchParams.get('q') ?? ''
      let results = searchCatalog(q, 10)
      return Response.json(
        { query: q, results },
        { headers: { 'Cache-Control': 'private, max-age=15' } },
      )
    },

    async cart({ db, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      let session = get(Session)
      let guestToken =
        typeof session.get('cartToken') === 'string' ? (session.get('cartToken') as string) : null
      let ownerKey = getCartOwnerKey(user, guestToken)
      let summary = await getCartSummary(db, ownerKey)
      return Response.json(
        {
          itemCount: summary.itemCount,
          subtotalCents: summary.subtotalCents,
          items: summary.items.map((row) => ({
            productSlug: row.product_slug,
            categorySlug: row.category_slug,
            subcategorySlug: row.subcategory_slug,
            name: row.name,
            description: row.description,
            priceCents: row.price_cents,
            imageKey: row.image_key,
            quantity: row.quantity,
          })),
        },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    },

    async cartAdd({ db, url, request, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      let session = get(Session)
      let formData = get(FormData)
      let productSlug =
        url.searchParams.get('productSlug') ?? formData?.get('productSlug')?.toString() ?? ''
      if (!productSlug) {
        return Response.json({ ok: false, error: 'Missing productSlug' }, { status: 400 })
      }

      let ownerKey = ensureCartOwnerKey(user, session)
      let result = await addToCart(db, ownerKey, productSlug, 1)
      if (!result) {
        return Response.json({ ok: false, error: 'Product not found' }, { status: 404 })
      }

      if (wantsJson(request)) {
        return Response.json({
          ok: true,
          addedName: result.addedName,
          itemCount: result.summary.itemCount,
          subtotalCents: result.summary.subtotalCents,
        })
      }
      return redirect('/order')
    },

    async cartUpdate({ db, request, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      let session = get(Session)
      let guestToken =
        typeof session.get('cartToken') === 'string' ? (session.get('cartToken') as string) : null
      let ownerKey = getCartOwnerKey(user, guestToken)
      if (!ownerKey) {
        return Response.json({ ok: true, itemCount: 0, subtotalCents: 0 })
      }

      let formData = get(FormData)
      let productSlug = formData?.get('productSlug')?.toString() ?? ''
      let quantity = Number.parseInt(formData?.get('quantity')?.toString() ?? '0', 10)
      let summary = await updateCartItemQuantity(
        db,
        ownerKey,
        productSlug,
        Number.isFinite(quantity) ? quantity : 0,
      )

      if (wantsJson(request)) {
        return Response.json({
          ok: true,
          itemCount: summary.itemCount,
          subtotalCents: summary.subtotalCents,
        })
      }
      return redirect('/order')
    },

    async cartRemove({ db, request, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      let session = get(Session)
      let guestToken =
        typeof session.get('cartToken') === 'string' ? (session.get('cartToken') as string) : null
      let ownerKey = getCartOwnerKey(user, guestToken)
      if (!ownerKey) {
        return Response.json({ ok: true, itemCount: 0, subtotalCents: 0 })
      }

      let formData = get(FormData)
      let productSlug = formData?.get('productSlug')?.toString() ?? ''
      let summary = await removeCartItem(db, ownerKey, productSlug)

      if (wantsJson(request)) {
        return Response.json({
          ok: true,
          itemCount: summary.itemCount,
          subtotalCents: summary.subtotalCents,
        })
      }
      return redirect('/order')
    },
  },
})
