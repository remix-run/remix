import { realpathSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isAbsolute, resolve } from 'node:path'
import process from 'node:process'

import { createServerExitedResponse } from './error-page.ts'
import { createHmrSupervisor, HmrServerExitedError } from './runner.ts'
import type { HmrReadyOptions } from './runner.ts'

export { HmrServerExitedError } from './runner.ts'
export type { HmrReadyOptions } from './runner.ts'

/**
 * Options for running a Bun entry module with HMR supervision.
 */
export interface RunOptions {
  /**
   * Configures the parent-owned EventSource channel used to coordinate browser HMR, or disables it
   * with `false`. Pass `'fetch'` (or `{ mode: 'fetch', ... }`) to handle the stream through
   * `runner.fetch(request)` instead of starting a separate HTTP server. Enabled with default
   * standalone server options when omitted or set to `true`.
   */
  browserHmrChannel?: boolean | 'server' | 'fetch' | BrowserHmrChannelOptions
  /** Working directory used to resolve the entry path and relative watch options. (`process.cwd()`) */
  cwd?: string
  /** Arguments passed to the entry module after the entry path. */
  entryArgs?: readonly string[]
  /** Complete environment for the child process. (`process.env`) */
  env?: NodeJS.ProcessEnv
  /** Arguments passed to the child runtime before the entry path. Used with Bun. */
  bunArgs?: readonly string[]
  /**
   * Module specifiers or file paths whose default exports transform ES module source, applied in
   * array order. Relative paths and package specifiers resolve from `cwd`. Modules are imported in
   * the supervised child process.
   */
  transforms?: readonly string[]
  /** File watching options for the supervised process. */
  watch?: BunHmrWatchOptions
}

/**
 * Browser HMR event stream options hosted by the parent process.
 */
export type BrowserHmrChannelOptions =
  | {
      /** Host a standalone HTTP server for the browser HMR event stream. (`'server'`) */
      mode?: 'server'
      /** Hostname for the browser HMR event server. (`'127.0.0.1'`) */
      host?: string
      /** Port for the browser HMR event server. Uses an available ephemeral port when omitted. */
      port?: number
      /** URL pathname for the browser HMR event stream. (`'/hmr'`) */
      pathname?: string
      /**
       * Public URL or path advertised to browser HMR clients (for example `'/hmr'` when an
       * external reverse proxy routes that path to this server). Defaults to the server's
       * `http://<host>:<port><pathname>` URL.
       */
      publicUrl?: string
    }
  | {
      /**
       * Serve the browser HMR event stream through `runner.fetch()` on the same origin instead
       * of starting a separate HTTP server.
       */
      mode: 'fetch'
      /** URL pathname matched by `runner.fetch()`. (`'/__remix_hmr'`) */
      pathname?: string
      /**
       * Public URL or path advertised to browser HMR clients. Defaults to `pathname`.
       */
      publicUrl?: string
    }

/**
 * File watching options for a Bun HMR runner.
 */
export interface BunHmrWatchOptions {
  /**
   * Ignore matching glob patterns or file paths. Relative values are resolved
   * from the runner's `cwd`.
   */
  ignore?: readonly string[]
  /**
   * Use polling instead of native filesystem events. Defaults to `true` on
   * macOS and Windows, and `false` elsewhere.
   */
  poll?: boolean
  /**
   * Polling interval in milliseconds when `poll` is enabled. Defaults to `100`.
   */
  pollInterval?: number
}

/**
 * Handle returned by {@link run} for controlling the supervised process.
 */
export interface BunHmrRunner {
  /**
   * Stops the runner and waits for the child process to exit.
   *
   * @returns A promise that resolves once the runner has stopped.
   */
  close(): Promise<void>
  /**
   * Handles HTTP requests owned by the HMR runner, such as the browser HMR event stream when
   * `browserHmrChannel` is configured with `mode: 'fetch'`.
   *
   * Present only when the runner owns HTTP endpoints to serve (such as `mode: 'fetch'`). Returns
   * `null` for requests it does not handle so callers can fall through to their app or proxy fetch
   * handler.
   *
   * @param request Incoming HTTP request.
   * @returns A `Response` if handled by the runner, or `null` otherwise.
   */
  fetch?(request: Request): Response | null
  /**
   * Current server generation, incremented after every accepted hot update or process restart.
   */
  readonly generation: number
  // TODO(next-major): Once server mode is removed, make `getBrowserHmrUrl` non-optional and
  // synchronous (or replace it with `readonly browserHmrUrl?: string`) and remove the `run()`
  // overloads that narrow its return type.
  /**
   * Gets or starts the parent-owned browser HMR channel, including before the child is ready.
   *
   * Returns a string synchronously in `'fetch'` mode, `undefined` when browser HMR is disabled,
   * or a promise when starting a standalone `'server'` mode event server on demand.
   *
   * @returns The event stream URL, or `undefined` when browser HMR is disabled.
   */
  getBrowserHmrUrl?(): string | undefined | Promise<string | undefined>
  /**
   * Waits until the latest update or restart has settled and the current child process is ready.
   *
   * If the app uses `emitServerReady()`, restart readiness also waits for that signal.
   * An already-ready child confirms liveness before the wait resolves.
   *
   * @param options Cancellation and optional rejection when the child exits unexpectedly.
   * @returns A promise that resolves when the latest requested generation is ready.
   */
  ready(options?: HmrReadyOptions): Promise<void>
}

