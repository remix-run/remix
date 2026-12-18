import { fileURLToPath } from 'node:url'

import {
  type BrowserHmrChannel,
  type BrowserHmrData,
  type BrowserHmrEvent,
  type BrowserHmrFileEvent,
  type BrowserHmrFileEventHandler,
  type BrowserHmrWatchedFileDelta,
  sendHmrEventPayload,
} from './browser-events.ts'
import { emitServerHmrEvent, emitServerHmrUpdate } from './events.ts'
import { hasBunHmrParentProcess } from './process-state.ts'

/**
 * Hot module context available at `import.meta.hot`.
 */
export interface ImportMetaHot {
  /** Mutable state preserved for this module across accepted updates and passed to dispose handlers. */
  readonly data: Record<string, unknown>
  /** Accepts updates to this module, optionally receiving its newly evaluated namespace. */
  accept(callback?: (module: HotModule) => HotCallbackResult): void
  /** Accepts updates from one dependency, optionally receiving its newly evaluated namespace. */
  accept(dep: string, callback?: (module: HotModule) => HotCallbackResult): void
  /**
   * Accepts updates from multiple dependencies. The callback array preserves `deps` order and
   * contains the updated namespace only at the position of the dependency that changed.
   */
  accept(
    deps: readonly string[],
    callback?: (modules: Array<HotModule | undefined>) => HotCallbackResult,
  ): void
  /** Registers cleanup that runs before this module is re-evaluated or the runtime is disposed. */
  dispose(callback: (data: Record<string, unknown>) => HotCallbackResult): void
  /** Declines the current update and asks the runner to restart the child process. */
  invalidate(message?: string): void
  /** Registers a custom-event listener for API compatibility. Server modules receive no events. */
  on(event: string, callback: (data: unknown) => void | Promise<void>): void
}

type HotModule = Readonly<Record<string, unknown>> & {
  readonly [Symbol.toStringTag]: 'Module'
}

export interface BunHmrUpdate {
  url: string
  timestamp: number
  acceptedUrl?: string
  invalidatedUrls: Record<string, number>
}

export interface RemixBunHmrRuntime {
  createBrowserHmrChannel(): Promise<BrowserHmrChannel>
  createHotContext(url: string, resolveDependency?: (specifier: string) => string): ImportMetaHot
  disposeAll(): Promise<void>
  emitServerReady(): void
  handleBrowserHmrFileEvents(requestId: number, events: readonly BrowserHmrFileEvent[]): void
  reportAcceptedDependencies(url: string, acceptedDeps: string[]): void
  update(updates: readonly BunHmrUpdate[]): Promise<void>
}

type RuntimeGlobal = typeof globalThis & {
  __remixBunHmr?: RemixBunHmrRuntime
}

type HotCallbackResult = void | Promise<void>
type HotCallback = (module: HotModule) => HotCallbackResult
type HotDependencyCallbackFunction = (module: HotModule) => HotCallbackResult
type HotDependencyArrayUpdateCallbackFunction = (
  modules: Array<HotModule | undefined>,
) => HotCallbackResult
type HotDependencyUpdateCallback = (module: HotModule, acceptedUrl: string) => HotCallbackResult
type HotDependencyCallback = {
  callback: HotDependencyUpdateCallback
  deps: string[]
}
type DisposeCallback = (data: Record<string, unknown>) => HotCallbackResult
type HotUpdateResult = 'accepted' | 'invalidated' | 'restart-requested'
const browserHmrChannelRequestTimeoutMs = 5_000

class BunHotContext implements ImportMetaHot {
  readonly data: Record<string, unknown>
  readonly url: string

  #acceptCallbacks: Array<HotCallback> = []
  #acceptDependencyCallbacks: Array<HotDependencyCallback> = []
  #disposeCallbacks: Array<DisposeCallback> = []
  #invalidated = false
  #invalidationMessage: string | undefined
  #isUpdating = false
  #importModule: (url: string, timestamp: number) => Promise<HotModule>
  #resolveDependency: (specifier: string) => string

