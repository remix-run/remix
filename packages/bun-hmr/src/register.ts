import { pathToFileURL } from 'node:url'
import { inspect } from 'node:util'
import { plugin, resolveSync } from 'bun'
import { createBunModuleLoader } from './lib/bun-loader.ts'
import { loadTransforms, transformSource } from './lib/transforms.ts'
import { markBunHmrParentProcess } from './lib/process-state.ts'
import { installBunHmrRuntime, type BunHmrUpdate } from './lib/runtime.ts'

const config: unknown = JSON.parse(process.argv[2] ?? 'null')
if (
  typeof config !== 'object' ||
  config === null ||
  !('entry' in config) ||
  typeof config.entry !== 'string' ||
  !('transforms' in config) ||
  !Array.isArray(config.transforms) ||
  !config.transforms.every((url: unknown) => typeof url === 'string')
) {
  throw new Error('The Bun HMR bootstrap must be started by bun-hmr')
}
const entry = config.entry
process.argv = [process.execPath, entry, ...process.argv.slice(3)]
markBunHmrParentProcess()
const transforms = await loadTransforms(
  config.transforms.map((specifier) =>
    specifier.startsWith('file:')
      ? specifier
      : pathToFileURL(resolveSync(specifier, process.cwd())).href,
  ),
)
const loader = createBunModuleLoader({
  entry,
  transform: (source, context) => transformSource(source, context, transforms),
})
await plugin(loader.plugin)
const runtime = installBunHmrRuntime({
  browserEventUrl:
    'browserEventUrl' in config && typeof config.browserEventUrl === 'string'
      ? getBrowserEventUrl(config.browserEventUrl)
      : undefined,
  importModule: (url) => loader.importModule(url),
})
let updateQueue = Promise.resolve()
let reportedFatalError = false

process.on('message', (message: unknown) => {
  if (isBrowserEvents(message)) {
    runtime.handleBrowserHmrFileEvents(message.requestId, message.events)
    return
  }
  if (
    typeof message !== 'object' ||
    message === null ||
    !('type' in message) ||
    message.type !== 'bun-hmr:parent:hot-modules-changed' ||
    !('updates' in message) ||
    !Array.isArray(message.updates) ||
    !message.updates.every(isUpdate)
  )
    return
  let updates = message.updates
  updateQueue = updateQueue
    .then(async () => {
      let invalidatedUrls = Object.assign({}, ...updates.map((update) => update.invalidatedUrls))
      await loader.invalidate(invalidatedUrls)
      await runtime.update(updates)
    })
    .catch((error: unknown) => {
      process.send?.({
        type: 'bun-hmr:child:restart-requested',
        message: error instanceof Error ? error.message : String(error),
      })
    })
})
// Bun refs the IPC channel on the first `'message'` listener; unref it so bun-hmr's channel
// does not keep a child alive after the app closes its own handles during shutdown.
process.channel?.unref()

process.once('SIGINT', () => dispose('SIGINT'))
process.once('SIGTERM', () => dispose('SIGTERM'))
process.on('uncaughtExceptionMonitor', (error: unknown) => {
  if (process.listenerCount('uncaughtException') > 0) return
  reportFatalError(error)
})
process.on('unhandledRejection', (reason: unknown) => {
  if (process.listenerCount('unhandledRejection') > 1) return
  console.error(reason)
  reportFatalError(reason, () => process.exit(1))
})
try {
  await loader.importModule(pathToFileURL(entry).href)
} catch (error) {
  reportFatalError(error)
  throw error
}

async function dispose(signal: NodeJS.Signals): Promise<void> {
  // Check synchronously before `process.once` listeners registered by the app run and remove
  // themselves.
  let handledByApp = process.listenerCount(signal) > 0
  try {
    await runtime.disposeAll()
  } finally {
    if (!handledByApp && process.listenerCount(signal) === 0) {
      process.exit(signal === 'SIGINT' ? 130 : 143)
    }
  }
}

function getBrowserEventUrl(eventUrl: string): string | undefined {
  return eventUrl.startsWith('/') || isHttpUrl(eventUrl) ? eventUrl : undefined
}