type HmrReadyFetchRetryContext = {
  /** Child process lifecycle generation that handled the fetch attempt. */
  generation: number
  /** Request passed to the wrapped fetch handler. */
  request: Request
} & (
  | {
      /** Error thrown by the wrapped fetch handler. */
      error: unknown
      /** Response is absent when the wrapped fetch handler throws. */
      response?: never
    }
  | {
      /** Error is absent when the wrapped fetch handler returns a response. */
      error?: never
      /** Response returned by the wrapped fetch handler. */
      response: Response
    }
)

/**
 * Options for {@link createHmrReadyFetch}.
 */
export interface HmrReadyFetchOptions {
  // TODO(next-major): Default `errorPage` to `true`.
  /**
   * Returns a 503 error page for document navigations when the child exits unexpectedly,
   * displaying the captured server error when available. Navigations are identified by
   * `Sec-Fetch-Mode: navigate`. GET navigations reload automatically once a replacement server
   * is ready when browser HMR is enabled. Asset and fetch requests keep waiting for a healthy
   * server, including after a crash. Normal starts and restarts still wait for readiness. (`false`)
   */
  errorPage?: boolean
  /**
   * Determines whether a response or thrown error should be retried if the
   * runner moves to a new generation while the request is in flight. Defaults
   * to retrying `GET` and `HEAD` requests when the fetch throws or returns
   * `502`, `503`, or `504`.
   */
  shouldRetry?: (context: HmrReadyFetchRetryContext) => boolean | Promise<boolean>
}

/**
 * Wraps a fetch handler so requests wait for the current HMR generation to be ready.
 *
 * If the wrapped fetch handler returns a retryable response or throws a retryable error, the
 * request is attempted again only when the runner moved to a new generation while the request was
 * in flight.
 *
 * @param runner HMR runner that controls server readiness.
 * @param fetch Fetch handler to call once the runner is ready.
 * @param options Retry behavior for responses and thrown errors.
 * @returns A fetch handler that waits for HMR readiness before forwarding requests.
 */
export function createHmrReadyFetch(
  runner: BunHmrRunner,
  fetch: (request: Request) => Response | Promise<Response>,
  options: HmrReadyFetchOptions = {},
): (request: Request) => Promise<Response> {
  let shouldRetry = options.shouldRetry ?? shouldRetrySafeUnavailableRequest

  async function fetchWhenReady(
    request: Request,
    readyOptions: HmrReadyOptions | undefined,
  ): Promise<Response> {
    while (true) {
      await runner.ready(readyOptions)
      let generation = runner.generation

      try {
        let response = await fetch(request)

        if (!(await shouldRetry({ generation, request, response }))) {
          return response
        }

        await runner.ready(readyOptions)
        if (runner.generation !== generation) continue
        return response
      } catch (error) {
        await runner.ready(readyOptions)
        if (
          runner.generation !== generation &&
          (await shouldRetry({ error, generation, request }))
        ) {
          continue
        }
        throw error
      }
    }
  }

  return async (request) => {
    let readyOptions = options.errorPage
      ? {
          rejectOnCrash: request.headers.get('Sec-Fetch-Mode') === 'navigate',
          signal: request.signal,
        }
      : undefined
    try {
      return await fetchWhenReady(request, readyOptions)
    } catch (error) {
      if (!readyOptions?.rejectOnCrash || !(error instanceof HmrServerExitedError)) throw error
      let crashGeneration = runner.generation
      let eventUrl = request.method === 'GET' ? await runner.getBrowserHmrUrl?.() : undefined
      return createServerExitedResponse(request, eventUrl, error, crashGeneration)
    }
  }
}

/**
 * Starts a Bun entry module in a supervised child process and watches its loaded module graph.
 *
 * Accepted module changes are applied in place. Unaccepted changes restart the child. The returned
 * handle exposes readiness across both paths and closes the watcher, child process, and browser HMR
 * event server when stopped. The runtime that calls `run()` also runs the supervised app.
 *
 * @param entry Entry module path, resolved from `options.cwd`.
 * @param options Runner options.
 * @returns A runner handle for the supervised process.
 */
