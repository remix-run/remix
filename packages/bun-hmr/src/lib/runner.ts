import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import type { Stats } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { dirname, relative, resolve } from 'node:path'

import { createStyles } from '@remix-run/terminal'
import { watch, type FSWatcher } from 'chokidar'

import {
  type BrowserHmrFileEvent,
  defaultBrowserHmrFetchPathname,
  defaultBrowserHmrPathname,
  type BrowserHmrEvent,
  type HmrEventPayload,
} from './browser-events.ts'
import { createModuleStore, type ModuleRecord } from './module-store.ts'
import { formatServerErrorEvent } from './error-page.ts'

interface BunHmrUpdate {
  acceptedUrl: string
  filePath: string
  invalidatedUrls: Record<string, number>
  url: string
}

interface SerializedChildError {
  cause?: SerializedChildError
  message: string
  name: string
  stack?: string
}

type ChildMessage =
  | {
      error: SerializedChildError
      type: 'bun-hmr:child:fatal-error'
    }
  | {
      requestId: number
      type: 'bun-hmr:child:readiness-confirmed'
    }
  | {
      requestId: number
      type: 'bun-hmr:child:browser-hmr-channel-requested'
    }
  | {
      payload: HmrEventPayload
      type: 'bun-hmr:child:browser-event-emitted'
    }
  | {
      delta: { add: string[]; remove: string[] }
      id: number
      type: 'bun-hmr:child:browser-hmr-watch-files-changed'
    }
  | {
      error?: string
      events: BrowserHmrEvent[]
      requestId: number
      type: 'bun-hmr:child:browser-hmr-file-events-handled'
    }
  | {
      type: 'bun-hmr:child:restart-requested'
      message?: string
    }
  | {
      type: 'bun-hmr:child:module-imported'
      depFilePath: string
      depUrl: string
      importerFilePath: string
      importerUrl: string
    }
  | {
      type: 'bun-hmr:child:accepted-deps-resolved'
      acceptedDeps: string[]
      url: string
    }
  | {
      type: 'bun-hmr:child:module-analyzed'
      preserveDependencies: boolean
      filePath: string
      hmr: ModuleRecord['hmr']
      url: string
    }
  | {
      type: 'bun-hmr:child:module-load-failed'
      filePath: string
    }
  | {
      acceptedUrl?: string
      filePath: string
      timestamp: number
      type: 'bun-hmr:child:hot-module-updated'
      url: string
    }
  | {
      acceptedUrl: string
      message?: string
      timestamp: number
      type: 'bun-hmr:child:hot-module-invalidated'
      url: string
    }
  | {
      type: 'bun-hmr:child:server-ready'
    }

const restartDelayMs = 50
const restartSettleDelayMs = 150
const browserHmrEventFlushDelayMs = 75
const browserHmrRequestTimeoutMs = 1_000
const shutdownTimeoutMs = 5_000
const bunHmrCondition = 'bun-hmr'
const bunHmrEnvVar = 'REMIX_BUN_HMR'
const styles = createStyles()
const windowsDriveLetterRE = /^[A-Za-z]:\//

/**
 * Options for waiting for a supervised server to become ready.
 */
export interface HmrReadyOptions {
  /**
   * Rejects with {@link HmrServerExitedError} if the child process exits unexpectedly
   * instead of waiting for a replacement. (`false`)
   */
  rejectOnCrash?: boolean
  /** Cancels this readiness wait without stopping the runner. */
  signal?: AbortSignal
}

/**
 * Error thrown by {@link BunHmrRunner.ready} when `rejectOnCrash` is enabled and the
 * supervised child server exits unexpectedly.
 */
export class HmrServerExitedError extends Error {
  /** Exit code of the child process, or `null` if terminated by a signal. */
  readonly exitCode: number | null
  /** Signal that terminated the child process, or `null` if it exited with a status code. */
  readonly signal: NodeJS.Signals | null

  constructor(
    options: {
      cause?: unknown
      exitCode?: number | null
      signal?: NodeJS.Signals | null
    } = {},
  ) {
    let cause = options.cause
    let summary =
      cause instanceof Error && cause.message ? `${cause.name}: ${cause.message}` : undefined
    let message = summary
      ? `The development server stopped (${summary}).`
      : 'The development server stopped. Check your terminal for error details.'
    super(message, cause !== undefined ? { cause } : undefined)
    this.name = 'HmrServerExitedError'
    this.exitCode = options.exitCode ?? null
    this.signal = options.signal ?? null
  }
}

export function normalizeBrowserHmrFilePath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(windowsDriveLetterRE, (prefix) => `${prefix[0]!.toUpperCase()}${prefix.slice(1)}`)
}

export function getBrowserHmrFileEventsForWatchedFiles(options: {
  changedPaths: readonly string[]
  restartPathEvents: ReadonlyMap<string, 'add' | 'unlink'>
  watchedFiles: ReadonlySet<string>
}): BrowserHmrFileEvent[] {
  return [
    ...options.changedPaths
      .filter((filePath) => options.watchedFiles.has(normalizeBrowserHmrFilePath(filePath)))
      .map((filePath) => ({ event: 'change' as const, filePath })),
    ...[...options.restartPathEvents]
      .filter(([filePath]) => options.watchedFiles.has(normalizeBrowserHmrFilePath(filePath)))
      .map(([filePath, event]) => ({ event, filePath })),
  ]
}

export function getWatchedDirectoriesForFiles(filePaths: Iterable<string>): Set<string> {
  let watchedDirectories = new Set<string>()
  for (let filePath of filePaths) {
    watchedDirectories.add(dirname(filePath))
  }
  return watchedDirectories
}

type FileChangeStats = Pick<Stats, 'birthtimeMs' | 'ctimeMs' | 'ino' | 'mtimeMs' | 'size'>

export function createFileChangeEventDeduper(): (
  filePath: string,
  stats: FileChangeStats | undefined,
) => boolean {
  let previousStatsByFilePath = new Map<string, FileChangeStats>()

  return (filePath, stats) => {
    if (stats === undefined) return false

    let previousStats = previousStatsByFilePath.get(filePath)
    let currentStats: FileChangeStats = {
      birthtimeMs: stats.birthtimeMs,
      ctimeMs: stats.ctimeMs,
      ino: stats.ino,
      mtimeMs: stats.mtimeMs,
      size: stats.size,
    }
    previousStatsByFilePath.set(filePath, currentStats)

    return (
      previousStats !== undefined &&
      previousStats.birthtimeMs === currentStats.birthtimeMs &&
      previousStats.ctimeMs === currentStats.ctimeMs &&
      previousStats.ino === currentStats.ino &&
      previousStats.mtimeMs === currentStats.mtimeMs &&
      previousStats.size === currentStats.size
    )
  }
}

const watchEventsBySupervisor = new WeakMap<object, EventEmitter>()
const watchedDirectoriesBySupervisor = new WeakMap<object, ReadonlyMap<string, FSWatcher>>()

export function getSupervisorWatchEvents(supervisor: object): EventEmitter | undefined {
  return watchEventsBySupervisor.get(supervisor)
}

export function getSupervisorWatchedDirectories(
  supervisor: object,
): ReadonlySet<string> | undefined {
  let directoryWatchers = watchedDirectoriesBySupervisor.get(supervisor)
  return directoryWatchers ? new Set(directoryWatchers.keys()) : undefined
}

type BrowserHmrChannelOptions =
  | {
      mode?: 'server'
      host?: string
      port?: number
      pathname?: string
      publicUrl?: string
    }
  | {
      mode: 'fetch'
      pathname?: string
      publicUrl?: string
    }

