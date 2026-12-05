export interface CollectionInfo {
  id: number
  index: number
  slug: string
  name: string
  categories: CategorySummary[]
}

export interface CategorySummary {
  slug: string
  name: string
  collectionId: number
  collectionSlug: string
  collectionName: string
  collectionIndex: number
  productCount: number
  imageKey: string
}

export interface SubcategoryInfo {
  slug: string
  name: string
  subcollectionId: number
  subcollectionName: string
  categorySlug: string
  categoryName: string
  collectionSlug: string
  collectionName: string
  productCount: number
  imageKey: string
}

export interface SubcollectionSection {
  id: number
  name: string
  subcategories: SubcategoryInfo[]
}

export interface ProductInfo {
  slug: string
  name: string
  description: string
  priceCents: number
  imageKey: string
  categorySlug: string
  categoryName: string
  subcategorySlug: string
  subcategoryName: string
  collectionSlug: string
  collectionName: string
}

export interface SearchResult {
  kind: 'product'
  title: string
  subtitle: string
  href: string
  imageKey: string
  priceCents: number
}

export interface CatalogStats {
  totalProducts: number
  totalCollections: number
  totalCategories: number
}

export function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}
