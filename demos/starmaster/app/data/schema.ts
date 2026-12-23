import { column as c, table } from 'remix/data-table'
import type { TableRow } from 'remix/data-table'

export const users = table({
  name: 'users',
  columns: {
    id: c.integer(),
    username: c.text(),
    password_hash: c.text(),
    created_at: c.integer(),
  },
})

export type User = TableRow<typeof users>

export const cartItems = table({
  name: 'cart_items',
  columns: {
    id: c.integer(),
    owner_key: c.text(),
    product_slug: c.text(),
    category_slug: c.text(),
    subcategory_slug: c.text(),
    name: c.text(),
    description: c.text(),
    price_cents: c.integer(),
    image_key: c.text(),
    quantity: c.integer(),
    updated_at: c.integer(),
  },
})

export type CartItemRow = TableRow<typeof cartItems>

export const orders = table({
  name: 'orders',
  columns: {
    id: c.integer(),
    user_id: c.integer(),
    po_number: c.text(),
    total_cents: c.integer(),
    item_count: c.integer(),
    status: c.text(),
    created_at: c.integer(),
  },
})

export type OrderRow = TableRow<typeof orders>

export const orderItems = table({
  name: 'order_items',
  columns: {
    id: c.integer(),
    order_id: c.integer(),
    product_slug: c.text(),
    category_slug: c.text(),
    subcategory_slug: c.text(),
    name: c.text(),
    image_key: c.text(),
    price_cents: c.integer(),
    quantity: c.integer(),
  },
})

export type OrderItemRow = TableRow<typeof orderItems>

export const wishlistLists = table({
  name: 'wishlist_lists',
  columns: {
    id: c.integer(),
    user_id: c.integer(),
    name: c.text(),
    is_default: c.integer(),
    position: c.integer(),
    created_at: c.integer(),
  },
})

export type WishlistListRow = TableRow<typeof wishlistLists>

export const wishlistItems = table({
  name: 'wishlist_items',
  columns: {
    id: c.integer(),
    user_id: c.integer(),
    list_id: c.integer(),
    product_slug: c.text(),
    category_slug: c.text(),
    subcategory_slug: c.text(),
    name: c.text(),
    price_cents: c.integer(),
    image_key: c.text(),
    position: c.integer(),
    created_at: c.integer(),
  },
})

export type WishlistItemRow = TableRow<typeof wishlistItems>

export const analyticsCounters = table({
  name: 'analytics_counters',
  columns: {
    key: c.text(),
    value: c.integer(),
  },
  primaryKey: ['key'],
})