interface BunHmrWatchOptions {
  ignore?: readonly string[]
  poll?: boolean
  pollInterval?: number
}

// Lifecycle of the supervised child process. Each status owns the data that only makes sense
// while the supervisor is in it, so stale children, timers, and readiness can't leak across.
type SupervisorState =
  // `start()` has not been called yet.
  | { status: 'idle' }
  // A child is running but has not reported `server-ready` since it spawned or its entry module
  // was hot-updated.
  | { status: 'starting'; child: ChildProcess }
  // The child reported `server-ready` and can serve requests.
  | { status: 'running'; child: ChildProcess }
  // A restart is waiting for file changes to settle. `child` is the process it will replace, or
  // undefined when that process already exited.
  | { status: 'restart-scheduled'; child: ChildProcess | undefined; timer: NodeJS.Timeout }
  // Waiting for the previous child to exit before spawning a replacement.
  | { status: 'restarting'; child: ChildProcess | undefined }
  // The child exited unexpectedly. Any file change spawns a replacement.
  | {
      status: 'crashed'
      error?: Error
      errorEvent: HmrEventPayload
      exitCode: number | null
      signal: NodeJS.Signals | null
    }
  // `stop()` was called. Nothing is respawned.
  | { status: 'stopping' }

interface ResolvedChokidarWatchOptions {
  awaitWriteFinish: {
    pollInterval: number
    stabilityThreshold: number
  }
  depth: number
  ignorePermissionErrors: boolean
  ignored: string[]
  ignoreInitial: boolean
  interval: number
  usePolling: boolean
}

