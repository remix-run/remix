import { sqlite, timedSync } from '../db.ts'
import type {
  CatalogStats,
  CategorySummary,
  CollectionInfo,
  ProductInfo,
  SearchResult,
  SubcategoryInfo,
  SubcollectionSection,
} from './catalog-types.ts'

export { formatPrice } from './catalog-types.ts'
export type {
  CatalogStats,
  CategorySummary,
  CollectionInfo,
  ProductInfo,
  SearchResult,
  SubcategoryInfo,
  SubcollectionSection,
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
    if (this.#map.has(key)) {
      this.#map.delete(key)
    } else if (this.#map.size >= this.#max) {
      let oldest = this.#map.keys().next().value
      if (oldest !== undefined) this.#map.delete(oldest)
    }
    this.#map.set(key, value)
  }

  clear(): void {
    this.#map.clear()
  }
}

interface CatalogSnapshot {
  seededAt: string
  loadedAt: number
  totalProducts: number
  collections: CollectionInfo[]
  collectionBySlug: Map<string, CollectionInfo>
  categoryBySlug: Map<string, CategorySummary>
}

const REVALIDATE_MS = 5000
const RELATED_PRODUCT_LIMIT = 24

let snapshot: CatalogSnapshot | null = null
const categoryTreeCache = new Map<string, SubcollectionSection[]>()
const subcategoryBySlugCache = new BoundedLru<string, SubcategoryInfo>(50_000)
const productBySlugCache = new BoundedLru<string, ProductInfo>(50_000)
const searchCache = new BoundedLru<string, SearchResult[]>(10_000)

export function invalidateCatalogCache(): void {
  snapshot = null
  categoryTreeCache.clear()
  subcategoryBySlugCache.clear()
  productBySlugCache.clear()
  searchCache.clear()
}

function readMeta(key: string): string | null {
  let row = timedSync(
    () =>
      sqlite.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
        | { value?: string }
        | undefined,
  )
  return row?.value ?? null
}