export function run(
  entry: string,
  options: RunOptions & {
    browserHmrChannel: 'fetch' | Extract<BrowserHmrChannelOptions, { mode: 'fetch' }>
  },
): Omit<BunHmrRunner, 'fetch' | 'getBrowserHmrUrl'> & {
  fetch(request: Request): Response | null
  getBrowserHmrUrl(): string
}
export function run(
  entry: string,
  options: RunOptions & {
    browserHmrChannel: false
  },
): Omit<BunHmrRunner, 'getBrowserHmrUrl'> & {
  getBrowserHmrUrl(): undefined
}
export function run(
  entry: string,
  options?: RunOptions,
): Omit<BunHmrRunner, 'getBrowserHmrUrl'> & {
  getBrowserHmrUrl(): string | undefined | Promise<string | undefined>
}
export function run(entry: string, options: RunOptions = {}): BunHmrRunner {
  if (!process.versions.bun) throw new Error('bun-hmr must be run with Bun')
  if (options.bunArgs?.some((arg) => arg === '--hot' || arg === '--watch')) {
    throw new Error('bun-hmr manages reloads. Remove --hot and --watch from bunArgs.')
  }
  let cwd = realpathSync(options.cwd ?? process.cwd())
  let supervisor = createHmrSupervisor({
    browserHmrChannel: normalizeBrowserHmrChannelOptions(options.browserHmrChannel),
    cwd,
    entry,
    entryArgs: [...(options.entryArgs ?? [])],
    env: options.env ?? process.env,
    bunArgs: [...(options.bunArgs ?? [])],
    transforms: (options.transforms ?? []).map((specifier) =>
      resolveTransformSpecifier(specifier, cwd),
    ),
    registerPath: resolveRegisterPath(),
    watch: options.watch,
  })

  let closed = supervisor.start()
  closed.catch((error: unknown) => {
    console.error(error)
  })

  let supervisorFetch = supervisor.fetch

  return {
    close() {
      return supervisor.stop()
    },

    ...(supervisorFetch
      ? {
          fetch(request: Request) {
            return supervisorFetch(request)
          },
        }
      : undefined),

    get generation() {
      return supervisor.generation
    },

    getBrowserHmrUrl() {
      return supervisor.getBrowserHmrUrl()
    },

    ready(options) {
      return supervisor.ready(options)
    },
  }
}

function shouldRetrySafeUnavailableRequest({
  request,
  response,
}: HmrReadyFetchRetryContext): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false

  return (
    response === undefined ||
    response.status === 502 ||
    response.status === 503 ||
    response.status === 504
  )
}

function normalizeBrowserHmrChannelOptions(
  options: RunOptions['browserHmrChannel'],
): BrowserHmrChannelOptions | null {
  // TODO(next-major): Once fetch mode is the only mode, simplify `BrowserHmrChannelOptions` to
  // `{ pathname?: string; publicUrl?: string }` and remove `mode` / `'server'` / `'fetch'`
  // handling. Also consider replacing `publicUrl` with `publicOrigin` + `publicPathname` (where
  // `publicPathname` defaults to `pathname`): in `1.x`, `publicUrl` kept server and fetch modes
  // uniform, but in a fetch-only API `publicOrigin` avoids repeating the pathname or knowing the
  // `'/__remix_hmr'` default when hosting `runner.fetch()` on a separate port.
  if (options === false) return null
  if (options === undefined || options === true || options === 'server') return {}
  if (options === 'fetch') return { mode: 'fetch' }

  if (options.pathname !== undefined && !options.pathname.startsWith('/')) {
    throw new TypeError(
      `Invalid browser HMR channel pathname: ${options.pathname} (must start with '/')`,
    )
  }

  if (options.publicUrl !== undefined && options.publicUrl.trim() === '') {
    throw new TypeError('Invalid browser HMR channel publicUrl: must be a non-empty string')
  }

  if (options.mode !== 'fetch' && options.port !== undefined) {
    assertValidPort(options.port)
  }

  return options
}

function resolveTransformSpecifier(specifier: string, cwd: string): string {
  if (specifier.startsWith('file:')) return specifier
  if (isAbsolute(specifier) || /^\.\.?(?:[\\/]|$)/.test(specifier)) {
    return pathToFileURL(resolve(cwd, specifier)).href
  }
  return specifier
}

function resolveRegisterPath(): string {
  let extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js'

  return fileURLToPath(new URL(`../register.${extension}`, import.meta.url))
}

function assertValidPort(port: number): void {
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new TypeError(`Invalid browser HMR channel port: ${port}`)
  }
}