export function createHmrSupervisor(options: {
  browserHmrChannel: BrowserHmrChannelOptions | null
  cwd: string
  entry: string
  entryArgs: string[]
  env: NodeJS.ProcessEnv
  bunArgs: string[]
  registerPath: string
  transforms?: readonly string[]
  shutdownTimeoutMs?: number
  watch?: BunHmrWatchOptions
}): {
  fetch?(request: Request): Response | null
  readonly generation: number
  getBrowserHmrUrl(): string | undefined | Promise<string | undefined>
  ready(options?: HmrReadyOptions): Promise<void>
  start(): Promise<void>
  stop(signal?: NodeJS.Signals): Promise<void>
} {
  let browserHmrEventChannel: BrowserHmrEventChannel | null =
    options.browserHmrChannel?.mode === 'fetch'
      ? createBrowserHmrFetchChannel(
          options.browserHmrChannel,
          waitForRecoveryReady,
          getCurrentServerError,
        )
      : null
  let browserHmrEventChannelPromise: Promise<BrowserHmrEventChannel | null> | undefined =
    browserHmrEventChannel ? Promise.resolve(browserHmrEventChannel) : undefined
  let state: SupervisorState = { status: 'idle' }
  let watchEventFlushTimer: NodeJS.Timeout | undefined
  let resolveRun: (() => void) | undefined
  let moduleStore = createModuleStore()
  let moduleWatchSync: ReturnType<typeof setImmediate> | undefined
  let watchedFilePaths = new Set<string>()
  // Keep previously watched and failed-to-load directories open across restarts and crashes until
  // a replacement child reports ready, so fixes in subdirectories can trigger recovery.
  let retainedWatchedDirectories = new Set<string>()
  let failedLoadDirectories = new Set<string>()
  let browserWatchedFileRefCountsByRuntime = new Map<number, Map<string, number>>()
  let browserWatchedFilePaths = new Set<string>()
  let directoryWatchers = new Map<string, FSWatcher>()
  // Chokidar only reports readiness per watcher, so each directory gets its own and ready() waits
  // until every new one has finished its initial scan and can report changes.
  let startingDirectoryWatchers = new Set<FSWatcher>()
  let pendingChangedPaths = new Set<string>()
  let pendingRestartPathEvents = new Map<string, 'add' | 'unlink'>()
  let activeWatchEventFlushCount = 0
  let pendingHotUpdateCount = 0
  let acceptedHotUpdateCount = 0
  let pendingBrowserHmrEvents: BrowserHmrEvent[] = []
  let pendingBrowserHmrEventServerPaths = new Set<string>()
  let browserHmrEventFlushTimer: NodeJS.Timeout | undefined
  let serverGeneration = 0
  let lastChildError: Error | undefined
  let readyWaiters = new Set<{
    resolve(): void
    reject(error: unknown): void
    rejectOnCrash: boolean
    probeId: number | undefined
  }>()
  let readyProbeId = 0
  let browserHmrRequestId = 0
  let pendingBrowserHmrRequests = new Map<
    number,
    {
      resolve(events: BrowserHmrEvent[]): void
      timer: NodeJS.Timeout
    }
  >()
  let pendingServerUpdateEvent = false
  let isDuplicateFileChangeEvent = createFileChangeEventDeduper()

  function getChild(): ChildProcess | undefined {
    return 'child' in state ? state.child : undefined
  }

  function isReady(): boolean {
    return (
      state.status === 'running' &&
      moduleWatchSync === undefined &&
      startingDirectoryWatchers.size === 0 &&
      watchEventFlushTimer === undefined &&
      activeWatchEventFlushCount === 0 &&
      pendingHotUpdateCount === acceptedHotUpdateCount
    )
  }

  function getEntryPath(): string {
    return resolve(options.cwd, options.entry)
  }

  function spawnChild() {
    lastChildError = undefined
    for (let waiter of readyWaiters) waiter.probeId = undefined
    for (let directory of directoryWatchers.keys()) {
      retainedWatchedDirectories.add(directory)
    }

    moduleStore.reset()
    failedLoadDirectories.clear()
    browserWatchedFileRefCountsByRuntime = new Map()
    browserWatchedFilePaths = new Set()
    syncWatchedModuleFiles()

    let entry = getEntryPath()
    let nextChild = spawn(
      process.execPath,
      buildChildProcessArgs({
        entry,
        browserEventUrl: browserHmrEventChannel?.url,
        entryArgs: options.entryArgs,
        bunArgs: options.bunArgs,
        registerPath: options.registerPath,
        transforms: options.transforms,
      }),
      {
        cwd: options.cwd,
        env: buildChildProcessEnv(options.env),
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      },
    )

    state = { status: 'starting', child: nextChild }

    nextChild.on('message', (message: unknown) => {
      if (getChild() !== nextChild) return
      handleChildMessage(message)
    })

    // Wait for `'close'` rather than `'exit'` so buffered IPC messages (such as
    // `module-load-failed` and `fatal-error`) are delivered before transitioning to `'crashed'`.
    nextChild.once('close', (code, signal) => {
      if (getChild() !== nextChild) return

      if (state.status === 'starting' || state.status === 'running') {
        resolvePendingBrowserHmrRequests([])
        pendingServerUpdateEvent = true
        if (failedLoadDirectories.size > 0) {
          for (let directory of failedLoadDirectories) {
            retainedWatchedDirectories.add(directory)
          }
          failedLoadDirectories.clear()
          syncWatchedDirectories()
        }
        let exitedError = createServerExitedError({
          error: lastChildError,
          exitCode: code,
          signal,
        })
        let errorEvent = formatServerErrorEvent(exitedError, options.cwd)
        state = {
          status: 'crashed',
          error: lastChildError,
          errorEvent,
          exitCode: code,
          signal,
        }
        browserHmrEventChannel?.send(errorEvent)
        for (let waiter of [...readyWaiters]) {
          if (waiter.rejectOnCrash) waiter.reject(exitedError)
        }
        if (startingDirectoryWatchers.size === 0) {
          logCrash()
        }
      } else if (state.status === 'restart-scheduled') {
        // The scheduled restart will spawn a replacement, so there is nothing to wait for.
        resolvePendingBrowserHmrRequests([])
        state = { ...state, child: undefined }
      }
    })
  }

  async function restart() {
    if (state.status !== 'restart-scheduled') return
    let { child } = state
    state = { status: 'restarting', child }
    await stopChild(child, { force: false, signal: 'SIGTERM' })
    if (state.status !== 'restarting') return
    spawnChild()
  }

  function scheduleRestart(): void {
    if (state.status === 'restart-scheduled') {
      clearTimeout(state.timer)
      state = { ...state, timer: startRestartSettleTimer() }
      return
    }

    // The child spawned after a restart in progress already loads the latest files, and there is
    // nothing to restart once the supervisor is stopping.
    if (state.status === 'idle' || state.status === 'restarting' || state.status === 'stopping') {
      return
    }

    serverGeneration += 1
    state = { status: 'restart-scheduled', child: getChild(), timer: startRestartSettleTimer() }
  }

  function startRestartSettleTimer(): NodeJS.Timeout {
    return setTimeout(() => {
      restart().catch((error: unknown) => {
        console.error(error)
      })
    }, restartSettleDelayMs)
  }

  function handleChildMessage(message: unknown) {
    if (!isChildMessage(message)) return

    if (message.type === 'bun-hmr:child:fatal-error') {
      lastChildError ??= deserializeChildError(message.error)
      return
    }

    if (message.type === 'bun-hmr:child:readiness-confirmed') {
      for (let waiter of readyWaiters) {
        if (waiter.probeId === message.requestId) waiter.probeId = undefined
      }
      resolveReadyWaiters()
      return
    }

    if (message.type === 'bun-hmr:child:browser-event-emitted') {
      browserHmrEventChannel?.send(message.payload)
      return
    }

    if (message.type === 'bun-hmr:child:browser-hmr-channel-requested') {
      respondToBrowserHmrChannelRequest(message.requestId).catch((error: unknown) => {
        console.warn(`Failed to create browser HMR channel: ${formatUnknownError(error)}`)
        sendBrowserHmrChannelResponse(message.requestId, undefined)
      })
      return
    }

    if (message.type === 'bun-hmr:child:browser-hmr-watch-files-changed') {
      updateBrowserWatchedFiles(message.id, message.delta)
      return
    }

    if (message.type === 'bun-hmr:child:browser-hmr-file-events-handled') {
      let request = pendingBrowserHmrRequests.get(message.requestId)
      if (request !== undefined) {
        clearTimeout(request.timer)
        pendingBrowserHmrRequests.delete(message.requestId)
        request.resolve(message.events)
      }
      if (message.error !== undefined) {
        console.warn(`Browser HMR runtime failed: ${message.error}`)
      }
      return
    }

    if (message.type === 'bun-hmr:child:hot-module-updated') {
      acceptedHotUpdateCount += 1
      serverGeneration += 1
      syncWatchedModuleFiles()
      if (state.status === 'running') {
        flushAcceptedHotUpdateBrowserEvent()
      }
      resolveReadyWaiters()
      return
    }

    if (message.type === 'bun-hmr:child:hot-module-invalidated') {
      propagateInvalidatedHotUpdate(message.url, message.timestamp, message.message).catch(
        (error: unknown) => {
          console.error(error)
        },
      )
      return
    }

    if (message.type === 'bun-hmr:child:server-ready') {
      if (state.status !== 'starting' && state.status !== 'running') return
      state = { status: 'running', child: state.child }
      if (retainedWatchedDirectories.size > 0) {
        retainedWatchedDirectories.clear()
        syncWatchedModuleFiles()
      }
      flushPendingServerUpdateEvent()
      flushAcceptedHotUpdateBrowserEvent()
      resolveReadyWaiters()
      return
    }

    if (message.type === 'bun-hmr:child:restart-requested') {
      if (message.message !== undefined) {
        console.warn(message.message)
      }

      pendingServerUpdateEvent = true
      clearPendingHotUpdates()
      logRestart(message.message ?? 'import.meta.hot.invalidate()')
      scheduleRestart()
      return
    }

    if (message.type === 'bun-hmr:child:module-imported') {
      moduleStore.addDependency(message.importerUrl, message.depUrl)
      if (pendingHotUpdateCount === acceptedHotUpdateCount) scheduleModuleWatchSync()
      return
    }

    if (message.type === 'bun-hmr:child:accepted-deps-resolved') {
      moduleStore.setAcceptedDependencies(message.url, message.acceptedDeps)
      return
    }

    if (message.type === 'bun-hmr:child:module-load-failed') {
      failedLoadDirectories.add(dirname(message.filePath))
      return
    }

    let previousModule = moduleStore.getModule(message.url)
    if (
      message.preserveDependencies &&
      !message.hmr.replaceable &&
      previousModule?.hmr.replaceable === false
    ) {
      return
    }
    moduleStore.setModule({
      filePath: message.filePath,
      hmr: message.hmr,
      url: message.url,
    })
    // Updated modules report their imports after this message. Keep their existing watches
    // until acceptance, when the complete replacement graph is known.
    if (pendingHotUpdateCount === acceptedHotUpdateCount) scheduleModuleWatchSync()
  }

  function scheduleModuleWatchSync(): void {
    if (moduleWatchSync !== undefined || state.status === 'stopping') return
    moduleWatchSync = setImmediate(() => {
      moduleWatchSync = undefined
      if (pendingHotUpdateCount === acceptedHotUpdateCount) syncWatchedModuleFiles()
      resolveReadyWaiters()
    })
  }

  function syncWatchedModuleFiles(): void {
    clearImmediate(moduleWatchSync)
    moduleWatchSync = undefined
    let entryPath = getEntryPath()
    let nextWatchedFilePaths = new Set([entryPath])

    let entryUrl = pathToFileURL(entryPath).href
    for (let filePath of moduleStore.getReachableFilePaths(entryUrl)) {
      nextWatchedFilePaths.add(filePath)
    }

    watchedFilePaths = nextWatchedFilePaths
    syncWatchedDirectories()
  }

  function updateBrowserWatchedFiles(
    runtimeId: number,
    delta: { add: readonly string[]; remove: readonly string[] },
  ): void {
    let refCounts = browserWatchedFileRefCountsByRuntime.get(runtimeId)
    if (refCounts === undefined) {
      refCounts = new Map()
      browserWatchedFileRefCountsByRuntime.set(runtimeId, refCounts)
    }

    for (let file of delta.add) {
      let filePath = normalizeBrowserHmrFilePath(resolve(options.cwd, file))
      refCounts.set(filePath, (refCounts.get(filePath) ?? 0) + 1)
    }
    for (let file of delta.remove) {
      let filePath = normalizeBrowserHmrFilePath(resolve(options.cwd, file))
      let count = refCounts.get(filePath)
      if (count === undefined) continue
      if (count <= 1) {
        refCounts.delete(filePath)
      } else {
        refCounts.set(filePath, count - 1)
      }
    }

    if (refCounts.size === 0) {
      browserWatchedFileRefCountsByRuntime.delete(runtimeId)
    }

    syncWatchedDirectories()
  }

  function syncWatchedDirectories(): void {
    let nextBrowserWatchedFilePaths = new Set<string>()
    for (let refCounts of browserWatchedFileRefCountsByRuntime.values()) {
      for (let file of refCounts.keys()) {
        nextBrowserWatchedFilePaths.add(file)
      }
    }
    let nextWatchedDirectories = new Set([
      ...getWatchedDirectoriesForFiles(watchedFilePaths),
      ...getWatchedDirectoriesForFiles(nextBrowserWatchedFilePaths),
      ...retainedWatchedDirectories,
    ])

    for (let [directory, directoryWatcher] of directoryWatchers) {
      if (nextWatchedDirectories.has(directory)) continue
      directoryWatchers.delete(directory)
      startingDirectoryWatchers.delete(directoryWatcher)
      directoryWatcher.close().catch((error: unknown) => console.error(error))
    }
    for (let directory of nextWatchedDirectories) {
      if (directoryWatchers.has(directory)) continue
      let directoryWatcher = watch(directory, watchOptions)
      directoryWatcher.on('all', (...args) => watchEvents.emit('all', ...args))
      // Without a listener, a watcher error would throw before the watcher reports ready.
      directoryWatcher.on('error', (error) => console.error(error))
      directoryWatcher.once('ready', () => {
        startingDirectoryWatchers.delete(directoryWatcher)
        if (state.status === 'crashed' && startingDirectoryWatchers.size === 0) {
          logCrash()
        }
        resolveReadyWaiters()
      })
      startingDirectoryWatchers.add(directoryWatcher)
      directoryWatchers.set(directory, directoryWatcher)
    }
    browserWatchedFilePaths = nextBrowserWatchedFilePaths
    // Closing a watcher that was still starting can be what makes the runner ready.
    resolveReadyWaiters()
  }

  function logCrash(): void {
    console.log(`Failed running ${options.entry}. Waiting for file changes before restarting...`)
  }

  function handleWatchEvent(event: string, changedPath: string, stats?: Stats) {
    let filePath = resolve(options.cwd, changedPath)

    if (event === 'change') {
      let normalizedFilePath = normalizeBrowserHmrFilePath(filePath)
      let isRelevantFile =
        state.status === 'crashed' ||
        watchedFilePaths.has(filePath) ||
        browserWatchedFilePaths.has(normalizedFilePath)
      if (!isRelevantFile || isDuplicateFileChangeEvent(normalizedFilePath, stats)) return
    }

    if (watchEventFlushTimer !== undefined) {
      clearTimeout(watchEventFlushTimer)
    }

    if (event === 'change') {
      pendingChangedPaths.add(filePath)
    } else {
      pendingRestartPathEvents.set(filePath, event === 'add' ? 'add' : 'unlink')
    }

    watchEventFlushTimer = setTimeout(() => {
      flushPendingWatchEvents().catch((error: unknown) => {
        console.error(error)
      })
    }, restartDelayMs)
  }

  async function flushPendingWatchEvents() {
    activeWatchEventFlushCount += 1
    try {
      let changedPaths = [...pendingChangedPaths]
      pendingChangedPaths = new Set()

      let restartPathEvents = new Map(pendingRestartPathEvents)
      let restartPaths = [...restartPathEvents.keys()]
      pendingRestartPathEvents = new Map()
      watchEventFlushTimer = undefined

      let browserFileEvents = getBrowserHmrFileEvents(changedPaths, restartPathEvents)
      let browserHmrEvents = await requestBrowserHmrEvents(browserFileEvents)
      for (let event of browserHmrEvents) {
        queueBrowserHmrEvent(event, { schedule: false })
      }

      if (state.status === 'crashed') {
        serverGeneration += 1
        logRestart(formatChangedPaths([...restartPaths, ...changedPaths], options.cwd))
        pendingServerUpdateEvent = true
        spawnChild()
        return
      }

      restartPaths = restartPaths.filter((changedPath) => watchedFilePaths.has(changedPath))

      if (restartPaths.length > 0) {
        markBrowserHmrEventServerPathsChecked(restartPaths)
        forceBrowserFullReloadIfBrowserWorkPending()
        logRestart(formatChangedPaths(restartPaths, options.cwd))
        pendingServerUpdateEvent = true
        scheduleRestart()
        return
      }

      let hotUpdates: BunHmrUpdate[] = []
      let checkedChangedPaths: string[] = []
      for (let changedPath of changedPaths) {
        if (!watchedFilePaths.has(changedPath)) continue
        checkedChangedPaths.push(changedPath)

        let modules = moduleStore.getModulesForFile(changedPath)
        if (modules.length === 0) {
          markBrowserHmrEventServerPathsChecked(checkedChangedPaths)
          forceBrowserFullReloadIfBrowserWorkPending()
          logRestart(formatChangedPath(changedPath, options.cwd))
          pendingServerUpdateEvent = true
          scheduleRestart()
          return
        }

        for (let moduleInfo of modules) {
          let hotUpdateBoundaries = moduleStore.findHotUpdateBoundaries(moduleInfo.url, Date.now())
          if (!hotUpdateBoundaries) {
            markBrowserHmrEventServerPathsChecked(checkedChangedPaths)
            forceBrowserFullReloadIfBrowserWorkPending()
            logRestart(formatChangedPath(changedPath, options.cwd))
            pendingServerUpdateEvent = true
            scheduleRestart()
            return
          }

          hotUpdates.push(
            ...hotUpdateBoundaries.map((boundary) => ({
              acceptedUrl: boundary.acceptedDependencyUrl,
              filePath: moduleInfo.filePath,
              invalidatedUrls: boundary.invalidatedUrls,
              url: boundary.updateHandlerUrl,
            })),
          )
        }
      }

      markBrowserHmrEventServerPathsChecked(checkedChangedPaths)

      pendingHotUpdateCount += hotUpdates.length
      if (hotUpdates.length === 0) {
        flushBrowserHmrEvents({ serverReady: !pendingServerUpdateEvent })
        return
      }

      if (!sendHotUpdates(hotUpdates)) {
        clearPendingHotUpdates()
        forceBrowserFullReloadIfBrowserWorkPending()
        logRestart(
          formatChangedPaths(
            hotUpdates.map((update) => update.filePath),
            options.cwd,
          ),
        )
        pendingServerUpdateEvent = true
        scheduleRestart()
        return
      }

      if (hotUpdates.length > 0) {
        logHotUpdate(
          formatChangedPaths(
            hotUpdates.map((moduleInfo) => moduleInfo.filePath),
            options.cwd,
          ),
        )
      }
    } finally {
      activeWatchEventFlushCount -= 1
      resolveReadyWaiters()
    }
  }

  function flushPendingServerUpdateEvent(): void {
    if (!pendingServerUpdateEvent) return

    clearPendingHotUpdates()
    forceBrowserFullReloadIfBrowserWorkPending()
    if (flushBrowserHmrEvents({ serverReady: true }) === 'reload') {
      pendingServerUpdateEvent = false
      return
    }

    browserHmrEventChannel?.send({
      type: 'server:update',
    })
    pendingServerUpdateEvent = false
  }

  function flushAcceptedHotUpdateBrowserEvent(): void {
    if (pendingServerUpdateEvent) return
    if (pendingHotUpdateCount === 0 || acceptedHotUpdateCount < pendingHotUpdateCount) return

    clearPendingHotUpdates()
    if (flushBrowserHmrEvents({ serverReady: true }) === 'reload') {
      return
    }

    browserHmrEventChannel?.send({
      type: 'server:update',
    })
  }

  async function propagateInvalidatedHotUpdate(
    url: string,
    timestamp: number,
    message: string | undefined,
  ): Promise<void> {
    let moduleInfo = moduleStore.getModule(url)
    let hotUpdateBoundaries = moduleStore.findHotUpdateBoundariesFromImporters(url, timestamp)
    if (!hotUpdateBoundaries || hotUpdateBoundaries.length === 0) {
      clearPendingHotUpdates()
      forceBrowserFullReloadIfBrowserWorkPending()
      logRestart(
        message ?? (moduleInfo ? formatChangedPath(moduleInfo.filePath, options.cwd) : url),
      )
      pendingServerUpdateEvent = true
      scheduleRestart()
      return
    }

    pendingHotUpdateCount = Math.max(0, pendingHotUpdateCount - 1) + hotUpdateBoundaries.length

    for (let boundary of hotUpdateBoundaries) {
      let filePath = moduleInfo?.filePath ?? boundary.acceptedDependencyUrl
      if (
        !sendHotUpdate({
          acceptedUrl: boundary.acceptedDependencyUrl,
          filePath,
          invalidatedUrls: boundary.invalidatedUrls,
          url: boundary.updateHandlerUrl,
        })
      ) {
        clearPendingHotUpdates()
        forceBrowserFullReloadIfBrowserWorkPending()
        logRestart(moduleInfo ? formatChangedPath(moduleInfo.filePath, options.cwd) : url)
        pendingServerUpdateEvent = true
        scheduleRestart()
        return
      }
    }

    if (moduleInfo) {
      logHotUpdate(formatChangedPath(moduleInfo.filePath, options.cwd))
    }
  }

  function clearPendingHotUpdates(): void {
    pendingHotUpdateCount = 0
    acceptedHotUpdateCount = 0
  }

  function resolvePendingBrowserHmrRequests(events: BrowserHmrEvent[]): void {
    for (let [requestId, request] of pendingBrowserHmrRequests) {
      clearTimeout(request.timer)
      request.resolve(events)
      pendingBrowserHmrRequests.delete(requestId)
    }
  }

  function queueBrowserHmrEvent(
    event: BrowserHmrEvent,
    queueOptions: { schedule: boolean } = { schedule: true },
  ): void {
    pendingBrowserHmrEvents.push(event)
    for (let file of event.files ?? []) {
      let filePath = resolve(options.cwd, file)
      if (watchedFilePaths.has(filePath)) {
        pendingBrowserHmrEventServerPaths.add(filePath)
      }
    }
    if (queueOptions.schedule) scheduleBrowserHmrEventFlush()
  }

  function scheduleBrowserHmrEventFlush(): void {
    if (browserHmrEventFlushTimer !== undefined) return

    browserHmrEventFlushTimer = setTimeout(() => {
      browserHmrEventFlushTimer = undefined
      flushBrowserHmrEvents({
        serverReady:
          !pendingServerUpdateEvent &&
          pendingBrowserHmrEventServerPaths.size === 0 &&
          (pendingHotUpdateCount === 0 || acceptedHotUpdateCount >= pendingHotUpdateCount),
      })
    }, browserHmrEventFlushDelayMs)
  }

  function forceBrowserFullReloadIfBrowserWorkPending(): void {
    if (pendingBrowserHmrEvents.length === 0) return

    let reloadEvent = pendingBrowserHmrEvents.find((event) => event.type === 'reload')
    pendingBrowserHmrEvents = [
      reloadEvent ?? {
        type: 'reload',
      },
    ]
    pendingBrowserHmrEventServerPaths.clear()
  }

  function getBrowserHmrFileEvents(
    changedPaths: readonly string[],
    restartPathEvents: ReadonlyMap<string, 'add' | 'unlink'>,
  ): BrowserHmrFileEvent[] {
    return getBrowserHmrFileEventsForWatchedFiles({
      changedPaths,
      restartPathEvents,
      watchedFiles: browserWatchedFilePaths,
    })
  }

  async function requestBrowserHmrEvents(
    events: readonly BrowserHmrFileEvent[],
  ): Promise<BrowserHmrEvent[]> {
    if (events.length === 0) return []
    let child = getChild()
    if (child === undefined || child.send === undefined || !child.connected) return []

    let requestId = browserHmrRequestId++
    let browserHmrEvents = await new Promise<BrowserHmrEvent[]>((resolvePromise) => {
      let timer = setTimeout(() => {
        pendingBrowserHmrRequests.delete(requestId)
        resolvePromise([])
      }, browserHmrRequestTimeoutMs)

      pendingBrowserHmrRequests.set(requestId, {
        resolve: resolvePromise,
        timer,
      })

      if (
        !child?.send?.({
          events,
          requestId,
          type: 'bun-hmr:parent:browser-hmr-file-events',
        })
      ) {
        clearTimeout(timer)
        pendingBrowserHmrRequests.delete(requestId)
        resolvePromise([])
      }
    })

    return browserHmrEvents
  }

  async function respondToBrowserHmrChannelRequest(requestId: number): Promise<void> {
    let channel = await getBrowserHmrEventChannel()
    sendBrowserHmrChannelResponse(requestId, channel?.url)
  }

  function sendBrowserHmrChannelResponse(requestId: number, url: string | undefined): void {
    let child = getChild()
    if (child === undefined || child.send === undefined || !child.connected) return

    child.send({
      requestId,
      type: 'bun-hmr:parent:browser-hmr-channel',
      url,
    })
  }

  async function getBrowserHmrEventChannel(): Promise<BrowserHmrEventChannel | null> {
    if (options.browserHmrChannel === null) return null
    if (browserHmrEventChannel) return browserHmrEventChannel
    if (options.browserHmrChannel.mode === 'fetch') return null

    let serverOptions = options.browserHmrChannel
    browserHmrEventChannelPromise ??= createBrowserHmrEventChannel(
      serverOptions,
      waitForRecoveryReady,
      getCurrentServerError,
    ).then((channel) => {
      browserHmrEventChannel = channel
      return channel
    })

    return browserHmrEventChannelPromise
  }

  function getCurrentServerError(): HmrEventPayload | undefined {
    return state.status === 'crashed' ? state.errorEvent : undefined
  }

  async function waitForRecoveryReady(signal: AbortSignal): Promise<boolean> {
    while (state.status !== 'stopping') {
      await ready({ signal })
      if (isReady()) return true
    }
    return false
  }

  function flushBrowserHmrEvents(options: { serverReady: boolean }): 'events' | 'reload' | 'none' {
    if (pendingBrowserHmrEvents.length === 0) return 'none'
    if (!options.serverReady) return 'none'
    if (pendingBrowserHmrEventServerPaths.size > 0) return 'none'

    if (browserHmrEventFlushTimer !== undefined) {
      clearTimeout(browserHmrEventFlushTimer)
      browserHmrEventFlushTimer = undefined
    }

    let reloadEvent = pendingBrowserHmrEvents.find((event) => event.type === 'reload')
    if (reloadEvent) {
      pendingBrowserHmrEvents = []
      browserHmrEventChannel?.send({
        type: 'browser:reload',
      })
      return 'reload'
    }

    let events = pendingBrowserHmrEvents
    pendingBrowserHmrEvents = []
    for (let event of events) {
      if (event.type === 'update') {
        browserHmrEventChannel?.send({
          data: event.data,
          type: 'browser:update',
        })
      }
    }
    return 'events'
  }

  function markBrowserHmrEventServerPathsChecked(filePaths: readonly string[]): void {
    for (let filePath of filePaths) {
      pendingBrowserHmrEventServerPaths.delete(filePath)
    }
  }

  function sendHotUpdates(updates: BunHmrUpdate[]): boolean {
    let child = getChild()
    if (child === undefined || child.send === undefined || !child.connected) return false

    // Updating an accepting entry module can replace its server, so wait for readiness again.
    let isEntryUpdate = updates.some(
      (update) => (update.acceptedUrl ?? update.url) === pathToFileURL(getEntryPath()).href,
    )
    if (isEntryUpdate && state.status === 'running') state = { status: 'starting', child }
    let messages = updates.map((update) => ({
      acceptedUrl: update.acceptedUrl,
      invalidatedUrls: update.invalidatedUrls,
      url: update.url,
      timestamp: Date.now(),
    }))
    return child.send({ type: 'bun-hmr:parent:hot-modules-changed', updates: messages })
  }

  function sendHotUpdate(update: BunHmrUpdate): boolean {
    return sendHotUpdates([update])
  }

  function ready(options: HmrReadyOptions = {}): Promise<void> {
    if (options.signal?.aborted) return Promise.reject(options.signal.reason)
    if (options.rejectOnCrash && state.status === 'crashed') {
      return Promise.reject(createServerExitedError(state))
    }
    let probeId = isReady() ? readyProbeId++ : undefined

    return new Promise((resolvePromise, reject) => {
      let waiter = {
        rejectOnCrash: options.rejectOnCrash ?? false,
        probeId,
        resolve() {
          cleanup()
          resolvePromise()
        },
        reject(error: unknown) {
          cleanup()
          reject(error)
        },
      }
      function abort() {
        waiter.reject(options.signal?.reason)
      }
      function cleanup() {
        readyWaiters.delete(waiter)
        options.signal?.removeEventListener('abort', abort)
      }
      readyWaiters.add(waiter)
      options.signal?.addEventListener('abort', abort, { once: true })
      if (probeId !== undefined) {
        // A failed upstream socket can close before the parent's child-close event arrives.
        // Require a reply from the child so cached readiness cannot hide that crash.
        let child = getChild()
        if (child?.connected) {
          child.send({ type: 'bun-hmr:parent:confirm-readiness', requestId: probeId }, () => {})
        }
      }
    })
  }

  function resolveReadyWaiters(options: { force?: boolean } = {}): void {
    if (!options.force && !isReady()) return

    for (let waiter of [...readyWaiters]) {
      if (options.force || waiter.probeId === undefined) waiter.resolve()
    }
  }

  let watchOptions = { cwd: options.cwd, ...resolveChokidarWatchOptions(options.watch) }
  let watchEvents = new EventEmitter()
  watchEvents.on('all', handleWatchEvent)

  let stopPromise: Promise<void> | undefined

  async function stop(signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
    let child = getChild()
    if (state.status === 'restart-scheduled') {
      clearTimeout(state.timer)
    }
    state = { status: 'stopping' }
    clearImmediate(moduleWatchSync)
    moduleWatchSync = undefined
    process.off('SIGINT', onSigint)
    process.off('SIGTERM', onSigterm)

    if (watchEventFlushTimer !== undefined) {
      clearTimeout(watchEventFlushTimer)
    }
    if (browserHmrEventFlushTimer !== undefined) {
      clearTimeout(browserHmrEventFlushTimer)
    }
    clearPendingHotUpdates()
    failedLoadDirectories.clear()
    retainedWatchedDirectories.clear()
    resolveReadyWaiters({ force: true })
    resolvePendingBrowserHmrRequests([])

    stopPromise ??= Promise.resolve()
      .then(() => Promise.all([...directoryWatchers.values()].map((watcher) => watcher.close())))
      .then(() => stopChild(child, { force: true, signal, timeoutMs: options.shutdownTimeoutMs }))
      .then(async () => {
        let channel = await browserHmrEventChannelPromise
        await channel?.close()
      })
      .then(() => {
        resolveRun?.()
      })

    await stopPromise
  }

  function onSigint(): void {
    stop('SIGINT').catch((error: unknown) => console.error(error))
  }

  function onSigterm(): void {
    stop('SIGTERM').catch((error: unknown) => console.error(error))
  }

  let browserHmrFetch = browserHmrEventChannel?.fetch
  let supervisor = {
    ...(browserHmrFetch
      ? {
          fetch(request: Request): Response | null {
            return browserHmrFetch(request)
          },
        }
      : undefined),

    get generation() {
      return serverGeneration
    },

    getBrowserHmrUrl(): string | undefined | Promise<string | undefined> {
      if (options.browserHmrChannel === null) return undefined
      if (browserHmrEventChannel) return browserHmrEventChannel.url
      return getBrowserHmrEventChannel().then((channel) => channel?.url)
    },

    ready,

    start() {
      return new Promise<void>((resolvePromise) => {
        resolveRun = resolvePromise
        spawnChild()

        process.once('SIGINT', onSigint)
        process.once('SIGTERM', onSigterm)
      })
    },

    stop,
  }
  watchEventsBySupervisor.set(supervisor, watchEvents)
  watchedDirectoriesBySupervisor.set(supervisor, directoryWatchers)
  return supervisor
}

