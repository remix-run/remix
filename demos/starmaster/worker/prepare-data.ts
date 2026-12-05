import * as fs from 'node:fs'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'

const DEMO_ROOT = path.resolve(import.meta.dirname, '..')
const DB_PATH = path.join(DEMO_ROOT, 'db/starmaster.sqlite')
const D1_DIR = path.join(DEMO_ROOT, 'tmp/d1')
const ORIGINALS_DIR = path.join(DEMO_ROOT, 'tmp/originals')
const IMG_48_DIR = path.join(DEMO_ROOT, 'dist/client/img/48')
const IMG_256_DIR = path.join(DEMO_ROOT, 'dist/client/img/256')

function sqlEscape(value: unknown): string {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '0'
  return `'${String(value).replace(/'/g, "''")}'`
}

function log(msg: string): void {
  console.log(`[prepare] ${msg}`)
}

async function exportD1Sql(db: DatabaseSync): Promise<void> {
  fs.mkdirSync(D1_DIR, { recursive: true })

  // 00-schema.sql: exact tables (no BEGIN/COMMIT for D1 bulk import)
  let migrationSql = fs.readFileSync(
    path.join(DEMO_ROOT, 'db/migrations/20261204000000_create_starmaster_schema/up.sql'),
    'utf8',
  )
  fs.writeFileSync(path.join(D1_DIR, '00-schema.sql'), migrationSql)

  // 01-taxonomy.sql: collections, categories, subcollections, subcategories, image_sources, meta, demo user + default wishlist lists
  let taxOut = fs.createWriteStream(path.join(D1_DIR, '01-taxonomy.sql'))

  let writeBatched = (
    table: string,
    cols: string[],
    rows: Array<Record<string, unknown>>,
    batchSize = 40,
  ) => {
    for (let i = 0; i < rows.length; i += batchSize) {
      let chunk = rows.slice(i, i + batchSize)
      let values = chunk
        .map((row) => `(${cols.map((c) => sqlEscape(row[c])).join(',')})`)
        .join(',\n')
      taxOut.write(`INSERT OR REPLACE INTO ${table}(${cols.join(',')}) VALUES\n${values};\n`)
    }
  }

  let collections = db.prepare('SELECT id, name, slug FROM collections').all() as Array<
    Record<string, unknown>
  >
  let categories = db
    .prepare('SELECT slug, name, collection_id, image_url, product_count FROM categories')
    .all() as Array<Record<string, unknown>>
  let subcollections = db
    .prepare('SELECT id, name, category_slug FROM subcollections')
    .all() as Array<Record<string, unknown>>
  let subcategories = db
    .prepare('SELECT slug, name, subcollection_id, image_url, product_count FROM subcategories')
    .all() as Array<Record<string, unknown>>
  let imageSources = db.prepare('SELECT key, url FROM image_sources').all() as Array<
    Record<string, unknown>
  >
  let metaRows = db.prepare('SELECT key, value FROM meta').all() as Array<Record<string, unknown>>
  let demoUser = db
    .prepare('SELECT id, username, password_hash, created_at FROM users WHERE username = ?')
    .get('demo') as Record<string, unknown> | undefined
  let demoLists = demoUser
    ? (db
        .prepare(
          'SELECT id, user_id, name, is_default, position, created_at FROM wishlist_lists WHERE user_id = ?',
        )
        .all(demoUser.id as number) as Array<Record<string, unknown>>)
    : []

  writeBatched('collections', ['id', 'name', 'slug'], collections)
  writeBatched(
    'categories',
    ['slug', 'name', 'collection_id', 'image_url', 'product_count'],
    categories,
  )
  writeBatched('subcollections', ['id', 'name', 'category_slug'], subcollections)
  writeBatched(
    'subcategories',
    ['slug', 'name', 'subcollection_id', 'image_url', 'product_count'],
    subcategories,
  )
  writeBatched('image_sources', ['key', 'url'], imageSources)
  writeBatched('meta', ['key', 'value'], metaRows)
  if (demoUser) {
    writeBatched('users', ['id', 'username', 'password_hash', 'created_at'], [demoUser])
    writeBatched(
      'wishlist_lists',
      ['id', 'user_id', 'name', 'is_default', 'position', 'created_at'],
      demoLists,
    )
  }
  taxOut.write(`INSERT OR IGNORE INTO analytics_counters(key, value) VALUES ('page_views', 0);\n`)
  await new Promise<void>((resolve, reject) => {
    taxOut.end()
    taxOut.on('finish', resolve)
    taxOut.on('error', reject)
  })
  log(
    `wrote 01-taxonomy.sql (${collections.length} cols, ${categories.length} cats, ${subcollections.length} subcols, ${subcategories.length} subcats, ${imageSources.length} images)`,
  )

  // 02-products-XX.sql: split 1,008,768 products into ~25k-row files (~5.5 MB each) for reliable D1 upload
  let chunkRows = 25_000
  let batchSize = 25
  let totalProducts = (db.prepare('SELECT COUNT(*) AS c FROM products').get() as { c: number }).c
  let stmt = db.prepare(
    'SELECT slug, name, description, price, subcategory_slug, category_slug, image_url FROM products ORDER BY rowid LIMIT ? OFFSET ?',
  )

  let fileIndex = 1
  for (let offset = 0; offset < totalProducts; offset += chunkRows) {
    let rows = stmt.all(chunkRows, offset) as Array<Record<string, unknown>>
    let filename = `02-products-${String(fileIndex).padStart(2, '0')}.sql`
    let out = fs.createWriteStream(path.join(D1_DIR, filename))
    for (let i = 0; i < rows.length; i += batchSize) {
      let batch = rows.slice(i, i + batchSize)
      let values = batch
        .map(
          (r) =>
            `(${sqlEscape(r.slug)},${sqlEscape(r.name)},${sqlEscape(r.description)},${sqlEscape(r.price)},${sqlEscape(r.subcategory_slug)},${sqlEscape(r.category_slug)},${sqlEscape(r.image_url)})`,
        )
        .join(',\n')
      out.write(
        `INSERT OR REPLACE INTO products(slug,name,description,price,subcategory_slug,category_slug,image_url) VALUES\n${values};\n`,
      )
    }
    await new Promise<void>((resolve, reject) => {
      out.end()
      out.on('finish', resolve)
      out.on('error', reject)
    })
    fileIndex++
  }
  log(
    `wrote ${fileIndex - 1} product SQL chunk files covering ${totalProducts.toLocaleString()} rows`,
  )

  // 03-fts.sql: FTS5 virtual table + rebuild over all 1,008,768 products
  fs.writeFileSync(
    path.join(D1_DIR, '03-fts.sql'),
    `DROP TABLE IF EXISTS products_fts;
CREATE VIRTUAL TABLE products_fts USING fts5(
  name,
  content='products',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);
INSERT INTO products_fts(products_fts) VALUES('rebuild');
`,
  )
  log('wrote 03-fts.sql')
}