  constructor(
    url: string,
    data: Record<string, unknown>,
    resolveDependency: (specifier: string) => string,
    importModule: (url: string, timestamp: number) => Promise<HotModule>,
  ) {
    this.data = data
    this.url = url
    this.#resolveDependency = resolveDependency
    this.#importModule = importModule
  }

  accept(callback?: (module: HotModule) => HotCallbackResult): void
  accept(dep: string, callback?: (module: HotModule) => HotCallbackResult): void
  accept(
    deps: readonly string[],
    callback?: (modules: Array<HotModule | undefined>) => HotCallbackResult,
  ): void
  accept(
    deps?: string | readonly string[] | HotCallback,
    callback: HotDependencyCallbackFunction | HotDependencyArrayUpdateCallbackFunction = () => {},
  ) {
    if (typeof deps === 'string') {
      let normalizedDeps = [this.#normalizeAcceptedDependency(deps)]
      let dependencyCallback = callback as HotDependencyCallbackFunction
      this.#acceptDependencyCallbacks.push({
        callback(module) {
          return dependencyCallback(module)
        },
        deps: normalizedDeps,
      })
      return
    }

    if (isDependencyArray(deps)) {
      let normalizedDeps = deps.map((dep) => this.#normalizeAcceptedDependency(dep))
      let dependencyCallback = callback as HotDependencyArrayUpdateCallbackFunction
      this.#acceptDependencyCallbacks.push({
        callback(module, acceptedUrl) {
          return dependencyCallback(
            normalizedDeps.map((dep) => (dep === acceptedUrl ? module : undefined)),
          )
        },
        deps: normalizedDeps,
      })
      return
    }

    this.#acceptCallbacks.push(deps ?? (() => {}))
  }

  dispose(callback: DisposeCallback) {
    this.#disposeCallbacks.push(callback)
  }

  invalidate(message?: string) {
    this.#invalidated = true
    this.#invalidationMessage = message
    if (this.#isUpdating) {
      if (message !== undefined) console.warn(message)
      return
    }
    requestRestart(message)
  }

  on(_event: string, _callback: (data: unknown) => void | Promise<void>) {
    void _event
    void _callback
  }

  async disposeAll() {
    let callbacks = this.#disposeCallbacks
    this.#disposeCallbacks = []
    for (let callback of callbacks) {
      await callback(this.data)
    }
  }

  async update(timestamp: number, acceptedUrl: string): Promise<HotUpdateResult> {
    this.#invalidated = false
    this.#invalidationMessage = undefined

    if (acceptedUrl !== this.url) {
      return await this.updateDependency(timestamp, acceptedUrl)
    }

    if (this.#acceptCallbacks.length === 0) {
      requestRestart(`No HMR accept handler found for ${this.url}`)
      return 'restart-requested'
    }

    this.#isUpdating = true
    try {
      let updatedModule = await this.#importModule(this.url, timestamp)
      for (let callback of this.#acceptCallbacks) {
        await callback(updatedModule)
      }
    } finally {
      this.#isUpdating = false
    }

    return this.#invalidated ? 'invalidated' : 'accepted'
  }

  get invalidationMessage(): string | undefined {
    return this.#invalidationMessage
  }

  async updateDependency(timestamp: number, acceptedUrl: string): Promise<HotUpdateResult> {
    let callbacks = this.#acceptDependencyCallbacks.filter((callback) =>
      callback.deps.includes(acceptedUrl),
    )
    if (callbacks.length === 0) {
      requestRestart(`No HMR accept handler found for ${acceptedUrl} via ${this.url}`)
      return 'restart-requested'
    }

    this.#isUpdating = true
    try {
      let updatedModule = await this.#importModule(acceptedUrl, timestamp)
      for (let { callback } of callbacks) {
        await callback(updatedModule, acceptedUrl)
      }
    } finally {
      this.#isUpdating = false
    }

    return this.#invalidated ? 'invalidated' : 'accepted'
  }

  #normalizeAcceptedDependency(dep: string): string {
    let resolved = this.#resolveDependency(dep)
    let url = new URL(resolved)
    url.search = ''
    url.hash = ''
    return url.href
  }
}