interface BrowserHmrEventChannel {
  close(): Promise<void> | void
  fetch?(request: Request): Response | null
  send(payload: HmrEventPayload): void
  url: string
}

interface HmrEventClient {
  close(): void
  send(payload: HmrEventPayload): void
}

const browserHmrHeartbeatIntervalMs = 30_000
const browserHmrConnectedComment = ': connected\n\n'
const browserHmrHeartbeatComment = ': heartbeat\n\n'
const browserHmrEventHeaders = {
  'Cache-Control': 'no-cache',
  'Content-Type': 'text/event-stream; charset=utf-8',
  'X-Accel-Buffering': 'no',
} as const

function createBrowserHmrEventHub(
  waitForReady?: (signal: AbortSignal) => Promise<boolean>,
  getCurrentServerError?: () => HmrEventPayload | undefined,
) {
  let clients = new Set<HmrEventClient>()
  let closed = false

  return {
    get closed() {
      return closed
    },

    connect(
      sink: { close(): void; write(chunk: string): void },
      connectOptions?: { recovery?: boolean },
    ): () => void {
      if (closed) {
        sink.close()
        return () => {}
      }

      let active = true
      let recoveryController: AbortController | undefined
      let heartbeat = setInterval(() => {
        if (!active) return
        sink.write(browserHmrHeartbeatComment)
      }, browserHmrHeartbeatIntervalMs)
      heartbeat.unref()

      let disconnect = () => {
        if (!active) return
        active = false
        clearInterval(heartbeat)
        recoveryController?.abort()
        clients.delete(client)
      }

      let client: HmrEventClient = {
        close() {
          if (!active) return
          disconnect()
          sink.close()
        },
        send(payload) {
          if (!active) return
          sink.write(formatServerSentEvent(payload))
        },
      }

      clients.add(client)
      try {
        sink.write(browserHmrConnectedComment)
      } catch {
        disconnect()
      }

      if (active && !connectOptions?.recovery) {
        let currentError = getCurrentServerError?.()
        if (currentError) {
          try {
            client.send(currentError)
          } catch {
            disconnect()
          }
        }
      }

      if (active && connectOptions?.recovery && waitForReady) {
        recoveryController = new AbortController()
        let { signal } = recoveryController
        waitForReady(signal).then(
          (ready) => {
            if (ready && active && !signal.aborted) {
              client.send({ type: 'server:ready' })
            }
          },
          (error: unknown) => {
            if (!signal.aborted) {
              console.error(error)
              client.close()
            }
          },
        )
      }

      return disconnect
    },

    close() {
      if (closed) return
      closed = true
      for (let client of clients) {
        client.close()
      }
      clients.clear()
    },

    send(payload: HmrEventPayload) {
      for (let client of clients) {
        client.send(payload)
      }
    },
  }
}

