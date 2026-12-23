import { createContextKey, type Middleware } from 'remix/router'
import type { Database } from 'remix/data-table'

import { ensureDatabaseReady } from '../data/setup.ts'
import { db } from '../db.ts'

export const databaseContext = createContextKey<Database>()

export function loadDatabase(): Middleware<{
  key: typeof databaseContext
  value: Database
  property: 'db'
}> {
  return async (context, next) => {
    await ensureDatabaseReady()
    context.set(databaseContext, db, { property: 'db' })
    return next()
  }
}
