import * as path from 'node:path'
import { createAssetServer, type ScriptEntry } from 'remix/assets'
import { loadConfig } from 'remix/cli'
import { getContext } from 'remix/middleware/async-context'
import { createContextKey, type Middleware } from 'remix/router'

const config = await loadConfig(import.meta.dirname)
if (config.assets === undefined) throw new Error('Missing assets configuration')

const isDevelopment = process.env.NODE_ENV === 'development'
const isProduction = process.env.NODE_ENV === 'production'

export const assetServer = createAssetServer({
  ...config.assets,
  sourceMaps: isDevelopment ? 'external' : undefined,
  minify: isProduction,
  fingerprint: isProduction,
  watch: isDevelopment,
})

const entry = path.resolve(import.meta.dirname, 'actions/public/entry.ts')
const scriptEntryKey = createContextKey<ScriptEntry>()

export function resolveScriptEntry(): Promise<ScriptEntry> {
  return assetServer.getScriptEntry(entry)
}

export function loadScriptEntry(): Middleware<{ key: typeof scriptEntryKey; value: ScriptEntry }> {
  return async (context, next) => {
    context.set(scriptEntryKey, await resolveScriptEntry())
    return next()
  }
}

export function getScriptEntry(): ScriptEntry {
  return getContext().get(scriptEntryKey)
}