export function createBrowserHmrFetchChannel(
  options: { pathname?: string; publicUrl?: string } = {},
  waitForReady?: (signal: AbortSignal) => Promise<boolean>,
  getCurrentServerError?: () => HmrEventPayload | undefined,
): BrowserHmrEventChannel & { fetch(request: Request): Response | null } {
  let pathname = options.pathname ?? defaultBrowserHmrFetchPathname
  let url = options.publicUrl ?? pathname
  let hub = createBrowserHmrEventHub(waitForReady, getCurrentServerError)
  let encoder = new TextEncoder()

  return {
    close() {
      hub.close()
    },

    fetch(request) {
      if (request.method !== 'GET') return null

      let requestUrl = new URL(request.url)
      if (requestUrl.pathname !== pathname) return null

      if (hub.closed) {
        return new Response(null, { status: 204 })
      }

      let recovery = requestUrl.searchParams.has('recovery')
      let disconnect: (() => void) | undefined
      let removeAbortListener: (() => void) | undefined
      let cleanup = () => {
        removeAbortListener?.()
        removeAbortListener = undefined
        disconnect?.()
        disconnect = undefined
      }

      let stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let closeStream = () => {
            cleanup()
            try {
              controller.close()
            } catch {
              // Already closed or cancelled.
            }
          }

          if (request.signal.aborted) {
            closeStream()
            return
          }

          request.signal.addEventListener('abort', closeStream, { once: true })
          removeAbortListener = () => {
            request.signal.removeEventListener('abort', closeStream)
          }
          disconnect = hub.connect(
            {
              close: closeStream,
              write(chunk) {
                try {
                  controller.enqueue(encoder.encode(chunk))
                } catch {
                  closeStream()
                }
              },
            },
            { recovery },
          )
        },
        cancel() {
          cleanup()
        },
      })

      return new Response(stream, {
        headers: browserHmrEventHeaders,
        status: 200,
      })
    },

    send(payload) {
      hub.send(payload)
    },

    url,
  }
}

