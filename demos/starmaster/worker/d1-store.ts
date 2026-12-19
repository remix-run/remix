import type {
  CatalogStats,
  CategorySummary,
  CollectionInfo,
  ProductInfo,
  SearchResult,
  SubcategoryInfo,
  SubcollectionSection,
} from '../app/data/catalog-types.ts'
import type { User } from '../app/data/schema.ts'
import type { CartViewItem } from '../app/actions/order/public/cart-controls.tsx'
import type { OrderHistoryView } from '../app/actions/order-history/public/order-history-live.tsx'
import type { WishlistBoardColumn } from '../app/actions/wishlist/public/wishlist-board.tsx'
import { telemetry } from '../app/utils/telemetry.ts'

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>
  run(): Promise<{ success: boolean; meta: { last_row_id?: number; changes?: number } }>
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement
}

export interface RequestTiming {
  queries: number
  dbMs: number
}

class BoundedLru<K, V> {
  #map = new Map<K, V>()
  #max: number
  constructor(max: number) {
    this.#max = max
  }
  get(key: K): V | undefined {
    let val = this.#map.get(key)
    if (val === undefined) return undefined
    this.#map.delete(key)
    this.#map.set(key, val)
    return val
  }
  set(key: K, value: V): void {
    if (this.#map.has(key)) this.#map.delete(key)
    else if (this.#map.size >= this.#max) {
      let oldest = this.#map.keys().next().value
      if (oldest !== undefined) this.#map.delete(oldest)
    }
    this.#map.set(key, value)
  }
}

interface TaxonomySnapshot {
  loadedAt: number
  totalProducts: number
  collections: CollectionInfo[]
  collectionBySlug: Map<string, CollectionInfo>
  categoryBySlug: Map<string, CategorySummary>
}

let taxonomyCache: TaxonomySnapshot | null = null
const categoryTreeCache = new Map<string, SubcollectionSection[]>()
const subcategoryCache = new BoundedLru<string, SubcategoryInfo>(10_000)
const productCache = new BoundedLru<string, ProductInfo>(10_000)
const searchCache = new BoundedLru<string, SearchResult[]>(2_000)

const TAXONOMY_TTL_MS = 60_000
const RELATED_LIMIT = 24

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

async function timed<T>(timing: RequestTiming, fn: () => Promise<T>): Promise<T> {
  let start = performance.now()
  try {
    return await fn()
  } finally {
    let ms = performance.now() - start
    timing.queries++
    timing.dbMs += ms
    telemetry.recordLatency('db', ms)
  }
}

export async function getTaxonomy(
  db: D1Database,
  timing: RequestTiming,
): Promise<TaxonomySnapshot> {
  let now = Date.now()
  if (taxonomyCache && now - taxonomyCache.loadedAt < TAXONOMY_TTL_MS) {
    return taxonomyCache
  }

  let [metaRow, colRes, catRes] = await Promise.all([
    timed(timing, () =>
      db.prepare("SELECT value FROM meta WHERE key = 'product_count'").first<{ value: string }>(),
    ),
    timed(timing, () =>
      db
        .prepare('SELECT id, name, slug FROM collections ORDER BY name ASC')
        .all<{ id: number; name: string; slug: string }>(),
    ),
    timed(timing, () =>
      db
        .prepare(
          'SELECT slug, name, collection_id, image_url, product_count FROM categories ORDER BY name ASC',
        )
        .all<{
          slug: string
          name: string
          collection_id: number
          image_url: string | null
          product_count: number
        }>(),
    ),
  ])

  let catsByCol = new Map<number, typeof catRes.results>()
  for (let row of catRes.results) {
    let list = catsByCol.get(row.collection_id)
    if (!list) {
      list = []
      catsByCol.set(row.collection_id, list)
    }
    list.push(row)
  }

  let collections: CollectionInfo[] = []
  let collectionBySlug = new Map<string, CollectionInfo>()
  let categoryBySlug = new Map<string, CategorySummary>()
  let summed = 0

  for (let i = 0; i < colRes.results.length; i++) {
    let col = colRes.results[i]
    let categories: CategorySummary[] = (catsByCol.get(col.id) ?? []).map((cat) => {
      summed += cat.product_count
      let summary: CategorySummary = {
        slug: cat.slug,
        name: cat.name,
        collectionId: col.id,
        collectionSlug: col.slug,
        collectionName: col.name,
        collectionIndex: i + 1,
        productCount: cat.product_count,
        imageKey: cat.image_url || `${i + 1}-${cat.slug}`,
      }
      categoryBySlug.set(cat.slug, summary)
      return summary
    })

    let info: CollectionInfo = {
      id: col.id,
      index: i + 1,
      slug: col.slug,
      name: col.name,
      categories,
    }
    collections.push(info)
    collectionBySlug.set(col.slug, info)
  }

  let totalProducts = metaRow?.value ? Number.parseInt(metaRow.value, 10) : summed
  if (!Number.isFinite(totalProducts) || totalProducts <= 0) totalProducts = summed

  taxonomyCache = {
    loadedAt: now,
    totalProducts,
    collections,
    collectionBySlug,
    categoryBySlug,
  }
  return taxonomyCache
}

export function getStatsFromTaxonomy(snap: TaxonomySnapshot): CatalogStats {
  return {
    totalProducts: snap.totalProducts,
    totalCollections: snap.collections.length,
    totalCategories: snap.categoryBySlug.size,
  }
}

export async function getCategoryTreeD1(
  db: D1Database,
  timing: RequestTiming,
  category: CategorySummary,
): Promise<SubcollectionSection[]> {
  let cached = categoryTreeCache.get(category.slug)
  if (cached) return cached

  let [subcolRes, subcatRes] = await Promise.all([
    timed(timing, () =>
      db
        .prepare('SELECT id, name FROM subcollections WHERE category_slug = ? ORDER BY name ASC')
        .bind(category.slug)
        .all<{ id: number; name: string }>(),
    ),
    timed(timing, () =>
      db
        .prepare(
          `SELECT s.slug, s.name, s.subcollection_id, s.image_url, s.product_count
           FROM subcategories s
           INNER JOIN subcollections sc ON sc.id = s.subcollection_id
           WHERE sc.category_slug = ?
           ORDER BY s.name ASC`,
        )
        .bind(category.slug)
        .all<{
          slug: string
          name: string
          subcollection_id: number
          image_url: string | null
          product_count: number
        }>(),
    ),
  ])

  let subsBySubcol = new Map<number, SubcategoryInfo[]>()
  let subcolNameById = new Map<number, string>()
  for (let sc of subcolRes.results) {
    subcolNameById.set(sc.id, sc.name)
    subsBySubcol.set(sc.id, [])
  }

  for (let row of subcatRes.results) {
    let info: SubcategoryInfo = {
      slug: row.slug,
      name: row.name,
      subcollectionId: row.subcollection_id,
      subcollectionName: subcolNameById.get(row.subcollection_id) ?? '',
      categorySlug: category.slug,
      categoryName: category.name,
      collectionSlug: category.collectionSlug,
      collectionName: category.collectionName,
      productCount: row.product_count,
      imageKey: row.image_url || `${category.collectionIndex}-${row.slug}`,
    }
    subcategoryCache.set(info.slug, info)
    subsBySubcol.get(row.subcollection_id)?.push(info)
  }

  let sections: SubcollectionSection[] = subcolRes.results.map((sc) => ({
    id: sc.id,
    name: sc.name,
    subcategories: subsBySubcol.get(sc.id) ?? [],
  }))
  categoryTreeCache.set(category.slug, sections)
  return sections
}

export async function getSubcategoryD1(
  db: D1Database,
  timing: RequestTiming,
  snap: TaxonomySnapshot,
  rawCategorySlug: string,
  rawSubcategorySlug: string,
): Promise<SubcategoryInfo | undefined> {
  let categorySlug = safeDecode(rawCategorySlug)
  let subcategorySlug = safeDecode(rawSubcategorySlug)
  let cached = subcategoryCache.get(subcategorySlug)
  if (cached) return cached

  let row = await timed(timing, () =>
    db
      .prepare(
        `SELECT s.slug, s.name, s.subcollection_id, sc.name AS subcollection_name,
                sc.category_slug, s.image_url, s.product_count
         FROM subcategories s
         INNER JOIN subcollections sc ON sc.id = s.subcollection_id
         WHERE s.slug = ?`,
      )
      .bind(subcategorySlug)
      .first<{
        slug: string
        name: string
        subcollection_id: number
        subcollection_name: string
        category_slug: string
        image_url: string | null
        product_count: number
      }>(),
  )
  if (!row) return undefined

  let category = snap.categoryBySlug.get(row.category_slug) ?? snap.categoryBySlug.get(categorySlug)
  if (!category) return undefined

  let info: SubcategoryInfo = {
    slug: row.slug,
    name: row.name,
    subcollectionId: row.subcollection_id,
    subcollectionName: row.subcollection_name,
    categorySlug: category.slug,
    categoryName: category.name,
    collectionSlug: category.collectionSlug,
    collectionName: category.collectionName,
    productCount: row.product_count,
    imageKey: row.image_url || `${category.collectionIndex}-${row.slug}`,
  }
  subcategoryCache.set(info.slug, info)
  return info
}

interface RawProductRow {
  slug: string
  name: string
  description: string
  price: number
  subcategory_slug: string
  category_slug: string | null
  image_url: string | null
}

function toProductInfo(row: RawProductRow, sub: SubcategoryInfo): ProductInfo {
  return {
    slug: row.slug,
    name: row.name,
    description: row.description,
    priceCents: Math.round(Number(row.price) * 100),
    imageKey: row.image_url || row.slug,
    categorySlug: sub.categorySlug,
    categoryName: sub.categoryName,
    subcategorySlug: sub.slug,
    subcategoryName: sub.name,
    collectionSlug: sub.collectionSlug,
    collectionName: sub.collectionName,
  }
}

export async function getProductsBySubcategoryD1(
  db: D1Database,
  timing: RequestTiming,
  sub: SubcategoryInfo,
): Promise<ProductInfo[]> {
  let res = await timed(timing, () =>
    db
      .prepare(
        `SELECT slug, name, description, price, subcategory_slug, category_slug, image_url
         FROM products WHERE subcategory_slug = ? ORDER BY slug ASC`,
      )
      .bind(sub.slug)
      .all<RawProductRow>(),
  )
  return res.results.map((r) => toProductInfo(r, sub))
}

export async function getProductBySlugD1(
  db: D1Database,
  timing: RequestTiming,
  snap: TaxonomySnapshot,
  rawSlug: string,
): Promise<ProductInfo | undefined> {
  let slug = safeDecode(rawSlug)
  let cached = productCache.get(slug)
  if (cached) return cached

  let row = await timed(timing, () =>
    db
      .prepare(
        `SELECT slug, name, description, price, subcategory_slug, category_slug, image_url
         FROM products WHERE slug = ?`,
      )
      .bind(slug)
      .first<RawProductRow>(),
  )
  if (!row) return undefined

  let sub = await getSubcategoryD1(db, timing, snap, row.category_slug ?? '', row.subcategory_slug)
  if (!sub) return undefined

  let info = toProductInfo(row, sub)
  productCache.set(info.slug, info)
  return info
}

export async function getProductWithRelatedD1(
  db: D1Database,
  timing: RequestTiming,
  snap: TaxonomySnapshot,
  rawCategorySlug: string,
  rawSubcategorySlug: string,
  rawProductSlug: string,
): Promise<{ product: ProductInfo; related: ProductInfo[] } | undefined> {
  let product = await getProductBySlugD1(db, timing, snap, rawProductSlug)
  if (!product) return undefined

  let [sub, relatedRes] = await Promise.all([
    getSubcategoryD1(db, timing, snap, rawCategorySlug, product.subcategorySlug),
    timed(timing, () =>
      db
        .prepare(
          `SELECT slug, name, description, price, subcategory_slug, category_slug, image_url
           FROM products
           WHERE subcategory_slug = ? AND slug != ?
           ORDER BY (slug > ?) DESC, slug ASC
           LIMIT ?`,
        )
        .bind(product.subcategorySlug, product.slug, product.slug, RELATED_LIMIT)
        .all<RawProductRow>(),
    ),
  ])

  let fallbackSub =
    sub ?? (await getSubcategoryD1(db, timing, snap, rawCategorySlug, rawSubcategorySlug))
  let related = fallbackSub ? relatedRes.results.map((r) => toProductInfo(r, fallbackSub)) : []
  return { product, related }
}

export async function searchCatalogD1(
  db: D1Database,
  timing: RequestTiming,
  snap: TaxonomySnapshot,
  rawQuery: string,
  limit = 10,
): Promise<SearchResult[]> {
  let q = rawQuery.trim()
  if (!q) return []

  let key = `${q.toLowerCase()}:${limit}`
  let cached = searchCache.get(key)
  if (cached) return cached

  let rows: Array<{
    slug: string
    name: string
    price: number
    subcategory_slug: string
    category_slug: string | null
    image_url: string | null
  }> = []

  if (q.length <= 2) {
    let res = await timed(timing, () =>
      db
        .prepare(
          `SELECT slug, name, price, subcategory_slug, category_slug, image_url
           FROM products WHERE name LIKE ? COLLATE NOCASE ORDER BY name ASC LIMIT ?`,
        )
        .bind(`${q}%`, limit)
        .all<(typeof rows)[number]>(),
    )
    rows = res.results
  } else {
    let tokens = q
      .split(/\s+/)
      .map((t) => t.replace(/"/g, '').trim())
      .filter(Boolean)
    if (tokens.length > 0) {
      let ftsQuery = tokens.map((t) => `"${t}"*`).join(' ')
      try {
        let res = await timed(timing, () =>
          db
            .prepare(
              `SELECT p.slug, p.name, p.price, p.subcategory_slug, p.category_slug, p.image_url
               FROM products_fts f
               INNER JOIN products p ON p.rowid = f.rowid
               WHERE products_fts MATCH ?
               LIMIT ?`,
            )
            .bind(ftsQuery, limit)
            .all<(typeof rows)[number]>(),
        )
        rows = res.results
      } catch {
        let res = await timed(timing, () =>
          db
            .prepare(
              `SELECT slug, name, price, subcategory_slug, category_slug, image_url
               FROM products WHERE name LIKE ? COLLATE NOCASE ORDER BY name ASC LIMIT ?`,
            )
            .bind(`${q}%`, limit)
            .all<(typeof rows)[number]>(),
        )
        rows = res.results
      }
    }
  }

  let seen = new Set<string>()
  let results: SearchResult[] = []
  for (let row of rows) {
    if (seen.has(row.slug)) continue
    seen.add(row.slug)
    let categorySlug = row.category_slug ?? ''
    let cat = snap.categoryBySlug.get(categorySlug)
    results.push({
      kind: 'product',
      title: row.name,
      subtitle: cat ? cat.name : row.subcategory_slug,
      href: `/products/${encodeURIComponent(categorySlug || 'catalog')}/${encodeURIComponent(row.subcategory_slug)}/${encodeURIComponent(row.slug)}`,
      imageKey: row.image_url || row.slug,
      priceCents: Math.round(Number(row.price) * 100),
    })
  }
  searchCache.set(key, results)
  return results
}

// Web Crypto PBKDF2 password hashing (100% Web Standard, zero Node crypto needed)
function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(str: string): Uint8Array {
  let padded = str.replace(/-/g, '+').replace(/_/g, '/')
  while (padded.length % 4 !== 0) padded += '='
  let binary = atob(padded)
  let out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

async function derivePbkdf2(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  let key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  let bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    key,
    256,
  )
  return new Uint8Array(bits)
}

export async function hashPasswordWeb(password: string): Promise<string> {
  let salt = crypto.getRandomValues(new Uint8Array(16))
  let hash = await derivePbkdf2(password, salt, 100_000)
  return `pbkdf2_sha256$100000$${toBase64Url(salt)}$${toBase64Url(hash)}`
}

export async function verifyPasswordWeb(password: string, encoded: string): Promise<boolean> {
  let [prefix, iterStr, saltStr, hashStr] = encoded.split('$')
  if (prefix !== 'pbkdf2_sha256') return false
  let iterations = Number(iterStr)
  if (!Number.isInteger(iterations) || iterations < 1) return false
  try {
    let salt = fromBase64Url(saltStr)
    let expected = fromBase64Url(hashStr)
    let actual = await derivePbkdf2(password, salt, iterations)
    if (actual.length !== expected.length) return false
    let diff = 0
    for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i]
    return diff === 0
  } catch {
    return false
  }
}

export async function findUserByIdD1(
  db: D1Database,
  timing: RequestTiming,
  id: number,
): Promise<User | null> {
  return timed(timing, () =>
    db
      .prepare('SELECT id, username, password_hash, created_at FROM users WHERE id = ?')
      .bind(id)
      .first<User>(),
  )
}

export async function findUserByUsernameD1(
  db: D1Database,
  timing: RequestTiming,
  username: string,
): Promise<User | null> {
  return timed(timing, () =>
    db
      .prepare('SELECT id, username, password_hash, created_at FROM users WHERE username = ?')
      .bind(username)
      .first<User>(),
  )
}

export async function createUserD1(
  db: D1Database,
  timing: RequestTiming,
  username: string,
  password: string,
): Promise<User> {
  let now = Date.now()
  let hash = await hashPasswordWeb(password)
  let res = await timed(timing, () =>
    db
      .prepare('INSERT INTO users(username, password_hash, created_at) VALUES (?, ?, ?)')
      .bind(username, hash, now)
      .run(),
  )
  let userId = Number(res.meta.last_row_id)
  let defaults: ReadonlyArray<[string, number]> = [
    ['Wishlist', 1],
    ['Christmas', 0],
    ['New Year', 0],
    ['Birthday', 0],
    ['Anniversary', 0],
  ]
  for (let i = 0; i < defaults.length; i++) {
    let [name, isDefault] = defaults[i]
    await timed(timing, () =>
      db
        .prepare(
          'INSERT INTO wishlist_lists(user_id, name, is_default, position, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .bind(userId, name, isDefault, i, now)
        .run(),
    )
  }
  return { id: userId, username, password_hash: hash, created_at: now }
}

export async function getCartD1(
  db: D1Database,
  timing: RequestTiming,
  ownerKey: string | null,
): Promise<{ items: CartViewItem[]; itemCount: number; subtotalCents: number }> {
  if (!ownerKey) return { items: [], itemCount: 0, subtotalCents: 0 }
  let res = await timed(timing, () =>
    db
      .prepare(
        `SELECT product_slug, category_slug, subcategory_slug, name, description, price_cents, image_key, quantity
         FROM cart_items WHERE owner_key = ? ORDER BY id ASC`,
      )
      .bind(ownerKey)
      .all<{
        product_slug: string
        category_slug: string
        subcategory_slug: string
        name: string
        description: string
        price_cents: number
        image_key: string
        quantity: number
      }>(),
  )

  let itemCount = 0
  let subtotalCents = 0
  let items: CartViewItem[] = res.results.map((r) => {
    itemCount += r.quantity
    subtotalCents += r.price_cents * r.quantity
    return {
      productSlug: r.product_slug,
      categorySlug: r.category_slug,
      subcategorySlug: r.subcategory_slug,
      name: r.name,
      description: r.description,
      priceCents: r.price_cents,
      imageKey: r.image_key,
      quantity: r.quantity,
    }
  })
  return { items, itemCount, subtotalCents }
}

export async function addToCartD1(
  db: D1Database,
  timing: RequestTiming,
  snap: TaxonomySnapshot,
  ownerKey: string,
  productSlug: string,
): Promise<{ itemCount: number; subtotalCents: number; addedName: string } | null> {
  let product = await getProductBySlugD1(db, timing, snap, productSlug)
  if (!product) return null
  let now = Date.now()
  let existing = await timed(timing, () =>
    db
      .prepare('SELECT id, quantity FROM cart_items WHERE owner_key = ? AND product_slug = ?')
      .bind(ownerKey, product.slug)
      .first<{ id: number; quantity: number }>(),
  )
  if (existing) {
    await timed(timing, () =>
      db
        .prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE id = ?')
        .bind(Math.min(99, existing.quantity + 1), now, existing.id)
        .run(),
    )
  } else {
    await timed(timing, () =>
      db
        .prepare(
          `INSERT INTO cart_items(owner_key, product_slug, category_slug, subcategory_slug, name, description, price_cents, image_key, quantity, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        )
        .bind(
          ownerKey,
          product.slug,
          product.categorySlug,
          product.subcategorySlug,
          product.name,
          product.description,
          product.priceCents,
          product.imageKey,
          now,
        )
        .run(),
    )
  }
  let summary = await getCartD1(db, timing, ownerKey)
  return {
    itemCount: summary.itemCount,
    subtotalCents: summary.subtotalCents,
    addedName: product.name,
  }
}

export async function updateCartQuantityD1(
  db: D1Database,
  timing: RequestTiming,
  ownerKey: string,
  productSlug: string,
  quantity: number,
): Promise<{ itemCount: number; subtotalCents: number }> {
  if (quantity <= 0) {
    await timed(timing, () =>
      db
        .prepare('DELETE FROM cart_items WHERE owner_key = ? AND product_slug = ?')
        .bind(ownerKey, productSlug)
        .run(),
    )
  } else {
    await timed(timing, () =>
      db
        .prepare(
          'UPDATE cart_items SET quantity = ?, updated_at = ? WHERE owner_key = ? AND product_slug = ?',
        )
        .bind(Math.min(99, quantity), Date.now(), ownerKey, productSlug)
        .run(),
    )
  }
  let summary = await getCartD1(db, timing, ownerKey)
  return { itemCount: summary.itemCount, subtotalCents: summary.subtotalCents }
}

export async function mergeGuestCartD1(
  db: D1Database,
  timing: RequestTiming,
  guestToken: string | null,
  userId: number,
): Promise<void> {
  if (!guestToken) return
  let guestOwner = `guest:${guestToken}`
  let userOwner = `user:${userId}`
  let guestItems = await timed(timing, () =>
    db
      .prepare('SELECT id, product_slug, quantity FROM cart_items WHERE owner_key = ?')
      .bind(guestOwner)
      .all<{ id: number; product_slug: string; quantity: number }>(),
  )
  let now = Date.now()
  for (let item of guestItems.results) {
    let existing = await timed(timing, () =>
      db
        .prepare('SELECT id, quantity FROM cart_items WHERE owner_key = ? AND product_slug = ?')
        .bind(userOwner, item.product_slug)
        .first<{ id: number; quantity: number }>(),
    )
    if (existing) {
      await timed(timing, () =>
        db
          .prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE id = ?')
          .bind(Math.min(99, existing.quantity + item.quantity), now, existing.id)
          .run(),
      )
      await timed(timing, () =>
        db.prepare('DELETE FROM cart_items WHERE id = ?').bind(item.id).run(),
      )
    } else {
      await timed(timing, () =>
        db
          .prepare('UPDATE cart_items SET owner_key = ?, updated_at = ? WHERE id = ?')
          .bind(userOwner, now, item.id)
          .run(),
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

export async function placeOrderD1(
  db: D1Database,
  timing: RequestTiming,
  userId: number,
): Promise<{ id: number; poNumber: string } | null> {
  let ownerKey = `user:${userId}`
  let summary = await getCartD1(db, timing, ownerKey)
  if (summary.items.length === 0) return null

  let poNumber = generatePoNumber()
  let now = Date.now()
  let orderRes = await timed(timing, () =>
    db
      .prepare(
        `INSERT INTO orders(user_id, po_number, total_cents, item_count, status, created_at)
         VALUES (?, ?, ?, ?, 'Confirmed', ?)`,
      )
      .bind(userId, poNumber, summary.subtotalCents, summary.itemCount, now)
      .run(),
  )
  let orderId = Number(orderRes.meta.last_row_id)

  for (let item of summary.items) {
    await timed(timing, () =>
      db
        .prepare(
          `INSERT INTO order_items(order_id, product_slug, category_slug, subcategory_slug, name, image_key, price_cents, quantity)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          orderId,
          item.productSlug,
          item.categorySlug,
          item.subcategorySlug,
          item.name,
          item.imageKey,
          item.priceCents,
          item.quantity,
        )
        .run(),
    )
  }
  await timed(timing, () =>
    db.prepare('DELETE FROM cart_items WHERE owner_key = ?').bind(ownerKey).run(),
  )
  return { id: orderId, poNumber }
}

export async function getOrdersD1(
  db: D1Database,
  timing: RequestTiming,
  userId: number,
  page = 1,
  pageSize = 5,
): Promise<{ orders: OrderHistoryView[]; totalCount: number; page: number; totalPages: number }> {
  let countRow = await timed(timing, () =>
    db
      .prepare('SELECT COUNT(*) AS c FROM orders WHERE user_id = ?')
      .bind(userId)
      .first<{ c: number }>(),
  )
  let totalCount = countRow?.c ?? 0
  let totalPages = Math.max(1, Math.ceil(totalCount / pageSize))
  let safePage = Math.min(Math.max(1, page), totalPages)
  let offset = (safePage - 1) * pageSize

  let orderRes = await timed(timing, () =>
    db
      .prepare(
        `SELECT id, po_number, total_cents, item_count, created_at
         FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      )
      .bind(userId, pageSize, offset)
      .all<{
        id: number
        po_number: string
        total_cents: number
        item_count: number
        created_at: number
      }>(),
  )

  let orders: OrderHistoryView[] = []
  for (let row of orderRes.results) {
    let itemsRes = await timed(timing, () =>
      db
        .prepare(
          `SELECT id, product_slug, category_slug, subcategory_slug, name, image_key, price_cents, quantity
           FROM order_items WHERE order_id = ? ORDER BY id ASC`,
        )
        .bind(row.id)
        .all<{
          id: number
          product_slug: string
          category_slug: string
          subcategory_slug: string
          name: string
          image_key: string
          price_cents: number
          quantity: number
        }>(),
    )
    orders.push({
      id: row.id,
      poNumber: row.po_number,
      totalCents: row.total_cents,
      itemCount: row.item_count,
      createdAt: row.created_at,
      items: itemsRes.results.map((i) => ({
        id: i.id,
        productSlug: i.product_slug,
        categorySlug: i.category_slug,
        subcategorySlug: i.subcategory_slug,
        name: i.name,
        imageKey: i.image_key,
        priceCents: i.price_cents,
        quantity: i.quantity,
      })),
    })
  }
  return { orders, totalCount, page: safePage, totalPages }
}

export async function getWishlistBoardD1(
  db: D1Database,
  timing: RequestTiming,
  userId: number,
): Promise<WishlistBoardColumn[]> {
  let [listsRes, itemsRes] = await Promise.all([
    timed(timing, () =>
      db
        .prepare(
          'SELECT id, name, is_default FROM wishlist_lists WHERE user_id = ? ORDER BY position ASC',
        )
        .bind(userId)
        .all<{ id: number; name: string; is_default: number }>(),
    ),
    timed(timing, () =>
      db
        .prepare(
          `SELECT id, list_id, product_slug, category_slug, subcategory_slug, name, price_cents, image_key
           FROM wishlist_items WHERE user_id = ? ORDER BY position ASC, id ASC`,
        )
        .bind(userId)
        .all<{
          id: number
          list_id: number
          product_slug: string
          category_slug: string
          subcategory_slug: string
          name: string
          price_cents: number
          image_key: string
        }>(),
    ),
  ])

  let byList = new Map<number, WishlistBoardColumn['items']>()
  for (let i of itemsRes.results) {
    let bucket = byList.get(i.list_id)
    if (!bucket) {
      bucket = []
      byList.set(i.list_id, bucket)
    }
    bucket.push({
      id: i.id,
      listId: i.list_id,
      productSlug: i.product_slug,
      categorySlug: i.category_slug,
      subcategorySlug: i.subcategory_slug,
      name: i.name,
      priceCents: i.price_cents,
      imageKey: i.image_key,
    })
  }

  return listsRes.results.map((l) => ({
    id: l.id,
    name: l.name,
    isDefault: l.is_default === 1,
    items: byList.get(l.id) ?? [],
  }))
}

export async function isProductSavedD1(
  db: D1Database,
  timing: RequestTiming,
  userId: number,
  productSlug: string,
): Promise<boolean> {
  let row = await timed(timing, () =>
    db
      .prepare('SELECT id FROM wishlist_items WHERE user_id = ? AND product_slug = ?')
      .bind(userId, productSlug)
      .first<{ id: number }>(),
  )
  return row !== null
}

export async function toggleWishlistD1(
  db: D1Database,
  timing: RequestTiming,
  snap: TaxonomySnapshot,
  userId: number,
  productSlug: string,
): Promise<{ saved: boolean } | null> {
  let product = await getProductBySlugD1(db, timing, snap, productSlug)
  if (!product) return null

  let existing = await timed(timing, () =>
    db
      .prepare('SELECT id FROM wishlist_items WHERE user_id = ? AND product_slug = ?')
      .bind(userId, product.slug)
      .first<{ id: number }>(),
  )
  if (existing) {
    await timed(timing, () =>
      db.prepare('DELETE FROM wishlist_items WHERE id = ?').bind(existing.id).run(),
    )
    return { saved: false }
  }

  let defaultList = await timed(timing, () =>
    db
      .prepare(
        'SELECT id FROM wishlist_lists WHERE user_id = ? ORDER BY is_default DESC, position ASC LIMIT 1',
      )
      .bind(userId)
      .first<{ id: number }>(),
  )
  if (!defaultList) return null

  await timed(timing, () =>
    db
      .prepare(
        `INSERT INTO wishlist_items(user_id, list_id, product_slug, category_slug, subcategory_slug, name, price_cents, image_key, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        userId,
        defaultList.id,
        product.slug,
        product.categorySlug,
        product.subcategorySlug,
        product.name,
        product.priceCents,
        product.imageKey,
        Date.now(),
        Date.now(),
      )
      .run(),
  )
  return { saved: true }
}

export async function moveWishlistItemD1(
  db: D1Database,
  timing: RequestTiming,
  userId: number,
  itemId: number,
  targetListId: number,
  targetPosition?: number,
): Promise<boolean> {
  let [item, list] = await Promise.all([
    timed(timing, () =>
      db
        .prepare('SELECT id FROM wishlist_items WHERE id = ? AND user_id = ?')
        .bind(itemId, userId)
        .first<{ id: number }>(),
    ),
    timed(timing, () =>
      db
        .prepare('SELECT id FROM wishlist_lists WHERE id = ? AND user_id = ?')
        .bind(targetListId, userId)
        .first<{ id: number }>(),
    ),
  ])
  if (!item || !list) return false

  let siblings = await timed(timing, () =>
    db
      .prepare('SELECT id FROM wishlist_items WHERE list_id = ? ORDER BY position ASC, id ASC')
      .bind(targetListId)
      .all<{ id: number }>(),
  )
  let ids = siblings.results.map((r) => r.id).filter((id) => id !== itemId)
  let pos =
    typeof targetPosition === 'number' && Number.isFinite(targetPosition)
      ? Math.max(0, Math.min(ids.length, Math.trunc(targetPosition)))
      : ids.length
  ids.splice(pos, 0, itemId)

  for (let i = 0; i < ids.length; i++) {
    await timed(timing, () =>
      db
        .prepare('UPDATE wishlist_items SET list_id = ?, position = ? WHERE id = ?')
        .bind(targetListId, i, ids[i])
        .run(),
    )
  }
  return true
}

export async function createWishlistColumnD1(
  db: D1Database,
  timing: RequestTiming,
  userId: number,
  rawName: string,
): Promise<{ id: number; name: string } | null> {
  let name = rawName.trim().slice(0, 80)
  if (!name) return null
  let countRow = await timed(timing, () =>
    db
      .prepare('SELECT COUNT(*) AS c FROM wishlist_lists WHERE user_id = ?')
      .bind(userId)
      .first<{ c: number }>(),
  )
  let res = await timed(timing, () =>
    db
      .prepare(
        'INSERT INTO wishlist_lists(user_id, name, is_default, position, created_at) VALUES (?, ?, 0, ?, ?)',
      )
      .bind(userId, name, countRow?.c ?? 0, Date.now())
      .run(),
  )
  return { id: Number(res.meta.last_row_id), name }
}

export async function renameWishlistColumnD1(
  db: D1Database,
  timing: RequestTiming,
  userId: number,
  listId: number,
  rawName: string,
): Promise<boolean> {
  let name = rawName.trim().slice(0, 80)
  if (!name) return false
  let res = await timed(timing, () =>
    db
      .prepare('UPDATE wishlist_lists SET name = ? WHERE id = ? AND user_id = ? AND is_default = 0')
      .bind(name, listId, userId)
      .run(),
  )
  return (res.meta.changes ?? 0) > 0
}

export async function deleteWishlistColumnD1(
  db: D1Database,
  timing: RequestTiming,
  userId: number,
  listId: number,
): Promise<boolean> {
  let lists = await timed(timing, () =>
    db
      .prepare('SELECT id, is_default FROM wishlist_lists WHERE user_id = ? ORDER BY position ASC')
      .bind(userId)
      .all<{ id: number; is_default: number }>(),
  )
  let target = lists.results.find((l) => l.id === listId)
  if (!target || target.is_default === 1 || lists.results.length <= 1) return false

  let defaultList =
    lists.results.find((l) => l.is_default === 1 && l.id !== listId) ??
    lists.results.find((l) => l.id !== listId)
  if (!defaultList) return false

  await timed(timing, () =>
    db
      .prepare('UPDATE wishlist_items SET list_id = ? WHERE list_id = ? AND user_id = ?')
      .bind(defaultList.id, listId, userId)
      .run(),
  )
  await timed(timing, () =>
    db
      .prepare('DELETE FROM wishlist_lists WHERE id = ? AND user_id = ?')
      .bind(listId, userId)
      .run(),
  )
  return true
}

export async function countUsersD1(db: D1Database, timing: RequestTiming): Promise<number> {
  let row = await timed(timing, () =>
    db.prepare('SELECT COUNT(*) AS c FROM users').first<{ c: number }>(),
  )
  return row?.c ?? 0
}
