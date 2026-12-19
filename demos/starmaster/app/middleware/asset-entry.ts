import * as path from 'node:path'
import type { ScriptEntry } from 'remix/assets'
import type { Middleware } from 'remix/router'

import { scriptEntryKey } from '../ui/shell-context.ts'
import { assets } from '../utils/assets.ts'

const defaultScriptEntry = path.resolve(import.meta.dirname, '../actions/public/entry.tsx')

let cachedProdEntry: ScriptEntry | undefined

export function loadAssetEntry(
  scriptEntry = defaultScriptEntry,
): Middleware<{ key: typeof scriptEntryKey; value: ScriptEntry }> {
  return async (context, next) => {
    let resolved =
      process.env.NODE_ENV === 'production' && cachedProdEntry
        ? cachedProdEntry
        : await assets.getScriptEntry(scriptEntry)

    if (process.env.NODE_ENV === 'production') {
      cachedProdEntry = resolved
    }

    context.set(scriptEntryKey, resolved)
    return next()
  }
}
