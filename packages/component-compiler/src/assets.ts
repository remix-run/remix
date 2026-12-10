/**
 * Creates a `remix/assets` loader that compiles Remix component modules for the zero-VDOM client runtime.
 *
 * Add the returned loader to `createAssetServer({ scripts: { loaders } })`.
 *
 * @param options Optional compiler options forwarded to `compileRemixBlocks`.
 * @returns A module loader that runs the Remix client block compiler.
 */
export {
  createAssetsComponentCompilerLoader as componentCompiler,
  type ComponentCompilerLoaderOptions,
} from './lib/loaders.ts'