// TODO(next-major): Remove server mode (`createBrowserHmrEventChannel`, `mode: 'server'`, `host`,
// `port`, and the `'server'`/`'fetch'` shorthands) so fetch mode is the only built-in mode. Make
// `BunHmrRunner.fetch` always present (non-optional) and remove the `run()` overload.
export async function createBrowserHmrEventChannel(
  options: Extract<BrowserHmrChannelOptions, { mode?: 'server' }>,
  waitForReady?: (signal: AbortSignal) => Promise<boolean>,
  getCurrentServerError?: () => HmrEventPayload | undefined,
): Promise<Omit<BrowserHmrEventChannel, 'close'> & { close(): Promise<void> }> {
  let host = options.host ?? '127.0.0.1'
  let pathname = options.pathname ?? defaultBrowserHmrPathname
  let port = options.port ?? 0
  let hub = createBrowserHmrEventHub(waitForReady, getCurrentServerError)
  let server: Server

  server = createServer((request, response) => {
    if (request.url === undefined) {
      response.writeHead(404).end()
      return
    }

    let requestUrl = new URL(request.url, `http://${host}`)

    if (request.method === 'OPTIONS' && requestUrl.pathname === pathname) {
      writeCorsHeaders(response, 204)
      response.end()
      return
    }

    if (request.method !== 'GET' || requestUrl.pathname !== pathname) {
      response.writeHead(404).end()
      return
    }

    response.writeHead(200, {
      'Access-Control-Allow-Origin': '*',
      ...browserHmrEventHeaders,
      Connection: 'keep-alive',
    })
    response.flushHeaders()

    let disconnect = hub.connect(
      {
        close() {
          response.end()
        },
        write(chunk) {
          response.write(chunk)
        },
      },
      { recovery: requestUrl.searchParams.has('recovery') },
    )
    response.once('close', disconnect)
  })

  let serverUrl = await listen(server, {
    host,
    pathname,
    port,
    serverName: 'Bun HMR browser channel',
  })
  let url = options.publicUrl ?? serverUrl

  return {
    async close() {
      hub.close()
      await closeServer(server)
    },

    send(payload) {
      hub.send(payload)
    },

    url,
  }
}

