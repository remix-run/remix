import * as path from 'node:path'

import { createAssetServer, type ScriptEntry } from 'remix/assets'
import { loadConfig } from 'remix/cli'
import { getContext } from 'remix/middleware/async-context'
import { createContextKey, createController, type Middleware } from 'remix/router'

import { routes } from '../../routes.ts'

const config = await loadConfig(import.meta.dirname)
if (config.assets === undefined) throw new Error('Missing assets configuration')

const isDevelopment = process.env.NODE_ENV === 'development'

export const assetServer = createAssetServer({
  ...config.assets,
  sourceMaps: isDevelopment ? 'external' : undefined,
  minify: !isDevelopment,
  fingerprint: !isDevelopment,
  watch: false,
  scripts: {
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'development'),
    },
  },
})

const entry = path.resolve(import.meta.dirname, '../public/entry.ts')
const scriptEntryKey = createContextKey<ScriptEntry>()

export function loadScriptEntry(): Middleware<{ key: typeof scriptEntryKey; value: ScriptEntry }> {
  return async (context, next) => {
    context.set(scriptEntryKey, await assetServer.getScriptEntry(entry))
    return next()
  }
}

export function getScriptEntry(): ScriptEntry {
  return getContext().get(scriptEntryKey)
}

export const assets = createController(routes.assets, {
  actions: {
    index: {
      async handler({ request }) {
        return (await assetServer.fetch(request)) ?? new Response('Not Found', { status: 404 })
      },
    },
  },
})
