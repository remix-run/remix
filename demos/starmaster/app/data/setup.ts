import * as fs from 'node:fs'
import * as path from 'node:path'

import { db, loadAppMigrations, sqlite } from '../db.ts'
import { hashPassword } from '../utils/password-hash.ts'
import { telemetry } from '../utils/telemetry.ts'
import { COLLECTION_INDEX, TOTAL_PRODUCTS } from './catalog-index.ts'
import { invalidateCatalogCache } from './catalog.ts'
import { analyticsCounters, users, wishlistLists } from './schema.ts'

let initialized: Promise<void> | undefined
let flushTimer: ReturnType<typeof setInterval> | undefined

const FEATURED_ANATOMY_PRODUCTS: ReadonlyArray<{
  slug: string
  name: string
  description: string
  price: number
}> = [
  {
    slug: 'acrylic-mini-canvas-set-1',
    name: 'Acrylic Mini Canvas Set',
    description: 'A collection of 8 mini canvases ideal for acrylic artists.',
    price: 17.2,
  },
  {
    slug: 'beach-trip-first-aid-kit-1',
    name: 'Beach Trip First Aid Kit',
    description:
      'Tailored for beach outings, featuring sunburn relief, jellyfish sting treatment, and more.',
    price: 24.95,
  },
  {
    slug: 'brother-se600-sewing-and-embroidery-machine-1',
    name: 'Brother SE600 Sewing and Embroidery Machine',
    description:
      'A versatile machine that offers both sewing and embroidery functions with a 4x4 embroidery field.',
    price: 389.0,
  },
  {
    slug: 'digital-color-theory-app-1',
    name: 'Digital Color Theory App',
    description:
      'An app for mobile devices that offers digital color mixing, color palettes, and theory interactive lessons.',
    price: 12.99,
  },
  {
    slug: 'earth-textures-yarn-1',
    name: 'Earth Textures Yarn',
    description: 'Textured yarn options designed for environmentally friendly fiber craft.',
    price: 14.5,
  },
  {
    slug: 'faux-leather-corner-cabinet-1',
    name: 'Faux Leather Corner Cabinet',
    description: 'Compact corner studio cabinet wrapped in durable stitched faux leather.',
    price: 148.0,
  },
  {
    slug: 'fire-retardant-fiberboard-1',
    name: 'Fire-Retardant Fiberboard',
    description: 'Dense studio backing panel rated for workshop and display framing applications.',
    price: 31.4,
  },
  {
    slug: 'frosted-gold-pearl-beads-1',
    name: 'Frosted Gold Pearl Beads',
    description: 'Satin-finish glass pearl strand with uniform 6mm bore for fine detailing.',
    price: 9.8,
  },
  {
    slug: 'glazed-ceramic-pebbles-1',
    name: 'Glazed Ceramic Pebbles',
    description: 'Kiln-fired porcelain accent tiles with high-gloss celadon and ochre glaze.',
    price: 18.6,
  },
  {
    slug: 'hybrid-hardbound-sketchbook-1',
    name: 'Hybrid Hardbound Sketchbook',
    description: 'Lay-flat 160gsm archival paper suited for ink wash, graphite, and light gouache.',
    price: 21.5,
  },
  {
    slug: 'rustic-vintage-ladder-rack-1',
    name: 'Rustic Vintage Ladder Rack',
    description:
      'A vintage-style ladder rack made of iron, perfect for hanging towels or blankets.',
    price: 64.0,
  },
  {
    slug: 'seasonal-patterns-slip-stamp-1',
    name: 'Seasonal Patterns Slip Stamp',
    description: 'Stamps that reflect the beauty of each season’s themes and colors.',
    price: 15.9,
  },
  {
    slug: 'stay-humble-hustle-hard-mouse-pad-1',
    name: 'Stay Humble Hustle Hard Mouse Pad',
    description: 'A stitched-edge desk pad printed with archival pigment ink on neoprene.',
    price: 13.4,
  },
  {
    slug: 'suede-ink-refill-forest-green-1',
    name: 'Suede Ink Refill - Forest Green',
    description: 'This deep green ink is ideal for nature-inspired designs on suede.',
    price: 11.25,
  },
  {
    slug: 'travel-carrying-case-1',
    name: 'Travel Carrying Case',
    description:
      'A lightweight carrying case with compartments for your portable SSD and accessories, perfect for travel.',
    price: 28.9,
  },
  {
    slug: 'turquoise-tide-metallic-ink-1',
    name: 'Turquoise Tide Metallic Ink',
    description: 'Bright turquoise with a metallic sheen, adding a splash of color to any project.',
    price: 16.8,
  },
  {
    slug: 'white-matboard-for-photo-frames-1',
    name: 'White Matboard for Photo Frames',
    description:
      'Specifically designed for photo framing, ensuring your images are highlighted beautifully.',
    price: 19.2,
  },
  {
    slug: 'wood-grain-plastic-base-1',
    name: 'Wood Grain Plastic Base',
    description: 'A colored plastic base that features a wood grain design for a rustic appeal.',
    price: 12.4,
  },
  {
    slug: 'kuretake-metallic-brush-pen-set-1',
    name: 'Kuretake Zig Metallic Brush Pen Set',
    description: 'Smooth water-based metallic pigment brush pens for lettering and illustration.',
    price: 22.8,
  },
  {
    slug: 'pottery-sponge-tools-set-1',
    name: 'Pottery Sponge Tools Set',
    description: 'High-density shaping sponges and trimming ribs for wheel-thrown ceramics.',
    price: 16.4,
  },
  {
    slug: 'botticelli-canvas-panels-1',
    name: 'Botticelli Canvas Panels',
    description: 'Triple-primed cotton duck canvas panels mounted on archival studio board.',
    price: 26.5,
  },
  {
    slug: 'canvas-zipper-tool-bag-1',
    name: 'Canvas Zipper Tool Bag',
    description: 'Heavyweight waxed cotton canvas tool pouch with solid brass zip closure.',
    price: 19.95,
  },
  {
    slug: 'studio-acrylic-palette-knife-set-1',
    name: 'Studio Acrylic Palette Knife Set',
    description: 'Five tempered stainless-steel impasto knives with oiled beech handles.',
    price: 18.4,
  },
  {
    slug: 'archival-graphite-pencil-tin-1',
    name: 'Archival Graphite Pencil Tin',
    description: 'Twelve graded studio graphite pencils from 4H to 6B in a hinged metal tin.',
    price: 15.6,
  },
  {
    slug: 'precision-calligraphy-nib-holder-1',
    name: 'Precision Calligraphy Nib Holder',
    description: 'Balanced turned hardwood oblique pen holder fitted with brass flange.',
    price: 23.0,
  },
]

