import type { LoadHookContext, LoadFnOutput } from 'node:module'
import { fileURLToPath } from 'node:url'

import { compileRemixBlocks, type CompileOptions } from './compiler.ts'

type ModuleLoadContext = LoadHookContext & { moduleUrl?: string }
type NextModuleLoader = (url: string, context?: Partial<ModuleLoadContext>) => LoadFnOutput
type ModuleLoader = (
  url: string,
  context: ModuleLoadContext,
  nextLoad: NextModuleLoader,
) => LoadFnOutput

/** Options accepted by {@link createAssetsComponentCompilerLoader} and {@link createServerComponentCompilerModuleHooks}. */
export type ComponentCompilerLoaderOptions = Omit<CompileOptions, 'filename' | 'target'>

const textDecoder = new TextDecoder()
const INLINE_SOURCE_MAP_RE =
  /(?:\/\/# sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,[A-Za-z0-9+/=]+|\/\*# sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,[A-Za-z0-9+/=]+ \*\/)\s*$/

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

function fileUrlToFilename(url: string, format: string | null | undefined): string {
  let filePath: string
  try {
    filePath = fileURLToPath(url)
  } catch {
    filePath = new URL(url).pathname
  }
  let normalized = filePath.replaceAll('\\', '/')
  return format === 'module-typescript' ? normalized : normalized.replace(/\.[cm]?[jt]sx?$/, '.js')
}

function transformLoadResult(
  url: string,
  context: ModuleLoadContext,
  result: LoadFnOutput,
  target: 'client' | 'server',
  options: ComponentCompilerLoaderOptions,
): LoadFnOutput {
  if (!url.startsWith('file:')) return result
  if (url.includes('/node_modules/') && !url.includes('/@remix-run/ui/')) return result
  if (
    result.format !== undefined &&
    result.format !== null &&
    result.format !== 'module' &&
    result.format !== 'module-typescript'
  ) {
    return result
  }
  if (result.source === undefined || result.source === null) return result

  let rawSource =
    typeof result.source === 'string' ? result.source : textDecoder.decode(result.source)
  if (!rawSource.includes('remix/component') && !rawSource.includes('@remix-run/component')) {
    return result
  }

  let hadInlineMap = INLINE_SOURCE_MAP_RE.test(rawSource)
  let stripped = hadInlineMap ? rawSource.replace(INLINE_SOURCE_MAP_RE, '') : rawSource
  let filename = fileUrlToFilename(url, result.format)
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
