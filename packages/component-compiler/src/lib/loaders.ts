import { fileURLToPath } from 'node:url'

import { compileRemixBlocks, type CompileOptions } from './compiler.ts'

interface ModuleLoadContext {
  conditions: string[]
  format: string | null | undefined
  importAttributes: Record<string, string | undefined>
  moduleUrl?: string
}

type ModuleFloat16Array = typeof globalThis extends {
  Float16Array: { prototype: infer array }
}
  ? array
  : never

type ModuleTypedArray =
  | Uint8Array
  | Uint8ClampedArray
  | Uint16Array
  | Uint32Array
  | Int8Array
  | Int16Array
  | Int32Array
  | BigUint64Array
  | BigInt64Array
  | ModuleFloat16Array
  | Float32Array
  | Float64Array

type ModuleLoadSource = string | ArrayBuffer | ModuleTypedArray

interface ModuleLoadResult {
  format: string | null | undefined
  shortCircuit?: boolean
  source?: ModuleLoadSource
}

type NextModuleLoader = (url: string, context?: Partial<ModuleLoadContext>) => ModuleLoadResult

type ModuleLoader = (
  url: string,
  context: ModuleLoadContext,
  nextLoad: NextModuleLoader,
) => ModuleLoadResult

export type ComponentCompilerLoaderOptions = Omit<CompileOptions, 'filename' | 'target'>

const INLINE_SOURCE_MAP_RE =
  /(?:\/\/# sourceMappingURL=data:application\/json;base64,[A-Za-z0-9+/=]+|\/\*# sourceMappingURL=data:application\/json;base64,[A-Za-z0-9+/=]+ \*\/)\s*$/

/**
 * Creates a `remix/assets` module loader that compiles browser modules with `compileRemixBlocks`.
 *
 * @param options Optional compiler options forwarded to `compileRemixBlocks`.
 * @returns A synchronous `ModuleLoader` compatible with `remix/assets`.
 */
export function createAssetsComponentCompilerLoader(
  options: ComponentCompilerLoaderOptions = {},
): ModuleLoader {
  return (url, context, nextLoad) =>
    transformLoadResult(url, context, nextLoad(url, context), 'client', options)
}

/**
 * Creates Node `module.registerHooks` hooks that compile server modules for SSR with `compileRemixBlocks`.
 *
 * @param options Optional compiler options forwarded to `compileRemixBlocks`.
 * @returns A Node `registerHooks` object with a synchronous `load` hook.
 */
export function createServerComponentCompilerModuleHooks(
  options: ComponentCompilerLoaderOptions = {},
): { load: ModuleLoader } {
  return {
    load(url, context, nextLoad) {
      return transformLoadResult(url, context, nextLoad(url, context), 'server', options)
    },
  }
}

function transformLoadResult(
  url: string,
  context: ModuleLoadContext,
  result: ModuleLoadResult,
  target: 'client' | 'server',
  options: ComponentCompilerLoaderOptions,
): ModuleLoadResult {
  if (!url.startsWith('file:')) return result
  if (result.format !== undefined && result.format !== null && result.format !== 'module') {
    return result
  }
  if (result.source === undefined || result.source === null) return result

  let rawSource =
    typeof result.source === 'string' ? result.source : new TextDecoder().decode(result.source)
  if (!rawSource.includes('jsx') && !rawSource.includes('component')) return result

  let hadInlineMap = INLINE_SOURCE_MAP_RE.test(rawSource)
  let stripped = hadInlineMap ? rawSource.replace(INLINE_SOURCE_MAP_RE, '') : rawSource
  let filename = fileURLToPath(url).replace(/\.[cm]?[jt]sx?$/, '.js')
  let compiled = compileRemixBlocks(stripped, {
    ...options,
    filename,
    target,
    sourceMap: options.sourceMap ?? hadInlineMap,
  })
  if (!compiled.changed) return result

  let output = compiled.map
    ? `${compiled.code}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(compiled.map)).toString('base64')}`
    : compiled.code

  return {
    ...result,
    format: result.format ?? context.format ?? 'module',
    source: output,
  }
}