async function listen(
  server: Server,
  options: {
    host: string
    pathname?: string
    port: number
    serverName: string
  },
): Promise<string> {
  return await new Promise<string>((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(options.port, options.host, () => {
      server.off('error', reject)
      let address = server.address()
      if (!isAddressInfo(address)) {
        reject(new Error(`Failed to start ${options.serverName}.`))
        return
      }

      resolvePromise(`http://${options.host}:${address.port}${options.pathname ?? ''}`)
    })
  })
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }
      resolvePromise()
    })
  })
}

function writeCorsHeaders(response: ServerResponse, status: number): void {
  response.writeHead(status, {
    'Access-Control-Allow-Headers': 'Cache-Control',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
  })
}

function formatServerSentEvent(payload: HmrEventPayload): string {
  return `data: ${JSON.stringify(payload)}\n\n`
}

export function resolveChokidarWatchOptions(
  options: BunHmrWatchOptions = {},
): ResolvedChokidarWatchOptions {
  return {
    awaitWriteFinish: {
      pollInterval: 10,
      stabilityThreshold: 10,
    },
    depth: 0,
    ignorePermissionErrors: true,
    ignored: ['**/.git/**', ...(options.ignore ?? [])],
    ignoreInitial: true,
    interval: options.pollInterval ?? 100,
    // Bun's native watcher setup on macOS can block browser HMR channel requests until they time out.
    // https://github.com/oven-sh/bun/issues/34160
    // Before removing or version-gating the macOS polling default, verify a fixed Bun release using
    // the issue's reproduction and a large module graph with native watching. Check that startup
    // completes without blocking browser HMR channel requests and subsequent edits trigger updates.
    usePolling: options.poll ?? (process.platform === 'win32' || process.platform === 'darwin'),
  }
}

export function buildChildProcessArgs(options: {
  browserEventUrl?: string
  entry: string
  entryArgs: Array<string>
  bunArgs: Array<string>
  registerPath: string
  transforms?: readonly string[]
}): Array<string> {
  return [
    ...options.bunArgs,
    `--conditions=${bunHmrCondition}`,
    options.registerPath,
    JSON.stringify({
      entry: options.entry,
      browserEventUrl: options.browserEventUrl,
      transforms: options.transforms ?? [],
    }),
    ...options.entryArgs,
  ]
}

export function buildChildProcessEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...env,
    [bunHmrEnvVar]: '1',
  }
}

function isAddressInfo(value: string | AddressInfo | null): value is AddressInfo {
  return typeof value === 'object' && value !== null && typeof value.port === 'number'
}

function logHotUpdate(reason: string): void {
  console.log(`${styles.green('hmr update')} ${reason}`)
}

function logRestart(reason: string): void {
  console.log(`${styles.yellow('restart')} ${reason}`)
}

function formatChangedPaths(paths: string[], cwd: string): string {
  return [...new Set(paths.map((path) => formatChangedPath(path, cwd)))].join(', ')
}

