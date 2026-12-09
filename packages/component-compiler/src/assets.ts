/**
 * Creates a `remix/assets` loader that compiles Remix component modules for the zero-VDOM client runtime.
 *
 * Add the returned loader to `createAssetServer({ scripts: { loaders } })`.
 *
 * @returns A module loader that runs the Remix client block compiler.
 */
export { createAssetsComponentCompilerLoader as componentCompiler } from './lib/loaders.ts'
