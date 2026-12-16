import { pathToFileURL } from 'node:url'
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
await loader.importModule(pathToFileURL(entry).href)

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
