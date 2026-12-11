import { AsyncLocalStorage } from 'node:async_hooks'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { loadMigrations } from 'remix/data-table/migrations/node'
import { createSqliteDatabase } from 'remix/data-table/sqlite'

import { telemetry } from './utils/telemetry.ts'

export interface RequestDbTiming {
  queries: number
  dbMs: number
}

const requestDbStorage = new AsyncLocalStorage<RequestDbTiming>()

export function runWithDbTiming<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; timing: RequestDbTiming }> {
  let timing: RequestDbTiming = { queries: 0, dbMs: 0 }
  return requestDbStorage.run(timing, async () => {
    let result = await fn()
    return { result, timing }
  })
}

export function recordDbQuery(durationMs: number): void {
  telemetry.recordLatency('db', durationMs)
  let store = requestDbStorage.getStore()
  if (store) {
    store.queries++
    store.dbMs += durationMs
  }
}

export function timedSync<T>(fn: () => T): T {
  let start = performance.now()
  try {
    return fn()
  } finally {
    recordDbQuery(performance.now() - start)
  }
}

export const databaseFilename =
  process.env.NODE_ENV === 'test'
    ? ':memory:'
    : (process.env.DATABASE_PATH ?? path.join(import.meta.dirname, '../db/starmaster.sqlite'))

if (databaseFilename !== ':memory:') {
  fs.mkdirSync(path.dirname(databaseFilename), { recursive: true })
}

export const sqlite = new DatabaseSync(databaseFilename)

if (databaseFilename !== ':memory:') {
  sqlite.exec('PRAGMA journal_mode = WAL;')
  sqlite.exec('PRAGMA synchronous = NORMAL;')
  sqlite.exec('PRAGMA mmap_size = 268435456;')
}
sqlite.exec('PRAGMA foreign_keys = ON;')
sqlite.exec('PRAGMA temp_store = MEMORY;')

export const db = createSqliteDatabase(sqlite)

export function loadAppMigrations() {
  return loadMigrations(path.join(import.meta.dirname, '../db/migrations'))
}
