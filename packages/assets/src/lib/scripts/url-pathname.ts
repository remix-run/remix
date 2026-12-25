import * as path from 'node:path'

import {
  createAssetServerCompilationError,
  type AssetServerCompilationError,
} from '../compilation-error.ts'
import { normalizeFilePath } from '../paths.ts'
import type { AssetRouteMatch, CompiledRoutes } from '../routes.ts'
import { supportedScriptExtensions } from './resolve.ts'

const compilableSourceExtensionToUrlExtension = {
  '.ts': '.js',
  '.tsx': '.js',
  '.jsx': '.js',
  '.mts': '.js',
  '.cts': '.js',
} as const satisfies Record<string, '.js'>

const urlJsPathSourceExtensions = ['.ts', '.tsx', '.jsx', '.mts', '.cts'] as const

const relativeScriptImportExtensionRE = /\.(tsx|ts|mts|cts|jsx)(?=$|\?|#)/

export function toCompiledScriptUrlPathname(urlPathname: string): string {
  let lastSlashIndex = urlPathname.lastIndexOf('/')
  let directory = lastSlashIndex >= 0 ? urlPathname.slice(0, lastSlashIndex + 1) : ''
  let basename = lastSlashIndex >= 0 ? urlPathname.slice(lastSlashIndex + 1) : urlPathname
  let extensionIndex = basename.lastIndexOf('.')

  if (extensionIndex <= 0) return urlPathname

  let extension = basename.slice(extensionIndex).toLowerCase()
  let compiledExtension =
    extension in compilableSourceExtensionToUrlExtension
      ? compilableSourceExtensionToUrlExtension[
          extension as keyof typeof compilableSourceExtensionToUrlExtension
        ]
      : null

  if (!compiledExtension || compiledExtension === extension) return urlPathname

  return `${directory}${basename.slice(0, extensionIndex)}${compiledExtension}`
}

export function getScriptStableUrlPathname(
  routes: CompiledRoutes,
  identityPath: string,
): string | null {
  let urlPathname = routes.toUrlPathname(identityPath)
  if (!urlPathname) return null
  return toCompiledScriptUrlPathname(urlPathname)
}

export function rewriteRelativeScriptImportSpecifier(specifier: string): string {
  if (!specifier.startsWith('.') && !specifier.startsWith('/')) return specifier
  return specifier.replace(relativeScriptImportExtensionRE, '.js')
}

export function resolveScriptFilePathFromUrlPathname(
  routes: CompiledRoutes,
  pathname: string,
  resolveActualPath: (filePath: string) => string | null,
): string | null {
  let filePath = routes.resolveUrlPathname(pathname)
  if (!filePath) return null

  let resolvedFilePath = resolveActualPath(filePath)
  if (resolvedFilePath !== null) return resolvedFilePath

  if (!pathname.endsWith('.js')) return null

  let sourcePathname = `${pathname.slice(0, -3)}`
  let candidates: string[] = []

  for (let extension of urlJsPathSourceExtensions) {
    let candidatePath = routes.resolveUrlPathname(`${sourcePathname}${extension}`)
    if (!candidatePath) continue
    if (resolveActualPath(candidatePath) !== null) {
      candidates.push(candidatePath)
    }
  }

  if (candidates.length === 0) return null
  if (candidates.length > 1) {
    return null
  }

  return candidates[0]!
}

export function matchScriptUrlPathname(
  routes: CompiledRoutes,
  pathname: string,
  resolveActualPath: (filePath: string) => string | null,
): AssetRouteMatch | null {
  let routeMatch = routes.matchUrlPathname(pathname)
  if (!routeMatch) return null

  let filePath =
    resolveScriptFilePathFromUrlPathname(routes, pathname, resolveActualPath) ?? routeMatch.filePath

  return {
    ...routeMatch,
    filePath,
    urlPathname: toCompiledScriptUrlPathname(routeMatch.urlPathname),
  }
}

export function assertNoCompiledScriptUrlCollision(
  identityPath: string,
  resolveActualPath: (filePath: string) => string | null,
):
  | {
      ok: true
    }
  | {
      error: AssetServerCompilationError
      ok: false
    } {
  let normalizedIdentityPath = normalizeFilePath(identityPath)
  let extension = path.extname(normalizedIdentityPath).toLowerCase()
  if (!supportedScriptExtensions.includes(extension)) {
    return { ok: true }
  }

  let directory = path.dirname(normalizedIdentityPath)
  let basename = path.basename(normalizedIdentityPath, extension)
  if (basename.includes('.')) {
    return { ok: true }
  }

  let siblingExtensions =
    extension === '.js'
      ? urlJsPathSourceExtensions
      : extension in compilableSourceExtensionToUrlExtension
        ? (['.js'] as const)
        : []

  for (let siblingExtension of siblingExtensions) {
    let siblingPath = path.join(directory, `${basename}${siblingExtension}`)
    if (siblingPath === normalizedIdentityPath) continue

    if (resolveActualPath(siblingPath) !== null) {
      return {
        ok: false,
        error: createAssetServerCompilationError(
          `Multiple browser modules map to the same URL: "${basename}.js". ` +
            `Remove either "${path.basename(normalizedIdentityPath)}" or "${path.basename(siblingPath)}" ` +
            `from ${directory}.`,
          { code: 'SCRIPT_URL_COLLISION' },
        ),
      }
    }
  }

  return { ok: true }
}