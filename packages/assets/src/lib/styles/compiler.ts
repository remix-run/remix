import * as os from 'node:os'
import * as path from 'node:path'
import { createAssetServerCompilationError } from '../compilation-error.ts'
import { createFileMatcher } from '../file-matcher.ts'
import { formatFingerprintedPathname } from '../fingerprint.ts'
import type { EmittedAsset } from '../fingerprint.ts'
import { createModuleStore } from '../module-store.ts'
import type { ModuleRecord, ModuleStore } from '../module-store.ts'
import { normalizeFilePath, resolveInputFilePath } from '../paths.ts'
import type { CompiledRoutes } from '../routes.ts'
import type { ResolvedStyleTarget } from '../target.ts'
import { emitResolvedStyle } from './emit.ts'
import type { EmittedStyle } from './emit.ts'
import { resolveServedStyleOrThrow, resolveStyle } from './resolve.ts'
import type { ResolveArgs, ResolvedStyle } from './resolve.ts'
import { transformStyle } from './transform.ts'
import type { TransformArgs, TransformedStyle } from './transform.ts'
import {
  appendTimestampQuery,
  createRealFilePathCache,
  getCacheKey,
  getCompiledAssetByteSize,
  getEmittedAssetForRequest,
  getNotModifiedResult,
  isFresh,
  mapWithConcurrency,
} from '../compiler-utils.ts'

type StyleRecord = ModuleRecord<TransformedStyle, ResolvedStyle, EmittedStyle>
type StyleStore = ModuleStore<TransformedStyle, ResolvedStyle, EmittedStyle>
type ResolvedStyleGraphEntry = {
  invalidationVersion: number
  resolvedStyle: ResolvedStyle
}
type ResolvedStyleGraph = ReadonlyMap<string, ResolvedStyleGraphEntry>

type StyleCompileResult = {
  code: EmittedAsset
  fingerprint: string | null
  sourceMap: EmittedAsset | null
}

type StyleGetResult =
  | {
      style: StyleCompileResult
      type: 'style'
    }
  | {
      etag: string
      type: 'not-modified'
    }

type StyleGetOptions = {
  ifNoneMatch: string | null
  isSourceMapRequest: boolean
  requestedFingerprint: string | null
}

type StyleCompilerOptions = {
  fingerprintAssets: boolean
  getServedFileUrl?(
    identityPath: string,
    options: {
      transform: readonly string[] | null
    },
  ): Promise<string>
  isAllowed(absolutePath: string): boolean
  isServedFilePath(filePath: string): boolean
  minify: boolean
  onRootAccessed?: (identityPath: string) => void
  onWatchDirectoriesChange?: (delta: { add: string[]; remove: string[] }) => void
  onWatchFilesChange?: (delta: { add: string[]; remove: string[] }) => void
  rootDir: string
  routes: CompiledRoutes
  sourceMapSourcePaths: 'absolute' | 'url'
  sourceMaps?: 'external' | 'inline'
  targets?: ResolvedStyleTarget
  watchIgnore?: readonly string[]
  watchMode: boolean
}

type StyleCompiler = {
  getHref(filePath: string): Promise<string>
  getImporters(identityPath: string): ReadonlySet<string>
  getPreloadLayers(filePath: string | readonly string[]): Promise<string[][]>
  getRootTrackedFiles(rootIdentityPath: string): string[]
  getStyle(filePath: string, options: StyleGetOptions): Promise<StyleGetResult>
  warmStyle(filePath: string): Promise<string>
  classifyHmrFileEvent(
    filePath: string,
    event: 'add' | 'change' | 'unlink',
  ): Promise<StyleHmrUpdate[]>
  invalidateFileEvent(filePath: string, event: 'add' | 'change' | 'unlink'): void
}

export type StyleHmrUpdate = {
  filePath: string
  path: string
  timestamp: number
}

const preloadConcurrency = Math.max(1, Math.min(8, os.availableParallelism() - 1))
const styleExtension = '.css'
const maxStyleEmittedBytes = 64 * 1024 * 1024

