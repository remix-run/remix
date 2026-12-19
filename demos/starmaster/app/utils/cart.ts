import type { Database } from 'remix/data-table'
import { and, eq } from 'remix/data-table'

import { getProductBySlug } from '../data/catalog.ts'
import { cartItems, orderItems, orders, wishlistItems, wishlistLists } from '../data/schema.ts'
import type {
  CartItemRow,
  OrderItemRow,
  OrderRow,
  User,
  WishlistItemRow,
  WishlistListRow,
} from '../data/schema.ts'
import { recordDbQuery } from '../db.ts'
import { publishLive } from './live-bus.ts'

export interface CartSummary {
  items: CartItemRow[]
  itemCount: number
  subtotalCents: number
}

export interface WishlistBoardData {
  lists: Array<WishlistListRow & { items: WishlistItemRow[] }>
  savedSlugs: Set<string>
}

export interface OrderWithItems {
  order: OrderRow
  items: OrderItemRow[]
}

export interface PaginatedOrders {
  orders: OrderWithItems[]
  totalCount: number
  page: number
  totalPages: number
}

export function getCartOwnerKey(user: User | null, guestToken: string | null): string | null {
  if (user) return `user:${user.id}`
  if (guestToken) return `guest:${guestToken}`
  return null
}

async function timedDb<T>(fn: () => Promise<T>): Promise<T> {
  let start = performance.now()
  try {
    return await fn()
  } finally {
    recordDbQuery(performance.now() - start)
  }
}

export async function getCartSummary(db: Database, ownerKey: string | null): Promise<CartSummary> {
  if (!ownerKey) {
    return { items: [], itemCount: 0, subtotalCents: 0 }
  }

  let items = await timedDb(() =>
    db.findMany(cartItems, {
      where: { owner_key: ownerKey },
      orderBy: ['id', 'asc'],
    }),
  )

  let itemCount = 0
  let subtotalCents = 0
  for (let item of items) {
    itemCount += item.quantity
    subtotalCents += item.price_cents * item.quantity
  }
  return { items, itemCount, subtotalCents }
}

export async function addToCart(
  db: Database,
  ownerKey: string,
  productSlug: string,
  delta = 1,
): Promise<{ summary: CartSummary; addedName: string } | null> {
  let product = getProductBySlug(productSlug)
  if (!product) return null

  let now = Date.now()
  let existing = await timedDb(() =>
    db.findOne(cartItems, {
      where: and(eq('owner_key', ownerKey), eq('product_slug', product.slug)),
    }),
  )

  if (existing) {
    let nextQty = Math.min(99, existing.quantity + Math.max(1, delta))
    await timedDb(() =>
      db.update(cartItems, existing.id, {
        quantity: nextQty,
        updated_at: now,
      }),
    )
  } else {
    await timedDb(() =>
      db.create(cartItems, {
        owner_key: ownerKey,
        product_slug: product.slug,
        category_slug: product.categorySlug,
        subcategory_slug: product.subcategorySlug,
        name: product.name,
        description: product.description,
        price_cents: product.priceCents,
        image_key: product.imageKey,
        quantity: Math.min(99, Math.max(1, delta)),
        updated_at: now,
      }),
    )
  }

  let summary = await getCartSummary(db, ownerKey)
  publishLive({
    type: 'cart',
    ownerKey,
    itemCount: summary.itemCount,
    subtotalCents: summary.subtotalCents,
  })
  return { summary, addedName: product.name }
}

export async function updateCartItemQuantity(
  db: Database,
  ownerKey: string,
  productSlug: string,
  quantity: number,
): Promise<CartSummary> {
  let existing = await timedDb(() =>
    db.findOne(cartItems, {
      where: and(eq('owner_key', ownerKey), eq('product_slug', productSlug)),
    }),
  )

  if (existing) {
    if (quantity <= 0) {
      await timedDb(() => db.delete(cartItems, existing.id))
    } else {
      await timedDb(() =>
        db.update(cartItems, existing.id, {
          quantity: Math.min(99, quantity),
          updated_at: Date.now(),
        }),
      )
    }
  }

  let summary = await getCartSummary(db, ownerKey)
  publishLive({
    type: 'cart',
    ownerKey,
    itemCount: summary.itemCount,
    subtotalCents: summary.subtotalCents,
  })
  return summary
}

export async function removeCartItem(
  db: Database,
  ownerKey: string,
  productSlug: string,
): Promise<CartSummary> {
  return updateCartItemQuantity(db, ownerKey, productSlug, 0)
}

