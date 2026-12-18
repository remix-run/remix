import process from 'node:process'

import { hasNodeHmrParentProcess } from './process-state.ts'

export const defaultBrowserHmrPathname = '/hmr'
export const defaultBrowserHmrFetchPathname = '/__remix_hmr'

/** Value that can be serialized as JSON for delivery to browser HMR clients. */
export type BrowserHmrData =
  | null
  | boolean
  | number
  | string
  | BrowserHmrData[]
  | { [key: string]: BrowserHmrData }

/**
 * Event payload sent to browser HMR clients.
 */
export interface HmrEventPayload {
  /** Event type string consumed by browser HMR clients. */
  type: string
  [key: string]: BrowserHmrData
}

/**
 * Browser HMR event emitted to connected clients.
 */
export type BrowserHmrEvent =
  | {
      /** Consumer-owned data keyed by a stable, versioned namespace. */
      data: Record<string, BrowserHmrData>
      /** Absolute source file paths that triggered this update. */
      files?: string[]
      /** Browser update event. */
      type: 'update'
    }
  | {
      /** Absolute source file paths that could not be handled in place. */
      files?: string[]
      /** Browser reload event. */
      type: 'reload'
    }

/**
 * File watcher event reported to a browser HMR channel.
 */
export type BrowserHmrFileEvent = {
  /** Filesystem operation observed by the parent watcher. */
  event: 'add' | 'change' | 'unlink'
  /** Absolute path of the source file that changed. */
  filePath: string
}

/**
 * Handles file events and returns browser HMR events to emit.
 *
 * @param events File additions, changes, and removals reported together by the parent watcher.
 * @returns Browser events to publish in their returned order.
 */
export type BrowserHmrFileEventHandler = (
  events: readonly BrowserHmrFileEvent[],
) => Promise<readonly BrowserHmrEvent[]>

/**
 * Watched file delta for a browser HMR channel.
 */
export interface BrowserHmrWatchedFileDelta {
  /** Absolute source file paths newly required by this channel. */
  add: readonly string[]
  /** Absolute source file paths no longer required by this channel. */
  remove: readonly string[]
}

/**
 * In-memory session store shared across dev server restarts within a single `node-hmr` supervisor
 * session. Cleared when the supervisor stops; nothing is written to disk.
 */
export interface BrowserHmrSessionData {
  /** Deletes the stored value for `key` from the current HMR session. */
  delete(key: string): void
  /** Returns the value stored for `key` in the current HMR session, or `undefined`. */
  get(key: string): BrowserHmrData | undefined
  /** Stores a JSON-serializable value for `key` in memory for the current HMR session. */
  set(key: string, value: BrowserHmrData): void
}

/**
 * Child-process bridge between browser asset tooling and the parent `node-hmr` runtime.
 *
 * The channel contributes files to the parent's shared watcher and converts matching file changes
 * into browser update or reload events. Close it when its owning asset server shuts down.
 */
export interface BrowserHmrChannel {
  /** URL or path of the parent-owned EventSource endpoint for browser HMR clients. */
  readonly url: string
  /** Closes this channel, unregisters its handlers, and removes its files from the parent watcher. */
  close(): void
  /**
   * Registers a handler that converts matching watcher events into events for browser clients.
   *
   * Multiple handlers may be registered; their returned browser events are concatenated. Calling
   * the returned cleanup function stops invoking this handler without closing the channel.
   *
   * @param handler Callback that maps a batch of file changes to browser HMR events.
   * @returns A cleanup function that unregisters only this handler.
   */
  onFileEvents(handler: BrowserHmrFileEventHandler): () => void
  /**
   * Optional in-memory key/value store scoped to the current HMR supervisor session, surviving
   * child process restarts and hot reloads until the supervisor stops.
   */
  readonly sessionData?: BrowserHmrSessionData
  /**
   * Adds and removes absolute file paths from the parent process's watcher for this channel.
   *
   * Paths remain watched until removed by a later delta or until the channel is closed. Repeated
   * additions and removals are idempotent.
   *
   * @param delta Files to add and remove from the watcher.
   */
  updateWatchedFiles(delta: BrowserHmrWatchedFileDelta): void
}

export function sendHmrEventPayload(payload: HmrEventPayload): void {
  if (!hasNodeHmrParentProcess()) return

  process.send?.({
    payload,
    type: 'node-hmr:child:browser-event-emitted',
  })
}