function loadSnapshot(): CatalogSnapshot {
  let now = Date.now()
  if (snapshot) {
    if (now - snapshot.loadedAt < REVALIDATE_MS) {
      return snapshot
    }
    let currentSeededAt = readMeta('seeded_at') ?? ''
    if (currentSeededAt === snapshot.seededAt) {
      snapshot.loadedAt = now
      return snapshot
    }
    invalidateCatalogCache()
  }

  let seededAt = readMeta('seeded_at') ?? ''
  let metaCount = readMeta('product_count')
  let colRows = timedSync(
    () =>
      sqlite.prepare('SELECT id, name, slug FROM collections ORDER BY name ASC').all() as Array<{
        id: number
        name: string
        slug: string
      }>,
  )
  let catRows = timedSync(
    () =>
      sqlite
        .prepare(
          'SELECT slug, name, collection_id, image_url, product_count FROM categories ORDER BY name ASC',
        )
        .all() as Array<{
        slug: string
        name: string
        collection_id: number
        image_url: string | null
        product_count: number
      }>,
  )

  let catsByColId = new Map<number, typeof catRows>()
  for (let row of catRows) {
    let bucket = catsByColId.get(row.collection_id)
    if (!bucket) {
      bucket = []
      catsByColId.set(row.collection_id, bucket)
    }
    bucket.push(row)
  }

  let collections: CollectionInfo[] = []
  let collectionBySlug = new Map<string, CollectionInfo>()
  let categoryBySlug = new Map<string, CategorySummary>()
  let summedProducts = 0

  for (let i = 0; i < colRows.length; i++) {
    let col = colRows[i]
    let colCats = catsByColId.get(col.id) ?? []
    let categories: CategorySummary[] = colCats.map((cat) => {
      summedProducts += cat.product_count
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

  let totalProducts = metaCount ? Number.parseInt(metaCount, 10) : summedProducts
  if (!Number.isFinite(totalProducts) || totalProducts <= 0) {
    totalProducts = summedProducts
  }

  snapshot = {
    seededAt,
    loadedAt: now,
    totalProducts,
    collections,
    collectionBySlug,
    categoryBySlug,
  }
  return snapshot
}

export function getCatalogStats(): CatalogStats {
  let snap = loadSnapshot()
  return {
    totalProducts: snap.totalProducts,
    totalCollections: snap.collections.length,
    totalCategories: snap.categoryBySlug.size,
  }
}

export function getCollections(): ReadonlyArray<CollectionInfo> {
  return loadSnapshot().collections
}

export function getCollection(rawSlug: string): CollectionInfo | undefined {
  let slug = safeDecode(rawSlug)
  return loadSnapshot().collectionBySlug.get(slug)
}

export function getCategory(rawSlug: string): CategorySummary | undefined {
  let slug = safeDecode(rawSlug)
  return loadSnapshot().categoryBySlug.get(slug)
}

export function getCategorySubcollections(category: CategorySummary): SubcollectionSection[] {
  let cached = categoryTreeCache.get(category.slug)
  if (cached) return cached

  let subcolRows = timedSync(
    () =>
      sqlite
        .prepare('SELECT id, name FROM subcollections WHERE category_slug = ? ORDER BY name ASC')
        .all(category.slug) as Array<{ id: number; name: string }>,
  )

  if (subcolRows.length === 0) {
    categoryTreeCache.set(category.slug, [])
    return []
  }

  let subcatRows = timedSync(
    () =>
      sqlite
        .prepare(
          `SELECT s.slug, s.name, s.subcollection_id, s.image_url, s.product_count
         FROM subcategories s
         INNER JOIN subcollections sc ON sc.id = s.subcollection_id
         WHERE sc.category_slug = ?
         ORDER BY s.name ASC`,
        )
        .all(category.slug) as Array<{
        slug: string
        name: string
        subcollection_id: number
        image_url: string | null
        product_count: number
      }>,
  )

  let subsBySubcol = new Map<number, SubcategoryInfo[]>()
  let subcolNameById = new Map<number, string>()
  for (let sc of subcolRows) {
    subcolNameById.set(sc.id, sc.name)
    subsBySubcol.set(sc.id, [])
  }

  for (let row of subcatRows) {
    let subcollectionName = subcolNameById.get(row.subcollection_id) ?? ''
    let info: SubcategoryInfo = {
      slug: row.slug,
      name: row.name,
      subcollectionId: row.subcollection_id,
      subcollectionName,
      categorySlug: category.slug,
      categoryName: category.name,
      collectionSlug: category.collectionSlug,
      collectionName: category.collectionName,
      productCount: row.product_count,
      imageKey: row.image_url || `${category.collectionIndex}-${row.slug}`,
    }
    subcategoryBySlugCache.set(info.slug, info)
    subsBySubcol.get(row.subcollection_id)?.push(info)
  }

  let sections: SubcollectionSection[] = subcolRows.map((sc) => ({
    id: sc.id,
    name: sc.name,
    subcategories: subsBySubcol.get(sc.id) ?? [],
  }))

  categoryTreeCache.set(category.slug, sections)
  return sections
}

export function getSubcategory(
  rawCategorySlug: string,
  rawSubcategorySlug: string,
): SubcategoryInfo | undefined {
  let categorySlug = safeDecode(rawCategorySlug)
  let subcategorySlug = safeDecode(rawSubcategorySlug)

  let cached = subcategoryBySlugCache.get(subcategorySlug)
  if (cached) return cached

  let row = timedSync(
    () =>
      sqlite
        .prepare(
          `SELECT s.slug, s.name, s.subcollection_id, sc.name AS subcollection_name,
                sc.category_slug, s.image_url, s.product_count
         FROM subcategories s
         INNER JOIN subcollections sc ON sc.id = s.subcollection_id
         WHERE s.slug = ?`,
        )
        .get(subcategorySlug) as
        | {
            slug: string
            name: string
            subcollection_id: number
            subcollection_name: string
            category_slug: string
            image_url: string | null
            product_count: number
          }
        | undefined,
  )
  if (!row) return undefined

  let snap = loadSnapshot()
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
  subcategoryBySlugCache.set(info.slug, info)
  return info
}

function rowToProduct(
  row: {
    slug: string
    name: string
    description: string
    price: number
    subcategory_slug: string
    category_slug: string | null
    image_url: string | null
  },
  sub?: SubcategoryInfo,
): ProductInfo | undefined {
  let resolvedSub = sub ?? getSubcategory(row.category_slug ?? '', row.subcategory_slug)
  if (!resolvedSub) return undefined

  return {
    slug: row.slug,
    name: row.name,
    description: row.description,
    priceCents: Math.round(Number(row.price) * 100),
    imageKey: row.image_url || `${resolvedSub.categorySlug}-${row.slug}`,
    categorySlug: resolvedSub.categorySlug,
    categoryName: resolvedSub.categoryName,
    subcategorySlug: resolvedSub.slug,
    subcategoryName: resolvedSub.name,
    collectionSlug: resolvedSub.collectionSlug,
    collectionName: resolvedSub.collectionName,
  }
}

// Always hits SQLite (matching live StarMaster's caching boundaries)
export function getProductsBySubcategory(sub: SubcategoryInfo): ProductInfo[] {
  let rows = timedSync(
    () =>
      sqlite
        .prepare(
          `SELECT slug, name, description, price, subcategory_slug, category_slug, image_url
         FROM products
         WHERE subcategory_slug = ?
         ORDER BY slug ASC`,
        )
        .all(sub.slug) as Array<{
        slug: string
        name: string
        description: string
        price: number
        subcategory_slug: string
        category_slug: string | null
        image_url: string | null
      }>,
  )

  let products: ProductInfo[] = []
  for (let row of rows) {
    let prod = rowToProduct(row, sub)
    if (prod) products.push(prod)
  }
  return products
}

export function getProductBySlug(rawProductSlug: string): ProductInfo | undefined {
  let slug = safeDecode(rawProductSlug)
  let cached = productBySlugCache.get(slug)
  if (cached) return cached

  let row = timedSync(
    () =>
      sqlite
        .prepare(
          `SELECT slug, name, description, price, subcategory_slug, category_slug, image_url
         FROM products
         WHERE slug = ?`,
        )
        .get(slug) as
        | {
            slug: string
            name: string
            description: string
            price: number
            subcategory_slug: string
            category_slug: string | null
            image_url: string | null
          }
        | undefined,
  )
  if (!row) return undefined

  let product = rowToProduct(row)
  if (product) {
    productBySlugCache.set(product.slug, product)
  }
  return product
}

export function getProduct(
  rawCategorySlug: string,
  rawSubcategorySlug: string,
  rawProductSlug: string,
): { product: ProductInfo; related: ProductInfo[] } | undefined {
  let product = getProductBySlug(rawProductSlug)
  if (!product) return undefined

  let sub =
    getSubcategory(rawCategorySlug, product.subcategorySlug) ??
    getSubcategory(rawCategorySlug, rawSubcategorySlug)

  // Always queries SQLite for up to 24 related products (matching live StarMaster)
  let relatedRows = timedSync(
    () =>
      sqlite
        .prepare(
          `SELECT slug, name, description, price, subcategory_slug, category_slug, image_url
         FROM products
         WHERE subcategory_slug = ? AND slug != ?
         ORDER BY (slug > ?) DESC, slug ASC
         LIMIT ?`,
        )
        .all(product.subcategorySlug, product.slug, product.slug, RELATED_PRODUCT_LIMIT) as Array<{
        slug: string
        name: string
        description: string
        price: number
        subcategory_slug: string
        category_slug: string | null
        image_url: string | null
      }>,
  )

  let related: ProductInfo[] = []
  for (let row of relatedRows) {
    let item = rowToProduct(row, sub)
    if (item) related.push(item)
  }
  return { product, related }
}

function buildFtsQuery(raw: string): string | null {
  let tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter((t) => t.length > 0)
  if (tokens.length === 0) return null
  return tokens.map((t) => `"${t}"*`).join(' ')
}

export function searchCatalog(rawQuery: string, limit = 10): SearchResult[] {
  let q = rawQuery.trim()
  if (!q) return []

  let cacheKey = `${q.toLowerCase()}:${limit}`
  let cached = searchCache.get(cacheKey)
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
    rows = timedSync(
      () =>
        sqlite
          .prepare(
            `SELECT slug, name, price, subcategory_slug, category_slug, image_url
           FROM products
           WHERE name LIKE ? COLLATE NOCASE
           ORDER BY name ASC
           LIMIT ?`,
          )
          .all(`${q}%`, limit) as typeof rows,
    )
  } else {
    let ftsQuery = buildFtsQuery(q)
    if (ftsQuery) {
      try {
        rows = timedSync(
          () =>
            sqlite
              .prepare(
                `SELECT p.slug, p.name, p.price, p.subcategory_slug, p.category_slug, p.image_url
               FROM products_fts f
               INNER JOIN products p ON p.rowid = f.rowid
               WHERE products_fts MATCH ?
               LIMIT ?`,
              )
              .all(ftsQuery, limit) as typeof rows,
        )
      } catch {
        rows = timedSync(
          () =>
            sqlite
              .prepare(
                `SELECT slug, name, price, subcategory_slug, category_slug, image_url
               FROM products
               WHERE name LIKE ? COLLATE NOCASE
               ORDER BY name ASC
               LIMIT ?`,
              )
              .all(`${q}%`, limit) as typeof rows,
        )
      }
    }
  }

  let snap = loadSnapshot()
  let seen = new Set<string>()
  let results: SearchResult[] = []

  for (let row of rows) {
    if (seen.has(row.slug)) continue
    seen.add(row.slug)
    let categorySlug = row.category_slug ?? ''
    let category = snap.categoryBySlug.get(categorySlug)
    let href = `/products/${encodeURIComponent(categorySlug || 'catalog')}/${encodeURIComponent(row.subcategory_slug)}/${encodeURIComponent(row.slug)}`
    results.push({
      kind: 'product',
      title: row.name,
      subtitle: category ? category.name : row.subcategory_slug,
      href,
      imageKey: row.image_url || row.slug,
      priceCents: Math.round(Number(row.price) * 100),
    })
  }

  searchCache.set(cacheKey, results)
  return results
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}
