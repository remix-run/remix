import { fileURLToPath, pathToFileURL } from 'node:url'
import { isAbsolute } from 'node:path'
import { SourceMapConsumer } from 'source-map-js/source-map.js'

const inlineSourceMapRE =
  /\/[/\*]# sourceMappingURL=data:application\/json(?:;charset=[\w-]+)?;base64,([A-Za-z0-9+/=]+)(?: \*\/)?\s*$/

interface SourceMapEntry {
  file: string
  consumers?: SourceMapConsumer[]
  getRewriteMap?: () => string
  transformMap?: string | null
}

export function installBunSourceMapSupport(): (
  id: string,
  file: string,
  getRewriteMap: () => string,
  transformMap: string | null,
) => void {
  let maps = new Map<string, SourceMapEntry>()
  let prepareStackTrace = Error.prepareStackTrace

  function getConsumers(entry: SourceMapEntry): SourceMapConsumer[] {
    if (entry.consumers !== undefined) return entry.consumers
    let consumers: SourceMapConsumer[] = []
    if (entry.getRewriteMap !== undefined) {
      consumers.push(new SourceMapConsumer(JSON.parse(entry.getRewriteMap())))
    }
    if (entry.transformMap) {
      consumers.push(new SourceMapConsumer(JSON.parse(entry.transformMap)))
    }
    entry.consumers = consumers
    entry.getRewriteMap = undefined
    entry.transformMap = undefined
    return consumers
  }

  Error.prepareStackTrace = (error, frames) => {
    let mapped = frames.map((frame) => {
      let file = frame.getFileName()
      let line = frame.getLineNumber()
      let column = frame.getColumnNumber()
      let entry = file === null ? undefined : maps.get(file)
      if (entry === undefined || line === null || column === null) return frame

      let text = frame.toString()
      let prefix = `${file}:${line}:`
      let locationIndex = text.lastIndexOf(prefix)
      // Older Bun reports a zero-based column through CallSite, but prints a one-based column.
      if (locationIndex !== -1) column = parseInt(text.slice(locationIndex + prefix.length), 10)
      let location = `${file}:${line}:${column}`
      let source = entry.file
      for (let consumer of getConsumers(entry)) {
        let original = consumer.originalPositionFor({ line, column: column - 1 })
        if (original.source === null || original.line === null || original.column === null) {
          return frame
        }
        source = original.source
        line = original.line
        column = original.column + 1
      }
      if (!isAbsolute(source)) {
        let url = new URL(source, pathToFileURL(entry.file))
        source = url.protocol === 'file:' ? fileURLToPath(url) : url.href
      }
      let originalLocation = `${source}:${line}:${column}`

      return new Proxy(frame, {
        get(target, key) {
          if (key === 'getFileName' || key === 'getScriptNameOrSourceURL') return () => source
          if (key === 'getLineNumber') return () => line
          if (key === 'getColumnNumber') return () => column
          if (key === 'toString' || key === Symbol.toPrimitive) {
            return () => text.replace(location, originalLocation)
          }
          let value: unknown = Reflect.get(target, key, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    })
    if (prepareStackTrace) return prepareStackTrace(error, mapped)
    return `${Error.prototype.toString.call(error)}${mapped.map((frame) => `\n    at ${frame}`).join('')}`
  }

  return (id, file, getRewriteMap, transformMap) => {
    // Old closures can still throw after an update, so retain the map for each module version.
    maps.set(id, { file, getRewriteMap, transformMap })
  }
}

export function extractInlineSourceMap(source: string): string | null {
  if (!source.includes('sourceMappingURL=')) return null
  let match = inlineSourceMapRE.exec(source)
  if (!match) return null
  return Buffer.from(match[1], 'base64').toString('utf8')
}