export function ensureDatabaseReady(): Promise<void> {
  if (!initialized) {
    initialized = initializeDatabase()
  }
  return initialized
}

export async function resetDatabaseForTest(): Promise<void> {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('resetDatabaseForTest() may only be called when NODE_ENV=test')
  }
  let migrationDir = path.join(
    import.meta.dirname,
    '../../db/migrations/20261204000000_create_starmaster_schema',
  )
  sqlite.exec(fs.readFileSync(path.join(migrationDir, 'down.sql'), 'utf8'))
  sqlite.exec(fs.readFileSync(path.join(migrationDir, 'up.sql'), 'utf8'))
  ensureFtsTable()
  seedFallbackCatalogIfEmpty()
  await seedDefaults()
  invalidateCatalogCache()
}

async function initializeDatabase(): Promise<void> {
  await db.migrate(await loadAppMigrations())
  ensureFtsTable()
  seedFallbackCatalogIfEmpty()
  await seedDefaults()
  hydratePersistedViews()
  startViewFlushTimer()
  invalidateCatalogCache()
}

function ensureFtsTable(): void {
  sqlite.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS products_fts USING fts5(
      name,
      content='products',
      content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
  `)
}

function seedFallbackCatalogIfEmpty(): void {
  let row = sqlite.prepare('SELECT COUNT(*) AS c FROM collections').get() as { c: number }
  if (row.c > 0) return

  sqlite.exec('BEGIN;')
  try {
    let insertCol = sqlite.prepare(
      'INSERT OR REPLACE INTO collections(id, name, slug) VALUES (?, ?, ?)',
    )
    let insertCat = sqlite.prepare(
      'INSERT OR REPLACE INTO categories(slug, name, collection_id, image_url, product_count) VALUES (?, ?, ?, ?, ?)',
    )
    let insertSubcol = sqlite.prepare(
      'INSERT OR REPLACE INTO subcollections(id, name, category_slug) VALUES (?, ?, ?)',
    )
    let insertSubcat = sqlite.prepare(
      'INSERT OR REPLACE INTO subcategories(slug, name, subcollection_id, image_url, product_count) VALUES (?, ?, ?, ?, ?)',
    )
    let insertProd = sqlite.prepare(
      'INSERT OR REPLACE INTO products(slug, name, description, price, subcategory_slug, category_slug, image_url) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )

    let subcolId = 1
    for (let col of COLLECTION_INDEX) {
      insertCol.run(col.index, col.name, col.slug)
      for (let [catSlug, catName, productCount] of col.categories) {
        insertCat.run(catSlug, catName, col.index, `${col.index}-${catSlug}`, productCount)

        if (catSlug === 'anatomy-and-figure-drawing') {
          let booksId = subcolId++
          insertSubcol.run(booksId, 'Anatomy Books', catSlug)
          insertSubcat.run(
            '3d-anatomy-models',
            '3D Anatomy Models',
            booksId,
            '1-3d-anatomy-models',
            FEATURED_ANATOMY_PRODUCTS.length,
          )
          insertSubcat.run(
            'anatomical-illustrations',
            'Anatomical Illustrations',
            booksId,
            '1-anatomical-illustrations',
            12,
          )
          insertSubcat.run(
            'anatomy-for-artists',
            'Anatomy for Artists',
            booksId,
            '1-anatomy-for-artists',
            12,
          )

          let chartsId = subcolId++
          insertSubcol.run(chartsId, 'Anatomy Charts', catSlug)
          insertSubcat.run(
            '3d-anatomy-charts',
            '3D Anatomy Charts',
            chartsId,
            '1-3d-anatomy-charts',
            12,
          )
          insertSubcat.run('anatomy-posters', 'Anatomy Posters', chartsId, '1-anatomy-posters', 12)

          for (let prod of FEATURED_ANATOMY_PRODUCTS) {
            insertProd.run(
              prod.slug,
              prod.name,
              prod.description,
              prod.price,
              '3d-anatomy-models',
              catSlug,
              `1-${prod.slug}`,
            )
          }
        } else {
          let scId = subcolId++
          insertSubcol.run(scId, `${catName} Essentials`, catSlug)
          let subSlug = `${catSlug}-studio-kits`
          insertSubcat.run(subSlug, `Studio ${catName} Kits`, scId, `${col.index}-${subSlug}`, 2)
          insertProd.run(
            `${catSlug}-studio-set-1`,
            `Studio ${catName} Set`,
            `Curated studio-grade ${catName.toLowerCase()} essentials for workshop workflows.`,
            24.5,
            subSlug,
            catSlug,
            `${col.index}-${catSlug}-1`,
          )
        }
      }
    }

    sqlite.exec(`INSERT INTO products_fts(products_fts) VALUES('rebuild');`)
    sqlite
      .prepare(
        `INSERT INTO meta(key, value) VALUES('product_count', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(String(TOTAL_PRODUCTS))
    sqlite
      .prepare(
        `INSERT INTO meta(key, value) VALUES('seeded_at', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run('fallback')
    sqlite.exec('COMMIT;')
  } catch (error) {
    sqlite.exec('ROLLBACK;')
    throw error
  }
}

async function seedDefaults(): Promise<void> {
  let existingDemo = await db.findOne(users, { where: { username: 'demo' } })
  if (!existingDemo) {
    let now = Date.now()
    let user = await db.create(
      users,
      {
        username: 'demo',
        password_hash: await hashPassword('starmaster'),
        created_at: now,
      },
      { returnRow: true },
    )
    await createDefaultWishlistLists(user.id)
  }

  let pageViews = await db.find(analyticsCounters, { key: 'page_views' })
  if (!pageViews) {
    await db.create(analyticsCounters, { key: 'page_views', value: 0 })
  }
}

function hydratePersistedViews(): void {
  try {
    let row = sqlite
      .prepare('SELECT value FROM analytics_counters WHERE key = ?')
      .get('page_views') as { value?: number } | undefined
    if (typeof row?.value === 'number' && row.value > 0) {
      telemetry.setInitialTotalViews(row.value)
    }
  } catch {
    // Ignore if table unavailable
  }
}

function startViewFlushTimer(): void {
  if (process.env.NODE_ENV === 'test' || flushTimer) return
  let lastFlushed = telemetry.getTotalViews()
  flushTimer = setInterval(() => {
    let current = telemetry.getTotalViews()
    if (current === lastFlushed) return
    try {
      sqlite
        .prepare(
          `INSERT INTO analytics_counters(key, value) VALUES('page_views', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(current)
      lastFlushed = current
    } catch {
      // Ignore transient lock errors
    }
  }, 5000)
  flushTimer.unref()
}

export async function createDefaultWishlistLists(userId: number): Promise<void> {
  let now = Date.now()
  let defaults: ReadonlyArray<[string, number]> = [
    ['Wishlist', 1],
    ['Christmas', 0],
    ['New Year', 0],
    ['Birthday', 0],
    ['Anniversary', 0],
  ]
  for (let i = 0; i < defaults.length; i++) {
    let [name, isDefault] = defaults[i]
    await db.create(wishlistLists, {
      user_id: userId,
      name,
      is_default: isDefault,
      position: i,
      created_at: now,
    })
  }
}
