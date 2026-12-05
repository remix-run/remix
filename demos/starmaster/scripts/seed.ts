import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const DEMO_ROOT = path.resolve(import.meta.dirname, '..')
const DATABASE_PATH = process.env.DATABASE_PATH ?? path.join(DEMO_ROOT, 'db/starmaster.sqlite')
const DATA_ZIP_URL =
  process.env.SEED_ZIP_URL ??
  'https://media.githubusercontent.com/media/ethanniser/NextFaster/main/data/data.zip'
const DATA_ZIP_PATH = process.env.SEED_ZIP_PATH ?? path.join(DEMO_ROOT, 'tmp/data.zip')
const PRODUCT_LIMIT = process.env.SEED_PRODUCT_LIMIT
  ? Number.parseInt(process.env.SEED_PRODUCT_LIMIT, 10)
  : Number.POSITIVE_INFINITY

type TableName = 'collections' | 'categories' | 'subcollections' | 'subcategories' | 'products'

const COPY_RE = /^COPY public\.(collections|categories|subcollections|subcategories|products) /

function log(message: string): void {
  console.log(`[seed] ${message}`)
}

function unescapePg(value: string): string | null {
  if (value === '\\N') return null
  return value
    .replace(/\\t/g, '\t')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\\\/g, '\\')
}

function imageKeyFromUrl(url: string): string {
  let hashHex = createHash('sha256').update(url).digest('hex').slice(0, 16)
  let cleanPath = url.split('?')[0] ?? ''
  let ext = path.extname(cleanPath).toLowerCase()
  if (ext !== '.jpg' && ext !== '.jpeg' && ext !== '.png' && ext !== '.webp') {
    ext = '.jpg'
  }
  return `${hashHex}${ext}`
}

