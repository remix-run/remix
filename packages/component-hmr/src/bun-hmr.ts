/**
 * `remix/bun-hmr` source transform that instruments Remix component modules for server HMR.
 *
 * Pass `'remix/component-hmr/bun-hmr'` in `run('./server.ts', { transforms: [...] })`. Modules
 * outside the app or without safe component HMR boundaries pass through unchanged.
 */
export { transformComponentsForBunHmr as default } from './lib/loaders.ts'