function formatChangedPath(path: string, cwd: string): string {
  return (relative(cwd, path) || path).replace(/\\/g, '/')
}

async function stopChild(
  child: ChildProcess | undefined,
  options: { force: boolean; signal: NodeJS.Signals; timeoutMs?: number },
) {
  if (child === undefined) return
  if (child.exitCode !== null || child.signalCode !== null) return

  await new Promise<void>((resolvePromise) => {
    let timeout = options.force
      ? setTimeout(() => child.kill('SIGKILL'), options.timeoutMs ?? shutdownTimeoutMs)
      : undefined

    child.once('exit', () => {
      if (timeout !== undefined) clearTimeout(timeout)
      resolvePromise()
    })

    child.kill(options.signal)
  })
}

function isChildMessage(message: unknown): message is ChildMessage {
  if (typeof message !== 'object' || message === null || !('type' in message)) return false

  if (message.type === 'bun-hmr:child:browser-event-emitted') {
    return 'payload' in message && isHmrEventPayload(message.payload)
  }

  if (message.type === 'bun-hmr:child:fatal-error') {
    return 'error' in message && isSerializedChildError(message.error)
  }

  if (message.type === 'bun-hmr:child:readiness-confirmed') {
    return 'requestId' in message && typeof message.requestId === 'number'
  }

  if (message.type === 'bun-hmr:child:browser-hmr-channel-requested') {
    return 'requestId' in message && typeof message.requestId === 'number'
  }

  if (message.type === 'bun-hmr:child:browser-hmr-watch-files-changed') {
    return (
      'id' in message &&
      typeof message.id === 'number' &&
      'delta' in message &&
      isWatchFileDelta(message.delta)
    )
  }

  if (message.type === 'bun-hmr:child:browser-hmr-file-events-handled') {
    return (
      'requestId' in message &&
      typeof message.requestId === 'number' &&
      'events' in message &&
      Array.isArray(message.events) &&
      message.events.every(isBrowserHmrEvent) &&
      (!('error' in message) || typeof message.error === 'string')
    )
  }

  if (message.type === 'bun-hmr:child:hot-module-updated') {
    return (
      'filePath' in message &&
      typeof message.filePath === 'string' &&
      'timestamp' in message &&
      typeof message.timestamp === 'number' &&
      'url' in message &&
      typeof message.url === 'string' &&
      (!('acceptedUrl' in message) || typeof message.acceptedUrl === 'string')
    )
  }

  if (message.type === 'bun-hmr:child:hot-module-invalidated') {
    return (
      'acceptedUrl' in message &&
      typeof message.acceptedUrl === 'string' &&
      (!('message' in message) || typeof message.message === 'string') &&
      'timestamp' in message &&
      typeof message.timestamp === 'number' &&
      'url' in message &&
      typeof message.url === 'string'
    )
  }

  if (message.type === 'bun-hmr:child:server-ready') return true

  if (message.type === 'bun-hmr:child:restart-requested') {
    return !('message' in message) || typeof message.message === 'string'
  }

  if (message.type === 'bun-hmr:child:module-imported') {
    return (
      'depFilePath' in message &&
      typeof message.depFilePath === 'string' &&
      'depUrl' in message &&
      typeof message.depUrl === 'string' &&
      'importerFilePath' in message &&
      typeof message.importerFilePath === 'string' &&
      'importerUrl' in message &&
      typeof message.importerUrl === 'string'
    )
  }

  if (message.type === 'bun-hmr:child:accepted-deps-resolved') {
    return (
      'url' in message &&
      typeof message.url === 'string' &&
      'acceptedDeps' in message &&
      Array.isArray(message.acceptedDeps) &&
      message.acceptedDeps.every((dep) => typeof dep === 'string')
    )
  }

  if (message.type === 'bun-hmr:child:module-load-failed') {
    return 'filePath' in message && typeof message.filePath === 'string'
  }

  if (message.type !== 'bun-hmr:child:module-analyzed') return false

  return (
    'filePath' in message &&
    typeof message.filePath === 'string' &&
    'url' in message &&
    typeof message.url === 'string' &&
    'hmr' in message &&
    isHmrInfo(message.hmr) &&
    'preserveDependencies' in message &&
    typeof message.preserveDependencies === 'boolean'
  )
}

function isBrowserHmrEvent(event: unknown): event is BrowserHmrEvent {
  if (typeof event !== 'object' || event === null || !('type' in event)) return false

  if (event.type === 'update') {
    return (
      'data' in event && isJsonObject(event.data) && isOptionalStringArrayProperty(event, 'files')
    )
  }

  if (event.type === 'reload') {
    return isOptionalStringArrayProperty(event, 'files')
  }

  return false
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return isJsonValue(value) && typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJsonValue(value: unknown, ancestors = new Set<object>()): boolean {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return true
  }
  if (typeof value !== 'object') return false

  let prototype = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return false
  if (ancestors.has(value)) return false

  ancestors.add(value)
  let values = Array.isArray(value) ? value : Object.values(value)
  let valid = values.every((item) => isJsonValue(item, ancestors))
  ancestors.delete(value)
  return valid
}

function isOptionalStringArrayProperty(value: object, property: string): boolean {
  if (!(property in value)) return true

  let candidate = (value as Record<string, unknown>)[property]
  return Array.isArray(candidate) && candidate.every((item) => typeof item === 'string')
}

function isWatchFileDelta(value: unknown): value is { add: string[]; remove: string[] } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'add' in value &&
    Array.isArray(value.add) &&
    value.add.every((item) => typeof item === 'string') &&
    'remove' in value &&
    Array.isArray(value.remove) &&
    value.remove.every((item) => typeof item === 'string')
  )
}

function isHmrInfo(value: unknown): value is ModuleRecord['hmr'] {
  if (typeof value !== 'object' || value === null || !('replaceable' in value)) return false
  if (value.replaceable === false) return true

  return (
    value.replaceable === true &&
    'acceptedDeps' in value &&
    Array.isArray(value.acceptedDeps) &&
    value.acceptedDeps.every((dep) => typeof dep === 'string') &&
    'selfAccepting' in value &&
    typeof value.selfAccepting === 'boolean' &&
    'usesImportMetaHot' in value &&
    typeof value.usesImportMetaHot === 'boolean'
  )
}

function formatUnknownError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isHmrEventPayload(value: unknown): value is HmrEventPayload {
  return (
    typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'
  )
}

function isSerializedChildError(value: unknown, depth = 0): value is SerializedChildError {
  if (depth > 4 || typeof value !== 'object' || value === null) return false
  return (
    'name' in value &&
    typeof value.name === 'string' &&
    'message' in value &&
    typeof value.message === 'string' &&
    (!('stack' in value) || value.stack === undefined || typeof value.stack === 'string') &&
    (!('cause' in value) ||
      value.cause === undefined ||
      isSerializedChildError(value.cause, depth + 1))
  )
}

function deserializeChildError(serialized: SerializedChildError): Error {
  let cause = serialized.cause ? deserializeChildError(serialized.cause) : undefined
  let error = new Error(serialized.message, cause ? { cause } : undefined)
  error.name = serialized.name
  error.stack = serialized.stack ?? `${serialized.name}: ${serialized.message}`
  return error
}

function createServerExitedError(crashed: {
  error?: Error
  exitCode: number | null
  signal: NodeJS.Signals | null
}): HmrServerExitedError {
  return new HmrServerExitedError({
    cause: crashed.error,
    exitCode: crashed.exitCode,
    signal: crashed.signal,
  })
}