async function prepareStaticWebpImages(db: DatabaseSync): Promise<void> {
  fs.mkdirSync(ORIGINALS_DIR, { recursive: true })
  fs.mkdirSync(IMG_48_DIR, { recursive: true })
  fs.mkdirSync(IMG_256_DIR, { recursive: true })

  let sources = db.prepare('SELECT key, url FROM image_sources').all() as Array<{
    key: string
    url: string
  }>
  log(`preparing 48x48 and 256x256 WebPs for ${sources.length} unique catalog images...`)

  let cursor = 0
  let completed = 0
  let failures = 0
  let concurrency = 32

  let worker = async () => {
    while (cursor < sources.length) {
      let item = sources[cursor++]
      if (!item) break
      let p48 = path.join(IMG_48_DIR, item.key)
      let p256 = path.join(IMG_256_DIR, item.key)
      if (fs.existsSync(p48) && fs.existsSync(p256)) {
        completed++
        continue
      }

      try {
        let origPath = path.join(ORIGINALS_DIR, item.key)
        let buf: Buffer
        if (fs.existsSync(origPath) && fs.statSync(origPath).size > 0) {
          buf = await fs.promises.readFile(origPath)
        } else {
          let res = await fetch(item.url, { signal: AbortSignal.timeout(10_000) })
          if (!res.ok) {
            failures++
            continue
          }
          buf = Buffer.from(await res.arrayBuffer())
          await fs.promises.writeFile(origPath, buf)
        }

        let [w48, w256] = await Promise.all([
          sharp(buf).resize(48, 48, { fit: 'cover' }).webp({ quality: 65 }).toBuffer(),
          sharp(buf).resize(256, 256, { fit: 'cover' }).webp({ quality: 80 }).toBuffer(),
        ])
        await Promise.all([fs.promises.writeFile(p48, w48), fs.promises.writeFile(p256, w256)])
        completed++
        if (completed % 500 === 0) {
          log(`images ready: ${completed}/${sources.length} (${failures} failed)`)
        }
      } catch {
        failures++
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  log(`images complete: ${completed}/${sources.length} ready (${failures} failed)`)
}

const db = new DatabaseSync(DB_PATH, { readOnly: true })
await exportD1Sql(db)
await prepareStaticWebpImages(db)
db.close()
