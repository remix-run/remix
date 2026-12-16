import { SourceMapConsumer, SourceMapGenerator } from 'source-map-js/source-map.js'

/** Identifies the original module being transformed, without HMR version identifiers. */
export interface HmrTransformContext {
  /** Absolute file URL of the module, unchanged throughout the transform chain. */
  readonly moduleUrl: string
}

/** Source to pass to the next transform, followed by HMR analysis and Bun's compiler. */
export interface HmrTransformResult {
  /** JavaScript, TypeScript or JSX source with ES module imports and exports. */
  code: string
  /** Source map JSON mapping the returned code to this transform's input. */
  map?: string | null
}

/**
 * Transforms ES module source before HMR analysis. Return nothing to preserve the input.
 * Export this function as the default export of a module listed in `RunOptions.transforms`.
 */
export type HmrTransform = (
  source: string,
  context: HmrTransformContext,
) => HmrTransformResult | void | Promise<HmrTransformResult | void>

export async function loadTransforms(urls: readonly string[]): Promise<HmrTransform[]> {
  let transforms: HmrTransform[] = []
  for (let url of urls) {
    let module: { default?: unknown } = await import(url)
    let transform = module.default
    if (typeof transform !== 'function') {
      throw new TypeError(`HMR transform ${url} must have a default function export`)
    }
    transforms.push(async (source, context) => {
      let result: unknown = await transform(source, context)
      if (result === undefined) return
      if (
        typeof result !== 'object' ||
        result === null ||
        !('code' in result) ||
        typeof result.code !== 'string'
      ) {
        throw new TypeError(`HMR transform ${url} must return { code, map? } or undefined`)
      }
      let map = 'map' in result ? result.map : undefined
      if (map !== undefined && map !== null && typeof map !== 'string') {
        throw new TypeError(`HMR transform ${url} must return { code, map? } or undefined`)
      }
      return { code: result.code, map }
    })
  }
  return transforms
}

export async function transformSource(
  source: string,
  context: HmrTransformContext,
  transforms: readonly HmrTransform[],
): Promise<HmrTransformResult> {
  let code = source
  let map: string | null = null
  for (let transform of transforms) {
    let result = await transform(code, context)
    if (result === undefined) continue
    if (result.map) {
      map = map === null ? result.map : composeSourceMaps(result.map, map, context.moduleUrl)
    } else if (result.code !== code) {
      // A changed source without a map breaks the connection to earlier source locations.
      map = null
    }
    code = result.code
  }
  return { code, map }
}

function composeSourceMaps(next: string, previous: string, url: string): string {
  let nextMap = new SourceMapConsumer(JSON.parse(next))
  let previousMap = new SourceMapConsumer(JSON.parse(previous))
  let output = new SourceMapGenerator({ file: url })

  nextMap.eachMapping((mapping) => {
    let generated = { line: mapping.generatedLine, column: mapping.generatedColumn }
    if (
      mapping.source === null ||
      mapping.originalLine === null ||
      mapping.originalColumn === null
    ) {
      output.addMapping({ generated })
      return
    }
    let original =
      new URL(mapping.source, url).href === url
        ? previousMap.originalPositionFor({
            line: mapping.originalLine,
            column: mapping.originalColumn,
          })
        : {
            source: mapping.source,
            line: mapping.originalLine,
            column: mapping.originalColumn,
            name: mapping.name,
          }

    if (original.source === null || original.line === null || original.column === null) {
      output.addMapping({ generated })
      return
    }
    output.addMapping({
      generated,
      original: { line: original.line, column: original.column },
      source: original.source,
      name: original.name ?? mapping.name ?? undefined,
    })
  })

  for (let consumer of [previousMap, nextMap]) {
    for (let source of consumer.sources) {
      if (consumer === nextMap && new URL(source, url).href === url) continue
      let content = consumer.sourceContentFor(source, true)
      if (content !== null) output.setSourceContent(source, content)
    }
  }
  return output.toString()
}
