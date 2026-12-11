import { createController } from 'remix/router'
import { Auth } from 'remix/middleware/auth'
import { redirect } from 'remix/response/redirect'

import type { User } from '../../data/schema.ts'
import { routes } from '../../routes.ts'
import {
  createWishlistColumn,
  deleteWishlistColumn,
  getWishlistBoard,
  moveWishlistItem,
  renameWishlistColumn,
  toggleWishlistProduct,
} from '../../utils/cart.ts'
import { WishlistPage } from './wishlist-page.tsx'

function wantsJson(request: Request): boolean {
  return (request.headers.get('Accept') ?? '').includes('application/json')
}

export default createController(routes.wishlist, {
  actions: {
    async index({ db, request, render, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      let board = user
        ? await getWishlistBoard(db, user.id)
        : { lists: [], savedSlugs: new Set<string>() }

      let columns = board.lists.map((list) => ({
        id: list.id,
        name: list.name,
        isDefault: list.is_default === 1,
        items: list.items.map((item) => ({
          id: item.id,
          listId: item.list_id,
          productSlug: item.product_slug,
          categorySlug: item.category_slug,
          subcategorySlug: item.subcategory_slug,
          name: item.name,
          priceCents: item.price_cents,
          imageKey: item.image_key,
        })),
      }))

      if (wantsJson(request)) {
        return Response.json({ columns }, { headers: { 'Cache-Control': 'no-store' } })
      }

      return render(<WishlistPage user={user} columns={columns} />, {
        headers: { 'Cache-Control': 'private, no-cache' },
      })
    },

    async toggle({ db, request, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      if (!user) {
        return wantsJson(request)
          ? Response.json({ ok: false, error: 'Sign in required' }, { status: 401 })
          : redirect('/wishlist')
      }

      let formData = get(FormData)
      let productSlug = formData?.get('productSlug')?.toString() ?? ''
      let result = await toggleWishlistProduct(db, user.id, productSlug)
      if (!result) {
        return wantsJson(request)
          ? Response.json({ ok: false, error: 'Product not found' }, { status: 404 })
          : redirect('/wishlist')
      }

      if (wantsJson(request)) {
        return Response.json({ ok: true, saved: result.saved })
      }
      return redirect(request.headers.get('Referer') || '/wishlist')
    },

    async move({ db, request, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      if (!user) {
        return Response.json({ ok: false, error: 'Sign in required' }, { status: 401 })
      }

      let formData = get(FormData)
      let itemId = Number(formData?.get('itemId'))
      let targetListId = Number(formData?.get('targetListId'))
      let rawPos = formData?.get('position')?.toString()
      let position = rawPos !== undefined && rawPos !== '' ? Number(rawPos) : undefined

      let ok =
        Number.isInteger(itemId) && Number.isInteger(targetListId)
          ? await moveWishlistItem(db, user.id, itemId, targetListId, position)
          : false

      return wantsJson(request) ? Response.json({ ok }) : redirect('/wishlist')
    },

    async createList({ db, request, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      if (!user) {
        return Response.json({ ok: false, error: 'Sign in required' }, { status: 401 })
      }

      let formData = get(FormData)
      let name = formData?.get('name')?.toString() ?? ''
      let list = await createWishlistColumn(db, user.id, name)
      if (!list) {
        return wantsJson(request)
          ? Response.json({ ok: false, error: 'List name required' }, { status: 400 })
          : redirect('/wishlist')
      }

      return wantsJson(request)
        ? Response.json({ ok: true, list: { id: list.id, name: list.name } })
        : redirect('/wishlist')
    },

    async renameList({ db, request, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      if (!user) {
        return Response.json({ ok: false, error: 'Sign in required' }, { status: 401 })
      }

      let formData = get(FormData)
      let listId = Number(formData?.get('listId'))
      let name = formData?.get('name')?.toString() ?? ''
      let ok = Number.isInteger(listId)
        ? await renameWishlistColumn(db, user.id, listId, name)
        : false

      return wantsJson(request) ? Response.json({ ok }) : redirect('/wishlist')
    },

    async deleteList({ db, params, request, get }) {
      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      if (!user) {
        return Response.json({ ok: false, error: 'Sign in required' }, { status: 401 })
      }

      let listId = Number(params.listId)
      let ok = Number.isInteger(listId) ? await deleteWishlistColumn(db, user.id, listId) : false
      return wantsJson(request) ? Response.json({ ok }) : redirect('/wishlist')
    },
  },
})