export async function mergeGuestCartIntoUser(
  db: Database,
  guestToken: string | null,
  userId: number,
): Promise<void> {
  if (!guestToken) return
  let guestOwner = `guest:${guestToken}`
  let userOwner = `user:${userId}`

  let guestItems = await timedDb(() => db.findMany(cartItems, { where: { owner_key: guestOwner } }))
  if (guestItems.length === 0) return

  let now = Date.now()
  for (let item of guestItems) {
    let existing = await timedDb(() =>
      db.findOne(cartItems, {
        where: and(eq('owner_key', userOwner), eq('product_slug', item.product_slug)),
      }),
    )
    if (existing) {
      await timedDb(() =>
        db.update(cartItems, existing.id, {
          quantity: Math.min(99, existing.quantity + item.quantity),
          updated_at: now,
        }),
      )
      await timedDb(() => db.delete(cartItems, item.id))
    } else {
      await timedDb(() =>
        db.update(cartItems, item.id, {
          owner_key: userOwner,
          updated_at: now,
        }),
      )
    }
  }
}

function generatePoNumber(): string {
  let d = new Date()
  let yyyy = d.getUTCFullYear()
  let mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  let dd = String(d.getUTCDate()).padStart(2, '0')
  let alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let bytes = crypto.getRandomValues(new Uint8Array(4))
  let suffix = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
  return `PO-${yyyy}${mm}${dd}-${suffix}`
}

export async function placeOrder(
  db: Database,
  userId: number,
  poNumber = '',
): Promise<OrderRow | null> {
  let ownerKey = `user:${userId}`
  let summary = await getCartSummary(db, ownerKey)
  if (summary.items.length === 0) return null

  let now = Date.now()
  let cleanPo = poNumber.trim().slice(0, 48) || generatePoNumber()
  let order = await timedDb(() =>
    db.create(
      orders,
      {
        user_id: userId,
        po_number: cleanPo,
        total_cents: summary.subtotalCents,
        item_count: summary.itemCount,
        status: 'Confirmed',
        created_at: now,
      },
      { returnRow: true },
    ),
  )

  for (let item of summary.items) {
    await timedDb(() =>
      db.create(orderItems, {
        order_id: order.id,
        product_slug: item.product_slug,
        category_slug: item.category_slug,
        subcategory_slug: item.subcategory_slug,
        name: item.name,
        image_key: item.image_key,
        price_cents: item.price_cents,
        quantity: item.quantity,
      }),
    )
    await timedDb(() => db.delete(cartItems, item.id))
  }

  publishLive({ type: 'cart', ownerKey, itemCount: 0, subtotalCents: 0 })
  publishLive({ type: 'orders', ownerKey, orderId: order.id, poNumber: order.po_number })
  return order
}

export async function getUserOrders(
  db: Database,
  userId: number,
  page = 1,
  pageSize = 5,
): Promise<PaginatedOrders> {
  let totalCount = await timedDb(() => db.count(orders, { where: { user_id: userId } }))
  let totalPages = Math.max(1, Math.ceil(totalCount / pageSize))
  let safePage = Math.min(Math.max(1, page), totalPages)
  let offset = (safePage - 1) * pageSize

  let orderRows = await timedDb(() =>
    db.findMany(orders, {
      where: { user_id: userId },
      orderBy: ['created_at', 'desc'],
      limit: pageSize,
      offset,
    }),
  )

  let results: OrderWithItems[] = []
  for (let order of orderRows) {
    let items = await timedDb(() =>
      db.findMany(orderItems, {
        where: { order_id: order.id },
        orderBy: ['id', 'asc'],
      }),
    )
    results.push({ order, items })
  }
  return { orders: results, totalCount, page: safePage, totalPages }
}

export async function getWishlistBoard(db: Database, userId: number): Promise<WishlistBoardData> {
  let lists = await timedDb(() =>
    db.findMany(wishlistLists, {
      where: { user_id: userId },
      orderBy: ['position', 'asc'],
    }),
  )

  let items = await timedDb(() =>
    db.findMany(wishlistItems, {
      where: { user_id: userId },
      orderBy: [
        ['position', 'asc'],
        ['id', 'asc'],
      ],
    }),
  )

  let itemsByList = new Map<number, WishlistItemRow[]>()
  let savedSlugs = new Set<string>()
  for (let item of items) {
    savedSlugs.add(item.product_slug)
    let bucket = itemsByList.get(item.list_id)
    if (!bucket) {
      bucket = []
      itemsByList.set(item.list_id, bucket)
    }
    bucket.push(item)
  }

  return {
    lists: lists.map((list) => ({
      ...list,
      items: itemsByList.get(list.id) ?? [],
    })),
    savedSlugs,
  }
}