function isHttpUrl(value: string): boolean {
  try {
    let url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

interface SerializedFatalError {
  cause?: SerializedFatalError
  message: string
  name: string
  stack?: string
}

function reportFatalError(error: unknown, onSent?: () => void): void {
  if (reportedFatalError || !process.connected || !process.send) {
    onSent?.()
    return
  }
  reportedFatalError = true

  let payload = {
    type: 'bun-hmr:child:fatal-error',
    error: serializeFatalError(error),
  }
  if (onSent) {
    process.send(payload, undefined, undefined, () => onSent())
  } else {
    process.send(payload)
  }
}

function serializeFatalError(
  error: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): SerializedFatalError {
  if (error instanceof AggregateError && error.errors.length > 0) {
    let formatted = error.errors.map(formatBuildMessage).filter((item) => item !== undefined)
    if (formatted.length > 0) {
      return {
        name: 'SyntaxError',
        message: error.message,
        stack: formatted.join('\n\n'),
      }
    }
  }

  let buildMessage = formatBuildMessage(error)
  if (buildMessage !== undefined) {
    let message =
      typeof error === 'object' &&
      error !== null &&
      'message' in error &&
      typeof error.message === 'string'
        ? error.message
        : buildMessage
    return {
      name: 'SyntaxError',
      message,
      stack: buildMessage,
    }
  }

  if (error instanceof Error) {
    seen.add(error)
    let serializedCause: SerializedFatalError | undefined
    if (error.cause !== undefined && depth < 4) {
      if (typeof error.cause !== 'object' || error.cause === null || !seen.has(error.cause)) {
        serializedCause = serializeFatalError(error.cause, depth + 1, seen)
      }
    }
    return {
      name: error.name || 'Error',
      message: error.message,
      ...(typeof error.stack === 'string' ? { stack: error.stack } : undefined),
      ...(serializedCause ? { cause: serializedCause } : undefined),
    }
  }

  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    let name =
      'name' in error && typeof error.name === 'string' && error.name ? error.name : 'Error'
    let stack = 'stack' in error && typeof error.stack === 'string' ? error.stack : undefined
    return {
      name,
      message: error.message,
      ...(stack ? { stack } : undefined),
    }
  }

  let message: string
  if (typeof error === 'string') {
    message = error
  } else {
    try {
      message = inspect(error, { depth: 2, maxStringLength: 1000 })
    } catch {
      message = 'Unknown error'
    }
  }

  return {
    name: 'Error',
    message,
  }
}

function formatBuildMessage(error: unknown): string | undefined {
  if (
    typeof error !== 'object' ||
    error === null ||
    !('message' in error) ||
    typeof error.message !== 'string' ||
    !('position' in error) ||
    typeof error.position !== 'object' ||
    error.position === null
  ) {
    return undefined
  }

  let position = error.position as {
    column?: unknown
    file?: unknown
    line?: unknown
    lineText?: unknown
  }
  let location =
    typeof position.file === 'string'
      ? `${position.file}${typeof position.line === 'number' ? `:${position.line}${typeof position.column === 'number' ? `:${position.column}` : ''}` : ''}`
      : undefined
  let lines: string[] = [`SyntaxError: ${error.message}`]
  if (location) lines.push(`  at ${location}`)
  if (typeof position.lineText === 'string') {
    let linePrefix = typeof position.line === 'number' ? `${position.line} | ` : '  | '
    lines.push(`${linePrefix}${position.lineText}`)
    if (typeof position.column === 'number' && position.column > 0) {
      lines.push(`${' '.repeat(linePrefix.length + position.column - 1)}^`)
    }
  }
  return lines.join('\n')
}

function isUpdate(value: unknown): value is BunHmrUpdate {
  return (
    typeof value === 'object' &&
    value !== null &&
    'url' in value &&
    typeof value.url === 'string' &&
    'timestamp' in value &&
    typeof value.timestamp === 'number' &&
    (!('acceptedUrl' in value) || typeof value.acceptedUrl === 'string') &&
    'invalidatedUrls' in value &&
    typeof value.invalidatedUrls === 'object' &&
    value.invalidatedUrls !== null &&
    Object.values(value.invalidatedUrls).every((item) => typeof item === 'number')
  )
}

function isBrowserEvents(value: unknown): value is {
  requestId: number
  events: Array<{ event: 'add' | 'change' | 'unlink'; filePath: string }>
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'bun-hmr:parent:browser-hmr-file-events' &&
    'requestId' in value &&
    typeof value.requestId === 'number' &&
    'events' in value &&
    Array.isArray(value.events) &&
    value.events.every(
      (item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        'event' in item &&
        ['add', 'change', 'unlink'].includes(String(item.event)) &&
        'filePath' in item &&
        typeof item.filePath === 'string',
    )
  )
}
