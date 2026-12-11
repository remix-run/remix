import type { BrowserHmrChannel } from './browser-events.ts'

export interface BunHmrRuntimeApi {
  createBrowserHmrChannel(): Promise<BrowserHmrChannel>
  emitServerReady(): void
}

export const bunHmrRuntimeUnavailableError =
  'The bun-hmr/runtime API is only available when running inside bun-hmr'
