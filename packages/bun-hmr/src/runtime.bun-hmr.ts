import { emitServerReady, getBunHmrRuntime } from './lib/runtime.ts'
import type { BunHmrRuntimeApi } from './lib/runtime-api.ts'
import { bunHmrRuntimeUnavailableError } from './lib/runtime-api.ts'

export type { BrowserHmrChannel } from './lib/browser-events.ts'

const maybeBunHmrRuntime = getBunHmrRuntime()
if (maybeBunHmrRuntime === undefined) {
  throw new Error(bunHmrRuntimeUnavailableError)
}
const bunHmrRuntime = maybeBunHmrRuntime

/**
 * Connects browser asset tooling in this child process to the browser HMR event stream and file
 * watcher owned by its `bun-hmr` parent process.
 *
 * Pass this function as the `hmr` factory for `createAssetServer()`. Each call creates an
 * independent channel that must be closed when its owner shuts down. The returned promise rejects
 * when browser HMR is disabled for the runner.
 *
 * The `remix/bun-hmr/runtime` module itself can only be imported by a process supervised by
 * `bun-hmr`. Use a dynamic import guarded by `process.env.REMIX_BUN_HMR` when the same entry module
 * also runs without HMR supervision.
 *
 * @returns A child-scoped channel for watching browser source files and publishing HMR events.
 */
export const createBrowserHmrChannel: BunHmrRuntimeApi['createBrowserHmrChannel'] =
  async function createBrowserHmrChannel() {
    return await bunHmrRuntime.createBrowserHmrChannel()
  }

/**
 * Notifies the `bun-hmr` parent that this child process is ready to serve requests.
 *
 * Call this after the app server starts listening. After a restart, `bun-hmr` waits for this
 * signal before publishing the browser `server:update` event, preventing clients from refreshing
 * against a server that is not ready yet.
 */
const emitRuntimeServerReady: BunHmrRuntimeApi['emitServerReady'] = emitServerReady
export { emitRuntimeServerReady as emitServerReady }