function isDependencyArray(
  deps: string | readonly string[] | HotCallback | undefined,
): deps is readonly string[] {
  return Array.isArray(deps)
}

export function getBunHmrRuntime(): RemixBunHmrRuntime | undefined {
  let runtimeGlobal = globalThis as RuntimeGlobal
  return runtimeGlobal.__remixBunHmr
}

/**
 * Notifies the parent process that the child server is ready.
 */
export function emitServerReady(): void {
  getBunHmrRuntime()?.emitServerReady()
}

export function installBunHmrRuntime(
  options: {
    importModule?: (url: string, timestamp: number) => Promise<HotModule>
    browserEventUrl?: string
  } = {},
): RemixBunHmrRuntime {
  let runtimeGlobal = globalThis as RuntimeGlobal
  if (runtimeGlobal.__remixBunHmr) return runtimeGlobal.__remixBunHmr

  let dataByUrl = new Map<string, Record<string, unknown>>()
  let updateContextsByUrl = new Map<string, BunHotContext>()
  let latestContextsByUrl = new Map<string, BunHotContext>()
  let browserEventUrl = options.browserEventUrl
  let browserHmrSessionData = new Map<string, BrowserHmrData>()
  let browserHmrChannelInitPromise: Promise<void> | undefined
  let pendingBrowserHmrChannelCreations = new Set<Promise<unknown>>()
  let browserHmrChannelId = 0
  let browserHmrChannelRequestId = 0
  let pendingBrowserHmrChannelRequests = new Map<
    number,
    {
      resolve(result: {
        sessionData?: Record<string, BrowserHmrData>
        url: string | undefined
      }): void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  let browserHmrChannels = new Map<
    number,
    {
      handleFileEvents(events: readonly BrowserHmrFileEvent[]): Promise<readonly BrowserHmrEvent[]>
    }
  >()

  process.on('message', (message: unknown) => {
    if (!isBrowserHmrChannelMessage(message)) return

    let request = pendingBrowserHmrChannelRequests.get(message.requestId)
    if (request === undefined) return

    clearTimeout(request.timer)
    pendingBrowserHmrChannelRequests.delete(message.requestId)
    request.resolve({
      sessionData: message.sessionData,
      url: message.url,
    })
  })

  let runtime: RemixBunHmrRuntime = {
    createBrowserHmrChannel() {
      let channelPromise = (async (): Promise<BrowserHmrChannel> => {
        await ensureBrowserHmrChannelInitialized()
        if (browserEventUrl === undefined) {
          throw new Error('Browser HMR is disabled for this bun-hmr runtime')
        }

        let id = browserHmrChannelId++
        let watchedFiles = new Set<string>()
        let handlers = new Set<BrowserHmrFileEventHandler>()
        let closed = false
        browserHmrChannels.set(id, {
          async handleFileEvents(events) {
            let eventGroups = await Promise.all([...handlers].map((handler) => handler(events)))
            return eventGroups.flat()
          },
        })

        function updateWatchedFiles(delta: BrowserHmrWatchedFileDelta): void {
          if (closed) return

          let add = [...new Set(delta.add)].filter((file) => !watchedFiles.has(file))
          for (let file of add) watchedFiles.add(file)
          let remove = [...new Set(delta.remove)].filter((file) => watchedFiles.has(file))
          for (let file of remove) watchedFiles.delete(file)
          process.send?.({
            id,
            delta: { add, remove },
            type: 'bun-hmr:child:browser-hmr-watch-files-changed',
          })
        }

        return {
          close() {
            if (closed) return
            closed = true

            browserHmrChannels.delete(id)
            handlers.clear()
            let remove = [...watchedFiles]
            watchedFiles.clear()
            process.send?.({
              id,
              delta: { add: [], remove },
              type: 'bun-hmr:child:browser-hmr-watch-files-changed',
            })
          },

          onFileEvents(handler) {
            if (closed) return () => {}

            handlers.add(handler)
            return () => {
              handlers.delete(handler)
            }
          },

          sessionData: {
            delete(key) {
              if (closed) return

              browserHmrSessionData.delete(key)
              process.send?.({
                key,
                type: 'bun-hmr:child:browser-hmr-session-data-updated',
              })
            },

            get(key) {
              let value = browserHmrSessionData.get(key)
              return value === undefined ? undefined : structuredClone(value)
            },

            set(key, value) {
              if (closed) return

              let clonedValue = structuredClone(value)
              browserHmrSessionData.set(key, clonedValue)
              process.send?.({
                key,
                type: 'bun-hmr:child:browser-hmr-session-data-updated',
                value: clonedValue,
              })
            },
          },

          updateWatchedFiles,

          url: browserEventUrl,
        }
      })()
      let settled = channelPromise.catch(() => {})
      pendingBrowserHmrChannelCreations.add(settled)
      void settled.finally(() => {
        pendingBrowserHmrChannelCreations.delete(settled)
      })
      return channelPromise
    },

    createHotContext(url, resolveDependency = (specifier) => new URL(specifier, url).href) {
      let data = dataByUrl.get(url)
      if (data === undefined) {
        data = {}
        dataByUrl.set(url, data)
      }

      let context = new BunHotContext(
        url,
        data,
        resolveDependency,
        options.importModule ?? ((url, timestamp) => import(`${url}?t=${timestamp}`)),
      )
      if (!updateContextsByUrl.has(url)) {
        updateContextsByUrl.set(url, context)
      }
      latestContextsByUrl.set(url, context)
      return context
    },

    emitServerReady() {
      if (!hasBunHmrParentProcess()) return

      if (pendingBrowserHmrChannelCreations.size > 0) {
        // Wait for any in-flight createBrowserHmrChannel() and its caller's immediate continuation
        // so restored watched files are registered before server-ready clears retained watchers.
        void Promise.all([...pendingBrowserHmrChannelCreations])
          .then(() => Promise.resolve())
          .then(() => {
            process.send?.({
              type: 'bun-hmr:child:server-ready',
            })
          })
        return
      }

      process.send?.({
        type: 'bun-hmr:child:server-ready',
      })
    },

    handleBrowserHmrFileEvents(requestId, events) {
      if (!hasBunHmrParentProcess()) return

      Promise.all(
        [...browserHmrChannels.values()].map((browserHmrChannel) =>
          browserHmrChannel.handleFileEvents(events),
        ),
      )
        .then((eventGroups) => {
          process.send?.({
            events: eventGroups.flat(),
            requestId,
            type: 'bun-hmr:child:browser-hmr-file-events-handled',
          })
        })
        .catch((error: unknown) => {
          process.send?.({
            error: formatUnknownError(error),
            events: [],
            requestId,
            type: 'bun-hmr:child:browser-hmr-file-events-handled',
          })
        })
    },

    reportAcceptedDependencies(url, acceptedDeps) {
      if (!hasBunHmrParentProcess()) return

      process.send?.({
        type: 'bun-hmr:child:accepted-deps-resolved',
        url,
        acceptedDeps,
      })
    },

    async disposeAll() {
      for (let context of latestContextsByUrl.values()) {
        await context.disposeAll()
      }

      updateContextsByUrl.clear()
      latestContextsByUrl.clear()
    },

    async update(updates) {
      // Capture the old contexts before any replacement can register its cleanup.
      let contexts = new Set<BunHotContext>()
      for (let update of updates) {
        for (let url of Object.keys(update.invalidatedUrls)) {
          let context = latestContextsByUrl.get(url)
          if (context !== undefined) contexts.add(context)
        }
      }
      for (let context of contexts) await context.disposeAll()

      let updatesByHandler = new Map<string, BunHmrUpdate[]>()
      for (let update of updates) {
        let handlerUpdates = updatesByHandler.get(update.url) ?? []
        handlerUpdates.push(update)
        updatesByHandler.set(update.url, handlerUpdates)
      }
      await Promise.all(
        [...updatesByHandler.values()].map(async (handlerUpdates) => {
          for (let { url, timestamp, acceptedUrl = url } of handlerUpdates) {
            let context = updateContextsByUrl.get(url)
            if (context === undefined) {
              requestRestart(`No HMR context found for ${url}`)
              return
            }

            try {
              let updateResult = await context.update(timestamp, acceptedUrl)
              if (updateResult === 'invalidated') {
                process.send?.({
                  acceptedUrl,
                  message: context.invalidationMessage,
                  timestamp,
                  type: 'bun-hmr:child:hot-module-invalidated',
                  url,
                })
                continue
              }
              if (updateResult === 'restart-requested') return

              emitServerHmrUpdate({
                ...(acceptedUrl === url ? {} : { acceptedUrl }),
                filePath: acceptedUrl.startsWith('file:')
                  ? fileURLToPath(acceptedUrl)
                  : acceptedUrl,
                timestamp,
                type: 'update',
                url,
              })
            } catch (error) {
              requestRestart(`Failed to hot update ${url}: ${formatUnknownError(error)}`)
              return
            }
          }
        }),
      )
    },
  }

  runtimeGlobal.__remixBunHmr = runtime
  return runtime

  function ensureBrowserHmrChannelInitialized(): Promise<void> {
    if (!hasBunHmrParentProcess()) return Promise.resolve()

    browserHmrChannelInitPromise ??= requestBrowserHmrChannel().then((result) => {
      if (result.url !== undefined) {
        browserEventUrl = result.url
      }
      if (result.sessionData !== undefined) {
        for (let [key, value] of Object.entries(result.sessionData)) {
          if (!browserHmrSessionData.has(key)) {
            browserHmrSessionData.set(key, structuredClone(value))
          }
        }
      }
    })
    return browserHmrChannelInitPromise
  }

  function requestBrowserHmrChannel(): Promise<{
    sessionData?: Record<string, BrowserHmrData>
    url: string | undefined
  }> {
    let requestId = browserHmrChannelRequestId++
    return new Promise((resolvePromise) => {
      let timer = setTimeout(() => {
        pendingBrowserHmrChannelRequests.delete(requestId)
        resolvePromise({ url: undefined })
      }, browserHmrChannelRequestTimeoutMs)

      pendingBrowserHmrChannelRequests.set(requestId, {
        resolve: resolvePromise,
        timer,
      })

      if (
        !process.send?.({
          requestId,
          type: 'bun-hmr:child:browser-hmr-channel-requested',
        })
      ) {
        clearTimeout(timer)
        pendingBrowserHmrChannelRequests.delete(requestId)
        resolvePromise({ url: undefined })
      }
    })
  }
}

function isBrowserHmrChannelMessage(message: unknown): message is {
  requestId: number
  sessionData?: Record<string, BrowserHmrData>
  type: 'bun-hmr:parent:browser-hmr-channel'
  url?: string
} {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'bun-hmr:parent:browser-hmr-channel' &&
    'requestId' in message &&
    typeof message.requestId === 'number' &&
    (!('url' in message) || typeof message.url === 'string') &&
    (!('sessionData' in message) ||
      (typeof message.sessionData === 'object' &&
        message.sessionData !== null &&
        !Array.isArray(message.sessionData)))
  )
}

function requestRestart(message?: string): void {
  if (message !== undefined) {
    console.warn(message)
  }

  emitServerHmrEvent({
    reason: message,
    timestamp: Date.now(),
    type: 'restart',
  })

  if (process.send) {
    process.send({
      type: 'bun-hmr:child:restart-requested',
      message,
    })
    return
  }

  process.kill(process.pid, 'SIGTERM')
}

function formatUnknownError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