export function createStyleCompiler(options: StyleCompilerOptions): StyleCompiler {
  let resolvedOptions = {
    ...options,
    watchIgnoreMatchers: (options.watchIgnore ?? []).map((pattern) =>
      createFileMatcher(pattern, options.rootDir),
    ),
  }
  let realPathCache = createRealFilePathCache()
  let styleStore: StyleStore = createModuleStore<TransformedStyle, ResolvedStyle, EmittedStyle>({
    getDependencies(resolvedStyle) {
      return resolvedStyle.deps
    },
    getEmittedByteSize: getCompiledAssetByteSize,
    maxEmittedBytes: maxStyleEmittedBytes,
    onWatchDirectoriesChange: options.onWatchDirectoriesChange,
    onWatchFilesChange: options.onWatchFilesChange,
    retainIntermediate: resolvedOptions.watchMode,
  })
  let resolveInFlightByCacheKey = new Map<string, Promise<ResolvedStyle>>()
  let emitInFlightByCacheKey = new Map<string, Promise<EmittedStyle>>()
  let resolveArgs: ResolveArgs = {
    isAllowed: resolvedOptions.isAllowed,
    isServedFilePath: resolvedOptions.isServedFilePath,
    isWatchIgnored,
    resolveActualPath: realPathCache.resolve,
    routes: resolvedOptions.routes,
  }
  let transformArgs: TransformArgs = {
    isWatchIgnored,
    minify: resolvedOptions.minify,
    routes: resolvedOptions.routes,
    sourceMapSourcePaths: resolvedOptions.sourceMapSourcePaths,
    sourceMaps: resolvedOptions.sourceMaps ?? null,
    targets: resolvedOptions.targets ?? null,
  }

  return {
    async getHref(filePath) {
      let resolvedStyle = resolveServedStyleOrThrow(
        resolveInputFilePath(resolvedOptions.rootDir, filePath),
        resolveArgs,
      )
      try {
        let graph = await resolveStyleGraph(resolvedStyle.identityPath)
        return getServedUrlFromGraph(resolvedStyle.identityPath, graph)
      } finally {
        resolvedOptions.onRootAccessed?.(resolvedStyle.identityPath)
      }
    },

    async getPreloadLayers(filePath) {
      let resolvedEntries: string[] = []
      let seen = new Set<string>()

      for (let resolvedStyle of (Array.isArray(filePath) ? filePath : [filePath]).map((nextPath) =>
        resolveServedStyleOrThrow(
          resolveInputFilePath(resolvedOptions.rootDir, nextPath),
          resolveArgs,
        ),
      )) {
        if (seen.has(resolvedStyle.identityPath)) continue
        seen.add(resolvedStyle.identityPath)
        resolvedEntries.push(resolvedStyle.identityPath)
      }

      try {
        let visited = new Set(resolvedEntries)
        let queue = [...resolvedEntries]
        let layers: string[][] = []
        let graph = await resolveStyleGraph(resolvedEntries)

        while (queue.length > 0) {
          let frontier = queue
          queue = []

          for (let identityPath of frontier) {
            let graphEntry = graph.get(identityPath)
            if (!graphEntry) throw new Error(`Missing resolved style ${identityPath}`)
            for (let dep of graphEntry.resolvedStyle.deps) {
              if (visited.has(dep)) continue
              visited.add(dep)
              queue.push(dep)
            }
          }

          let layer = await mapWithConcurrency(frontier, preloadConcurrency, (identityPath) =>
            getServedUrlFromGraph(identityPath, graph),
          )
          layers.push(layer)
        }

        return layers
      } finally {
        for (let identityPath of resolvedEntries) {
          resolvedOptions.onRootAccessed?.(identityPath)
        }
      }
    },

    async getStyle(filePath, getOptions) {
      let resolvedStyle = resolveServedStyleOrThrow(
        resolveInputFilePath(resolvedOptions.rootDir, filePath),
        resolveArgs,
      )
      try {
        let record = styleStore.get(resolvedStyle.identityPath)
        let fresh = getFreshEmittedStyle(record)
        if (fresh) {
          let notModified = getNotModifiedResult(
            getEmittedAssetForRequest(fresh, getOptions.isSourceMapRequest),
            getOptions,
          )
          if (notModified) return notModified
        }

        let emitted = await getOrCreateEmittedStyle(record)
        return {
          style: toStyleCompileResult(emitted),
          type: 'style',
        }
      } finally {
        resolvedOptions.onRootAccessed?.(resolvedStyle.identityPath)
      }
    },

    getImporters(identityPath) {
      return styleStore.getImporters(identityPath)
    },

    getRootTrackedFiles(rootIdentityPath) {
      let trackedFiles = new Set<string>([rootIdentityPath])
      let visited = new Set<string>()
      let queue = [rootIdentityPath]

      while (queue.length > 0) {
        let identityPath = queue.pop()
        if (!identityPath || visited.has(identityPath)) continue
        visited.add(identityPath)
        let record = styleStore.get(identityPath)
        for (let trackedFile of record.trackedFiles) {
          trackedFiles.add(trackedFile)
        }
        for (let depPath of record.links.dependencies) {
          if (!visited.has(depPath)) queue.push(depPath)
        }
      }

      return [...trackedFiles]
    },

    async warmStyle(filePath) {
      let resolvedStyle = resolveServedStyleOrThrow(
        resolveInputFilePath(resolvedOptions.rootDir, filePath),
        resolveArgs,
      )
      await resolveStyleGraph(resolvedStyle.identityPath)
      return resolvedStyle.identityPath
    },

    async classifyHmrFileEvent(filePath, event) {
      let normalizedFilePath = normalizeFilePath(filePath)
      if (isWatchIgnored(normalizedFilePath)) return []
      let timestamp = Date.now()
      let updatePathnames = getHmrUpdatePathnames(normalizedFilePath, event, timestamp)

      if (event !== 'change') {
        realPathCache.clear()
      }
      styleStore.invalidateForFileEvent(normalizedFilePath, event)

      return updatePathnames.map((path) => ({
        filePath: normalizedFilePath,
        path,
        timestamp,
      }))
    },

    invalidateFileEvent(filePath, event) {
      let normalizedFilePath = normalizeFilePath(filePath)
      if (isWatchIgnored(normalizedFilePath)) return
      if (event !== 'change') {
        realPathCache.clear()
      }
      styleStore.invalidateForFileEvent(normalizedFilePath, event)
    },
  }

  async function getOrCreateResolvedStyle(record: StyleRecord): Promise<ResolvedStyle> {
    if (record.resolved && styleStore.isResolvedFresh(record)) return record.resolved

    let cacheKey = getCacheKey(record.identityPath, record.invalidationVersion)
    let existing = resolveInFlightByCacheKey.get(cacheKey)
    if (existing) return existing

    let promise = (async () => {
      let startedVersion = record.invalidationVersion
      let transformedStyle = await getOrCreateTransformedStyle(record)
      let resolvedStyleResult = await resolveStyle(record, transformedStyle, resolveArgs)

      if (!resolvedStyleResult.ok) {
        if (isFresh(record, startedVersion)) {
          styleStore.clearResolved(record.identityPath, [resolvedStyleResult.tracking])
        }
        throw resolvedStyleResult.error
      }

      if (isFresh(record, startedVersion)) {
        styleStore.setResolved(record.identityPath, resolvedStyleResult.value, [
          resolvedStyleResult.tracking,
        ])
      }

      return resolvedStyleResult.value
    })()

    resolveInFlightByCacheKey.set(cacheKey, promise)

    try {
      return await promise
    } finally {
      if (resolveInFlightByCacheKey.get(cacheKey) === promise) {
        resolveInFlightByCacheKey.delete(cacheKey)
      }
    }
  }

  async function getOrCreateTransformedStyle(record: StyleRecord): Promise<TransformedStyle> {
    if (record.transformed && styleStore.isTransformedFresh(record)) return record.transformed

    let startedVersion = record.contentVersion
    let transformStyleResult = await transformStyle(record, transformArgs)

    if (!transformStyleResult.ok) {
      if (record.contentVersion === startedVersion) {
        styleStore.clearTransformed(record.identityPath, [transformStyleResult.tracking])
      }
      throw transformStyleResult.error
    }

    if (record.contentVersion === startedVersion) {
      styleStore.setTransformed(record.identityPath, transformStyleResult.value, [
        transformStyleResult.tracking,
      ])
    }

    return transformStyleResult.value
  }

  function getFreshEmittedStyle(record: StyleRecord): EmittedStyle | null {
    if (
      !record.emitted ||
      !styleStore.isEmittedFresh(record) ||
      hasHmrTimestampedDependency(record.resolved)
    ) {
      return null
    }

    styleStore.touchEmitted(record.identityPath)
    return record.emitted
  }

  async function getOrCreateEmittedStyle(record: StyleRecord): Promise<EmittedStyle> {
    let fresh = getFreshEmittedStyle(record)
    if (fresh) return fresh

    let graph = await resolveStyleGraph(record.identityPath)
    return getOrCreateEmittedStyleFromGraph(record, graph)
  }

  async function getOrCreateEmittedStyleFromGraph(
    record: StyleRecord,
    graph: ResolvedStyleGraph,
  ): Promise<EmittedStyle> {
    let graphEntry = graph.get(record.identityPath)
    if (!graphEntry) {
      throw new Error(`Missing resolved style ${record.identityPath}`)
    }

    if (record.invalidationVersion === graphEntry.invalidationVersion) {
      let fresh = getFreshEmittedStyle(record)
      if (fresh) return fresh
    }

    let cacheKey = getCacheKey(record.identityPath, graphEntry.invalidationVersion)
    let existing = emitInFlightByCacheKey.get(cacheKey)
    if (existing) return existing

    let promise = (async () => {
      let emitResolvedStyleResult = await emitResolvedStyle(graphEntry.resolvedStyle, {
        fingerprintAssets: resolvedOptions.fingerprintAssets,
        getServedFileUrl: resolvedOptions.getServedFileUrl,
        getServedUrl(identityPath) {
          return getServedUrlFromGraph(identityPath, graph)
        },
        sourceMaps: resolvedOptions.sourceMaps,
      })

      if (!emitResolvedStyleResult.ok) {
        throw emitResolvedStyleResult.error
      }

      if (isFresh(record, graphEntry.invalidationVersion)) {
        styleStore.setEmitted(record.identityPath, emitResolvedStyleResult.value, null)
        if (!resolvedOptions.watchMode) {
          graphEntry.resolvedStyle.rawCode = ''
          graphEntry.resolvedStyle.sourceMap = null
        }
      }

      return emitResolvedStyleResult.value
    })()

    emitInFlightByCacheKey.set(cacheKey, promise)

    try {
      return await promise
    } finally {
      if (emitInFlightByCacheKey.get(cacheKey) === promise) {
        emitInFlightByCacheKey.delete(cacheKey)
      }
    }
  }

  async function getServedUrlFromGraph(
    identityPath: string,
    graph: ResolvedStyleGraph,
  ): Promise<string> {
    let graphEntry = graph.get(identityPath)
    if (!graphEntry) throw new Error(`Missing resolved style ${identityPath}`)
    let pathname = graphEntry.resolvedStyle.stableUrlPathname

    if (resolvedOptions.fingerprintAssets) {
      let emittedStyle = await getOrCreateEmittedStyleFromGraph(styleStore.get(identityPath), graph)
      pathname = formatFingerprintedPathname(
        graphEntry.resolvedStyle.stableUrlPathname,
        emittedStyle.fingerprint,
      )
    }

    let timestamp = styleStore.getHmrUpdateTimestamp(graphEntry.resolvedStyle.identityPath)
    return timestamp ? appendTimestampQuery(pathname, timestamp) : pathname
  }

  async function resolveStyleGraph(
    rootPath: string | readonly string[],
  ): Promise<ResolvedStyleGraph> {
    let resolvedByPath = new Map<string, ResolvedStyleGraphEntry>()
    let rootPaths = Array.isArray(rootPath) ? rootPath : [rootPath]
    let discovered = new Set(rootPaths)
    let queue = [...rootPaths]

    while (queue.length > 0) {
      let frontier = queue
      queue = []
      let graphEntries = await mapWithConcurrency(
        frontier,
        preloadConcurrency,
        async (identityPath): Promise<ResolvedStyleGraphEntry> => {
          let record = styleStore.get(identityPath)
          let invalidationVersion = record.invalidationVersion
          let resolvedStyle = await getOrCreateResolvedStyle(record)
          return {
            invalidationVersion,
            resolvedStyle,
          }
        },
      )

      for (let [index, identityPath] of frontier.entries()) {
        let graphEntry = graphEntries[index]
        resolvedByPath.set(identityPath, graphEntry)
        for (let depPath of graphEntry.resolvedStyle.deps) {
          if (discovered.has(depPath)) continue
          discovered.add(depPath)
          queue.push(depPath)
        }
      }
    }

    assertNoCircularImports(resolvedByPath, rootPaths)
    return resolvedByPath
  }

  function assertNoCircularImports(graph: ResolvedStyleGraph, rootPaths: readonly string[]): void {
    let visited = new Set<string>()
    let path: string[] = []
    let pathIndexByIdentity = new Map<string, number>()

    function visit(identityPath: string): void {
      let cycleStart = pathIndexByIdentity.get(identityPath)
      if (cycleStart !== undefined) {
        let cycle = [...path.slice(cycleStart), identityPath]
        throw createAssetServerCompilationError(
          `Circular CSS imports are not supported: ${cycle.join(' -> ')}`,
          { code: 'EMIT_FAILED' },
        )
      }
      if (visited.has(identityPath)) return

      let graphEntry = graph.get(identityPath)
      if (!graphEntry) throw new Error(`Missing resolved style ${identityPath}`)
      pathIndexByIdentity.set(identityPath, path.length)
      path.push(identityPath)
      for (let depPath of graphEntry.resolvedStyle.deps) visit(depPath)
      path.pop()
      pathIndexByIdentity.delete(identityPath)
      visited.add(identityPath)
    }

    for (let identityPath of rootPaths) visit(identityPath)
  }

  function getHmrUpdatePathnames(
    filePath: string,
    event: 'add' | 'change' | 'unlink',
    timestamp: number,
  ): string[] {
    if (event === 'unlink' || !isStyleFilePath(filePath)) return []

    let updateIdentityPaths = new Set<string>()

    function visit(identityPath: string): void {
      if (updateIdentityPaths.has(identityPath)) return
      updateIdentityPaths.add(identityPath)
      for (let importerPath of styleStore.getImporters(identityPath)) {
        visit(importerPath)
      }
    }

    if (styleStore.getLastResolved(filePath) || styleStore.getImporters(filePath).size > 0) {
      visit(filePath)
    }
    for (let trackedIdentityPath of styleStore.getTrackedIdentityPaths(filePath)) {
      visit(trackedIdentityPath)
    }

    // Mark update timestamps before invalidating so re-emitted importer stylesheets
    // can rewrite imports to the changed dependency with this HMR timestamp.
    for (let identityPath of updateIdentityPaths) {
      styleStore.setHmrUpdateTimestamp(identityPath, timestamp)
    }

    let pathnames: string[] = []
    for (let identityPath of updateIdentityPaths) {
      if (styleStore.getImporters(identityPath).size > 0) continue
      let pathname =
        styleStore.getLastResolved(identityPath)?.stableUrlPathname ??
        getTrackedStylePathname(identityPath)
      if (pathname) pathnames.push(pathname)
    }

    return dedupeHmrUpdatePathnames(pathnames)
  }

  function getTrackedStylePathname(identityPath: string): string | null {
    if (!isStyleFilePath(identityPath) || !resolvedOptions.isAllowed(identityPath)) return null
    return resolvedOptions.routes.toUrlPathname(identityPath)
  }

  function hasHmrTimestampedDependency(resolvedStyle: ResolvedStyle | undefined): boolean {
    return (
      resolvedOptions.watchMode &&
      resolvedStyle?.deps.some((depPath) => styleStore.getHmrUpdateTimestamp(depPath) != null) ===
        true
    )
  }

  function isWatchIgnored(filePath: string): boolean {
    return resolvedOptions.watchIgnoreMatchers.some((matcher) => matcher(filePath))
  }
}

function dedupeHmrUpdatePathnames(pathnames: string[]): string[] {
  return [...new Set(pathnames)]
}

function toStyleCompileResult(emittedStyle: EmittedStyle): StyleCompileResult {
  return {
    code: emittedStyle.code,
    fingerprint: emittedStyle.fingerprint,
    sourceMap: emittedStyle.sourceMap,
  }
}

export function isStyleFilePath(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === styleExtension
}