export async function toggleWishlistProduct(
  db: Database,
  userId: number,
  productSlug: string,
  targetListId?: number,
): Promise<{ saved: boolean } | null> {
  let product = getProductBySlug(productSlug)
  if (!product) return null

  let existing = await timedDb(() =>
    db.findOne(wishlistItems, {
      where: and(eq('user_id', userId), eq('product_slug', product.slug)),
    }),
  )
  if (existing) {
    await timedDb(() => db.delete(wishlistItems, existing.id))
    publishLive({ type: 'wishlist', ownerKey: `user:${userId}` })
    return { saved: false }
  }

  let lists = await timedDb(() =>
    db.findMany(wishlistLists, {
      where: { user_id: userId },
      orderBy: ['position', 'asc'],
    }),
  )
  let list =
    lists.find((l) => l.id === targetListId) ?? lists.find((l) => l.is_default === 1) ?? lists[0]
  if (!list) return null

  let currentItems = await timedDb(() =>
    db.findMany(wishlistItems, { where: { list_id: list.id } }),
  )

  await timedDb(() =>
    db.create(wishlistItems, {
      user_id: userId,
      list_id: list.id,
      product_slug: product.slug,
      category_slug: product.categorySlug,
      subcategory_slug: product.subcategorySlug,
      name: product.name,
      price_cents: product.priceCents,
      image_key: product.imageKey,
      position: currentItems.length,
      created_at: Date.now(),
    }),
  )
  publishLive({ type: 'wishlist', ownerKey: `user:${userId}` })
  return { saved: true }
}

export async function moveWishlistItem(
  db: Database,
  userId: number,
  itemId: number,
  targetListId: number,
  targetPosition?: number,
): Promise<boolean> {
  let item = await timedDb(() =>
    db.findOne(wishlistItems, {
      where: and(eq('id', itemId), eq('user_id', userId)),
    }),
  )
  let targetList = await timedDb(() =>
    db.findOne(wishlistLists, {
      where: and(eq('id', targetListId), eq('user_id', userId)),
    }),
  )
  if (!item || !targetList) return false

  let siblings = await timedDb(() =>
    db.findMany(wishlistItems, {
      where: { list_id: targetList.id },
      orderBy: [
        ['position', 'asc'],
        ['id', 'asc'],
      ],
    }),
  )
  let filtered = siblings.filter((s) => s.id !== item.id)
  let insertAt =
    typeof targetPosition === 'number' && Number.isFinite(targetPosition)
      ? Math.max(0, Math.min(filtered.length, Math.trunc(targetPosition)))
      : filtered.length
  filtered.splice(insertAt, 0, { ...item, list_id: targetList.id })

  for (let idx = 0; idx < filtered.length; idx++) {
    let row = filtered[idx]
    if (row.id === item.id || row.position !== idx || row.list_id !== targetList.id) {
      await timedDb(() =>
        db.update(wishlistItems, row.id, {
          list_id: targetList.id,
          position: idx,
        }),
      )
    }
  }

  publishLive({ type: 'wishlist', ownerKey: `user:${userId}` })
  return true
}

export async function createWishlistColumn(
  db: Database,
  userId: number,
  rawName: string,
): Promise<WishlistListRow | null> {
  let name = rawName.trim().slice(0, 80)
  if (!name) return null
  let existing = await timedDb(() => db.findMany(wishlistLists, { where: { user_id: userId } }))
  let created = await timedDb(() =>
    db.create(
      wishlistLists,
      {
        user_id: userId,
        name,
        is_default: 0,
        position: existing.length,
        created_at: Date.now(),
      },
      { returnRow: true },
    ),
  )
  publishLive({ type: 'wishlist', ownerKey: `user:${userId}` })
  return created
}

export async function renameWishlistColumn(
  db: Database,
  userId: number,
  listId: number,
  rawName: string,
): Promise<boolean> {
  let name = rawName.trim().slice(0, 80)
  if (!name) return false
  let target = await timedDb(() =>
    db.findOne(wishlistLists, {
      where: and(eq('id', listId), eq('user_id', userId)),
    }),
  )
  if (!target || target.is_default === 1) return false

  await timedDb(() => db.update(wishlistLists, target.id, { name }))
  publishLive({ type: 'wishlist', ownerKey: `user:${userId}` })
  return true
}

// Non-destructive column delete: moves items back into the protected default Wishlist column!
export async function deleteWishlistColumn(
  db: Database,
  userId: number,
  listId: number,
): Promise<boolean> {
  let lists = await timedDb(() =>
    db.findMany(wishlistLists, { where: { user_id: userId }, orderBy: ['position', 'asc'] }),
  )
  let target = lists.find((l) => l.id === listId)
  if (!target || target.is_default === 1 || lists.length <= 1) return false

  let defaultList =
    lists.find((l) => l.is_default === 1 && l.id !== target.id) ??
    lists.find((l) => l.id !== target.id)
  if (!defaultList) return false

  let itemsToMove = await timedDb(() =>
    db.findMany(wishlistItems, {
      where: { list_id: target.id },
      orderBy: ['position', 'asc'],
    }),
  )
  let existingDefaultItems = await timedDb(() =>
    db.findMany(wishlistItems, { where: { list_id: defaultList.id } }),
  )
  let offset = existingDefaultItems.length

  for (let i = 0; i < itemsToMove.length; i++) {
    await timedDb(() =>
      db.update(wishlistItems, itemsToMove[i].id, {
        list_id: defaultList.id,
        position: offset + i,
      }),
    )
  }

  await timedDb(() => db.delete(wishlistLists, target.id))
  publishLive({ type: 'wishlist', ownerKey: `user:${userId}` })
  return true
}
