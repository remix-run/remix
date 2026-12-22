import * as fs from 'node:fs/promises'
import { build } from 'esbuild'
import { compile } from 'svelte/compiler'

let isProfile = process.env.PROFILE === '1'

function sveltePlugin(generate) {
  return {
    name: `svelte-${generate}`,
    setup(pluginBuild) {
      pluginBuild.onLoad({ filter: /\.svelte$/ }, async (args) => {
        let source = await fs.readFile(args.path, 'utf8')
        let result = compile(source, {
          filename: args.path,
          generate,
          dev: false,
          css: 'injected',
        })
        return {
          contents: result.js.code,
          loader: 'js',
          warnings: result.warnings
            .filter((w) => !w.code.startsWith('a11y_') && w.code !== 'state_referenced_locally')
            .map((w) => ({
              text: w.message,
              location: w.start
                ? { file: args.path, line: w.start.line, column: w.start.column }
                : undefined,
            })),
        }
      })
    },
  }
}

await Promise.all([
  build({
    entryPoints: ['index.ts'],
    bundle: true,
    minify: !isProfile,
    outfile: 'dist/index.js',
    format: 'esm',
    conditions: ['browser', 'svelte', 'import'],
    plugins: [sveltePlugin('client')],
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
  build({
    entryPoints: ['hydrate.ts'],
    bundle: true,
    minify: !isProfile,
    outfile: 'dist/hydrate.js',
    format: 'esm',
    conditions: ['browser', 'svelte', 'import'],
    plugins: [sveltePlugin('client')],
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
  build({
    entryPoints: ['ssr.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    conditions: ['node', 'svelte', 'import'],
    packages: 'external',
    outfile: 'dist/ssr.mjs',
    plugins: [sveltePlugin('server')],
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
])