async function ensureZipDownloaded(): Promise<void> {
  fs.mkdirSync(path.dirname(DATA_ZIP_PATH), { recursive: true })
  if (fs.existsSync(DATA_ZIP_PATH) && fs.statSync(DATA_ZIP_PATH).size > 1_000_000) {
    log(`using cached zip: ${DATA_ZIP_PATH}`)
    return
  }
  log(`downloading NextFaster dataset (~70 MB) -> ${DATA_ZIP_PATH}`)
  let res = await fetch(DATA_ZIP_URL)
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download ${DATA_ZIP_URL}: ${res.status}`)
  }
  let tmp = `${DATA_ZIP_PATH}.part`
  await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(tmp))
  fs.renameSync(tmp, DATA_ZIP_PATH)
  log(`downloaded ${(fs.statSync(DATA_ZIP_PATH).size / (1024 * 1024)).toFixed(1)} MB`)
}

async function main(): Promise<void> {
  await ensureZipDownloaded()
  fs.mkdirSync(path.dirname(DATABASE_PATH), { recursive: true })

  let db = new DatabaseSync(DATABASE_PATH)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = OFF;
    PRAGMA temp_store = MEMORY;
    PRAGMA foreign_keys = OFF;
    PRAGMA cache_size = -64000;
  `)

  let migrationSql = fs.readFileSync(
    path.join(DEMO_ROOT, 'db/migrations/20261204000000_create_starmaster_schema/up.sql'),
    'utf8',
  )
  db.exec(migrationSql)

  if (process.env.FORCE_RESEED === '1') {
    log('FORCE_RESEED=1 — clearing existing catalog rows')
    db.exec(`
      DELETE FROM products;
      DELETE FROM subcategories;
      DELETE FROM subcollections;
      DELETE FROM categories;
      DELETE FROM collections;
      DELETE FROM image_sources;
    `)
  } else {
    let existing = db.prepare('SELECT COUNT(*) AS c FROM products').get() as { c: number }
    if (existing.c >= 1_000_000) {
      log(
        `catalog already seeded with ${existing.c.toLocaleString()} products (set FORCE_RESEED=1 to re-import)`,
      )
      db.close()
      return
    }
    db.exec(`
      DELETE FROM products;
      DELETE FROM subcategories;
      DELETE FROM subcollections;
      DELETE FROM categories;
      DELETE FROM collections;
      DELETE FROM image_sources;
    `)
  }

  let insertStatements: Record<TableName, ReturnType<DatabaseSync['prepare']>> = {
    collections: db.prepare('INSERT OR REPLACE INTO collections(id, name, slug) VALUES (?, ?, ?)'),
    categories: db.prepare(
      'INSERT OR REPLACE INTO categories(slug, name, collection_id, image_url, product_count) VALUES (?, ?, ?, ?, 0)',
    ),
    subcollections: db.prepare(
      'INSERT OR REPLACE INTO subcollections(id, name, category_slug) VALUES (?, ?, ?)',
    ),
    subcategories: db.prepare(
      'INSERT OR REPLACE INTO subcategories(slug, name, subcollection_id, image_url, product_count) VALUES (?, ?, ?, ?, 0)',
    ),
    products: db.prepare(
      'INSERT OR REPLACE INTO products(slug, name, description, price, subcategory_slug, category_slug, image_url) VALUES (?, ?, ?, ?, ?, NULL, ?)',
    ),
  }
  let upsertImage = db.prepare('INSERT OR IGNORE INTO image_sources(key, url) VALUES (?, ?)')

  let seenImages = new Set<string>()
  let normalizeImage = (rawUrl: string | null): string | null => {
    if (!rawUrl || !rawUrl.startsWith('http')) return rawUrl
    let key = imageKeyFromUrl(rawUrl)
    if (!seenImages.has(key)) {
      seenImages.add(key)
      upsertImage.run(key, rawUrl)
    }
    return key
  }

  let start = performance.now()
  let unzip = spawn('unzip', ['-p', DATA_ZIP_PATH, 'data.sql'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let rl = createInterface({ input: unzip.stdout, crlfDelay: Number.POSITIVE_INFINITY })
  let current: TableName | null = null
  let batchCount = 0
  let counts: Record<TableName, number> = {
    collections: 0,
    categories: 0,
    subcollections: 0,
    subcategories: 0,
    products: 0,
  }

  db.exec('BEGIN;')
  for await (let line of rl) {
    if (!current) {
      let match = line.match(COPY_RE)
      if (match) {
        current = match[1] as TableName
        log(`copy start: ${current}`)
      }
      continue
    }

    if (line === '\\.') {
      log(`copy done: ${current} (${counts[current].toLocaleString()} rows)`)
      current = null
      continue
    }

    let cols = line.split('\t').map(unescapePg)
    if (current === 'collections') {
      insertStatements.collections.run(Number(cols[0]), cols[1], cols[2])
      counts.collections++
    } else if (current === 'categories') {
      let key = normalizeImage(cols[3])
      insertStatements.categories.run(cols[0], cols[1], Number(cols[2]), key)
      counts.categories++
    } else if (current === 'subcollections') {
      insertStatements.subcollections.run(Number(cols[0]), cols[1], cols[2])
      counts.subcollections++
    } else if (current === 'subcategories') {
      let key = normalizeImage(cols[3])
      insertStatements.subcategories.run(cols[0], cols[1], Number(cols[2]), key)
      counts.subcategories++
    } else if (current === 'products') {
      if (counts.products >= PRODUCT_LIMIT) continue
      let subcategorySlug = cols[4]
      if (!subcategorySlug) continue
      let key = normalizeImage(cols[5])
      insertStatements.products.run(
        cols[0],
        cols[1],
        cols[2] ?? '',
        Number(cols[3]),
        subcategorySlug,
        key,
      )
      counts.products++
      if (counts.products % 100_000 === 0) {
        log(`products imported: ${counts.products.toLocaleString()}`)
      }
    }

    batchCount++
    if (batchCount >= 25_000) {
      db.exec('COMMIT; BEGIN;')
      batchCount = 0
    }
  }
  db.exec('COMMIT;')

  log('backfilling category_slug and product counts...')
  db.exec(`
    UPDATE products
    SET category_slug = (
      SELECT sc.category_slug
      FROM subcategories s
      INNER JOIN subcollections sc ON sc.id = s.subcollection_id
      WHERE s.slug = products.subcategory_slug
    );

    UPDATE subcategories
    SET product_count = (
      SELECT COUNT(*) FROM products p WHERE p.subcategory_slug = subcategories.slug
    );

    UPDATE categories
    SET product_count = (
      SELECT COUNT(*) FROM products p WHERE p.category_slug = categories.slug
    );
  `)

  log('building SQLite FTS5 index over all product names...')
  db.exec(`
    DROP TABLE IF EXISTS products_fts;
    CREATE VIRTUAL TABLE products_fts USING fts5(
      name,
      content='products',
      content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
    INSERT INTO products_fts(products_fts) VALUES('rebuild');
  `)

  let totalProducts = (db.prepare('SELECT COUNT(*) AS c FROM products').get() as { c: number }).c
  db.prepare(
    `INSERT INTO meta(key, value) VALUES('product_count', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(String(totalProducts))
  db.prepare(
    `INSERT INTO meta(key, value) VALUES('seeded_at', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(new Date().toISOString())

  db.exec('ANALYZE;')
  db.close()

  let elapsed = ((performance.now() - start) / 1000).toFixed(1)
  log(
    `done in ${elapsed}s — collections=${counts.collections}, categories=${counts.categories}, subcollections=${counts.subcollections}, subcategories=${counts.subcategories}, products=${totalProducts.toLocaleString()}, image_sources=${seenImages.size.toLocaleString()}`,
  )
}

await main()
