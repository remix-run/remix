import { getContext } from 'remix/middleware/async-context'
import { createContextKey } from 'remix/router'

import type { CatalogStats, CollectionInfo } from '../data/catalog-types.ts'
import type { User } from '../data/schema.ts'

export interface ShellScriptEntry {
  href: string
  importMap: { imports?: Record<string, string>; scopes?: Record<string, Record<string, string>> }
  preloads?: string[]
}

export interface ShellState {
  user: User | null
  cartCount: number
  ownerKey: string | null
  pathname: string
  tabId: string
  collections: ReadonlyArray<CollectionInfo>
  stats: CatalogStats
}

export const shellStateKey = createContextKey<ShellState>()
export const scriptEntryKey = createContextKey<ShellScriptEntry>()

export function getShellState(): ShellState {
  return getContext().get(shellStateKey)
}

export function getScriptEntry(): ShellScriptEntry {
  return getContext().get(scriptEntryKey)
}
