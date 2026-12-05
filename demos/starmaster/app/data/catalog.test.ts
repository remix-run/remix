import * as assert from 'remix/assert'
import { beforeEach, describe, it } from 'remix/test'

import {
  getCatalogStats,
  getCategory,
  getCategorySubcollections,
  getCollection,
  getCollections,
  getProduct,
  getProductsBySubcategory,
  getProductBySlug,
  getSubcategory,
  searchCatalog,
} from './catalog.ts'
import { resetDatabaseForTest } from './setup.ts'

describe('StarMaster SQLite + FTS5 catalog', () => {
  beforeEach(async () => {
    await resetDatabaseForTest()
  })

  it('exposes exact collection, category, and 1,008,768 SKU totals from SQLite', () => {
    let collections = getCollections()
    let stats = getCatalogStats()
    assert.equal(collections.length, 19)
    assert.equal(stats.totalCollections, 19)
    assert.equal(stats.totalCategories, 549)
    assert.equal(stats.totalProducts, 1_008_768)
  })

  it('resolves collections, categories, subcategories, products, and up to 24 related products', () => {
    let col = getCollection('art-books-and-educational-materials')
    assert.ok(col)
    assert.equal(col.name, 'Art Books and Educational Materials')

    let cat = getCategory('anatomy-and-figure-drawing')
    assert.ok(cat)
    assert.equal(cat.productCount, 2042)

    let sections = getCategorySubcollections(cat)
    assert.ok(sections.length >= 2)
    assert.equal(sections[0].name, 'Anatomy Books')

    let sub = getSubcategory('anatomy-and-figure-drawing', '3d-anatomy-models')
    assert.ok(sub)

    let products = getProductsBySubcategory(sub)
    assert.ok(products.length >= 24)
    assert.equal(products[0].slug, 'acrylic-mini-canvas-set-1')
    assert.equal(products[0].priceCents, 1720)

    let found = getProduct(
      'anatomy-and-figure-drawing',
      '3d-anatomy-models',
      'acrylic-mini-canvas-set-1',
    )
    assert.ok(found)
    assert.equal(found.product.name, 'Acrylic Mini Canvas Set')
    assert.equal(found.related.length, 24)
    assert.equal(getProductBySlug('acrylic-mini-canvas-set-1')?.name, 'Acrylic Mini Canvas Set')
  })

  it('searches products via SQLite FTS5 and 2-char prefix with zero duplicate results', () => {
    let canvasResults = searchCatalog('canvas', 10)
    assert.ok(canvasResults.length > 0)
    assert.ok(canvasResults.every((r) => r.kind === 'product'))

    let multiWord = searchCatalog('acrylic mini', 10)
    assert.equal(multiWord.length, 1)
    assert.equal(multiWord[0].title, 'Acrylic Mini Canvas Set')

    let prefix = searchCatalog('ac', 10)
    assert.ok(prefix.length > 0)
    assert.ok(prefix.every((r) => r.title.toLowerCase().startsWith('ac')))

    let brush = searchCatalog('brush', 10)
    assert.ok(brush.some((r) => r.title.toLowerCase().includes('brush')))

    let pottery = searchCatalog('pottery', 10)
    assert.ok(pottery.some((r) => r.title.toLowerCase().includes('pottery')))

    let empty = searchCatalog('zzzznonexistent999', 10)
    assert.equal(empty.length, 0)
  })
})
