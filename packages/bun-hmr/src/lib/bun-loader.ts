import { resolveSync } from 'bun'
import type { BunPlugin } from 'bun'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import MagicString from 'magic-string'
import { parseSync, visitorKeys } from 'oxc-parser'
import type { Node, Program } from 'oxc-parser'

import { analyzeBunHmrSource } from './hmr-analysis.ts'
import { getModuleFormat } from './module-format.ts'
import { getBunHmrRuntime } from './runtime.ts'
import { extractInlineSourceMap, installBunSourceMapSupport } from './bun-source-maps.ts'

import type { HmrTransform } from './transforms.ts'

type HotModule = Readonly<Record<string, unknown>> & { readonly [Symbol.toStringTag]: 'Module' }

export function createBunModuleLoader(options: { entry: string; transform?: HmrTransform }): {
  plugin: BunPlugin
  importModule(url: string): Promise<HotModule>
  invalidate(urls: Record<string, number>): Promise<void>
} {
  let namespace = 'remix-bun-hmr'
  let versions = new Map<string, number>()
  let modules = new Map<string, string>()
  let hotIdentifier = '__remixBunHmrMeta'
  let registerSourceMap = installBunSourceMapSupport()
  let packageTypes = new Map<string, 'module' | 'commonjs' | undefined>()
  let managedFiles = new Map<string, boolean>()
  let nativeFiles = new Set<string>()
  let loadedFiles = new Set<string>()
  let resolving = false
  let require = createRequire(options.entry)

  function canonical(specifier: string, importer: string): string {
    if (specifier.startsWith('file:')) return fileURLToPath(specifier)
    let wasResolving = resolving
    resolving = true
    try {
      return resolveSync(specifier, dirname(importer))
    } finally {
      resolving = wasResolving
    }
  }

  function managed(file: string): boolean {
    if (!isAbsolute(file) || !/\.[cm]?[jt]sx?$/.test(file)) return false
    let cached = managedFiles.get(file)
    if (cached !== undefined) return cached
    try {
      let isManaged =
        getModuleFormat(file, readFileSync(file, 'utf8'), getPackageType(dirname(file))) === 'esm'
      managedFiles.set(file, isManaged)
      return isManaged
    } catch (error) {
      reportModuleLoadFailed(file)
      throw error
    }
  }

  function getPackageType(directory: string): 'module' | 'commonjs' | undefined {
    let cached = packageTypes.get(directory)
    if (packageTypes.has(directory)) return cached
    let type: 'module' | 'commonjs' | undefined
    try {
      let pkg: unknown = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
      if (typeof pkg === 'object' && pkg !== null && 'type' in pkg) {
        if (pkg.type === 'module' || pkg.type === 'commonjs') type = pkg.type
      }
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error
      let parent = dirname(directory)
      if (parent !== directory && basename(directory) !== 'node_modules') {
        type = getPackageType(parent)
      }
    }
    packageTypes.set(directory, type)
    return type
  }

  function moduleId(file: string): string {
    loadedFiles.add(file)
    let id = `${file}?t=${versions.get(file) ?? 0}`
    modules.set(id, file)
    return `${namespace}:${id}`
  }

  function importExpression(specifier: string, importer: string): string {
    let file = canonical(specifier, importer)
    let isManaged = managed(file)
    if (isAbsolute(file)) {
      if (!isManaged) reportNativeModule(file)
      reportImport(importer, file)
    }
    if (!isManaged) return isAbsolute(file) ? file : specifier
    return moduleId(file)
  }

  function reportNativeModule(file: string): void {
    nativeFiles.add(file)
    loadedFiles.add(file)
    process.send?.({
      type: 'bun-hmr:child:module-analyzed',
      // A cache hit does not run the module again or report its imports. Eviction does.
      preserveDependencies: require.cache[file]?.loaded === true,
      url: pathToFileURL(file).href,
      filePath: file,
      hmr: { replaceable: false },
    })
  }

  async function transform(file: string, id: string): Promise<string> {
    let original = await readFile(file, 'utf8')
    let result = await options.transform?.(original, { moduleUrl: pathToFileURL(file).href })
    let source = (result?.code ?? original).replace(/^#![^\n]*/, '')
    let transformMap = result?.map ?? extractInlineSourceMap(source)
    let parsed = parseSync(file, source, { sourceType: 'module' })
    if (parsed.errors.length > 0) {
      let syntaxError = new SyntaxError(`${file}: ${parsed.errors[0].message}`)
      if (parsed.errors[0].codeframe) {
        syntaxError.stack = `${parsed.errors[0].codeframe.trimEnd()}\n\nSyntaxError: ${parsed.errors[0].message}`
      }
      throw syntaxError
    }
    let analysis = analyzeBunHmrSource(file, source, { language: 'tsx' })
    let url = pathToFileURL(file).href
    process.send?.({
      type: 'bun-hmr:child:module-analyzed',
      preserveDependencies: false,
      url,
      filePath: file,
      hmr: nativeFiles.has(file)
        ? { replaceable: false }
        : {
            replaceable: true,
            acceptedDeps: [],
            selfAccepting: analysis.selfAccepting,
            usesImportMetaHot: analysis.usesImportMetaHot,
          },
    })
    let accepted = analysis.acceptedDeps.map(
      (dep) => pathToFileURL(canonical(dep.specifier, file)).href,
    )
    if (accepted.length > 0) getBunHmrRuntime()?.reportAcceptedDependencies(url, accepted)
    let edited = new MagicString(source)
    let identifier = hotIdentifier
    while (source.includes(identifier)) identifier += '_'
    walk(parsed.program, (node) => {
      if (node.type === 'MetaProperty' && node.meta.name === 'import') {
        edited.overwrite(node.start, node.end, identifier)
      }
      if (node.type === 'ImportExpression') {
        edited.overwrite(node.start, node.start + 'import'.length, `${identifier}.__import`)
        return
      }
      if (node.type === 'ImportDeclaration' && node.importKind === 'type') return
      if (node.type === 'ExportNamedDeclaration' && node.exportKind === 'type') return
      if (
        node.type === 'ImportDeclaration' ||
        node.type === 'ExportNamedDeclaration' ||
        node.type === 'ExportAllDeclaration'
      ) {
        let value = node.source
        if (value?.type === 'Literal' && typeof value.value === 'string') {
          edited.overwrite(
            value.start,
            value.end,
            JSON.stringify(importExpression(value.value, file)),
          )
        }
      }
    })
    edited.prepend(
      `const ${identifier} = globalThis.__remixBunHmrLoader.createMeta(${JSON.stringify(file)}, import.meta);\n`,
    )
    registerSourceMap(
      id,
      file,
      () => edited.generateMap({ source: file, hires: true }).toString(),
      transformMap,
    )
    return edited.toString()
  }

  Reflect.set(globalThis, '__remixBunHmrLoader', {
    createMeta(file: string, native: ImportMeta) {
      let url = pathToFileURL(file).href
      let resolveDependencyPath = (specifier: string, parent?: string | URL) => {
        if (specifier.startsWith('file:')) return fileURLToPath(specifier)
        let wasResolving = resolving
        resolving = true
        try {
          return resolveSync(specifier, resolveParentDir(parent, file))
        } finally {
          resolving = wasResolving
        }
      }
      let resolveDependency = (specifier: string, parent?: string | URL) => {
        let resolved = resolveDependencyPath(specifier, parent)
        return isAbsolute(resolved) ? pathToFileURL(resolved).href : resolved
      }
      return {
        url,
        path: file,
        file: basename(file),
        filename: file,
        dirname: dirname(file),
        dir: dirname(file),
        env: native.env,
        main: file === options.entry,
        resolve: resolveDependency,
        resolveSync: resolveDependencyPath,
        require: createRequire(file),
        hot: getBunHmrRuntime()?.createHotContext(url, resolveDependency),
        // Resolution and specifier conversion failures must reject the import promise.
        async __import(specifier: unknown, options?: ImportCallOptions) {
          return import(importExpression(`${specifier}`, file), options)
        },
      }
    },
  })
  let plugin: BunPlugin = {
    name: namespace,
    setup(builder) {
      builder.onResolve({ filter: /.*/, namespace: 'file' }, (args) => {
        // Observe native require() descendants without taking over their loading.
        // Our own resolveSync calls also invoke this hook and must not recurse.
        if (resolving || !loadedFiles.has(args.importer)) return
        let file = canonical(args.path, args.importer)
        if (isAbsolute(file)) {
          reportNativeModule(file)
          reportImport(args.importer, file)
        }
      })
      builder.onResolve({ filter: /.*/, namespace }, (args) => ({ path: args.path, namespace }))
      builder.onLoad({ filter: /.*/, namespace }, async (args) => {
        let file = modules.get(args.path)
        if (file === undefined) throw new Error(`Unknown HMR module: ${args.path}`)
        try {
          return {
            contents: await transform(file, `${namespace}:${args.path}`),
            loader: extname(file).endsWith('x') ? 'tsx' : 'ts',
          }
        } catch (error) {
          reportModuleLoadFailed(file)
          throw error
        }
      })
    },
  }
  return {
    plugin,
    async importModule(url) {
      let file = fileURLToPath(url)
      try {
        if (!managed(file)) {
          reportNativeModule(file)
          return await import(url)
        }
        return await import(moduleId(file))
      } catch (error) {
        reportModuleLoadFailed(file)
        throw error
      }
    },
    async invalidate(urls) {
      for (let [url, version] of Object.entries(urls)) {
        let file = fileURLToPath(url)
        versions.set(file, version)
        managedFiles.delete(file)
      }
    },
  }
}

function resolveParentDir(parent: string | URL | undefined, fallbackFile: string): string {
  if (parent === undefined) return dirname(fallbackFile)
  let raw = parent instanceof URL ? parent.href : parent
  let parentPath = raw.startsWith('file:') ? fileURLToPath(raw) : raw
  return /[\\/]$/.test(parentPath) ? parentPath : dirname(parentPath)
}

function reportModuleLoadFailed(file: string): void {
  if (!process.connected) return

  process.send?.({
    type: 'bun-hmr:child:module-load-failed',
    filePath: file,
  })
}

function reportImport(importer: string, dependency: string): void {
  process.send?.({
    type: 'bun-hmr:child:module-imported',
    importerFilePath: importer,
    importerUrl: pathToFileURL(importer).href,
    depFilePath: dependency,
    depUrl: pathToFileURL(dependency).href,
  })
}

function walk(node: Node | Program, visit: (node: Node | Program) => void): void {
  visit(node)
  for (let key of visitorKeys[node.type] ?? []) {
    let value: unknown = Reflect.get(node, key)
    if (Array.isArray(value)) {
      for (let item of value) if (isNode(item)) walk(item, visit)
    } else if (isNode(value)) walk(value, visit)
  }
}

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && 'type' in value
}
