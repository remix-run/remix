import * as crypto from 'node:crypto'
import * as fs from 'node:fs/promises'
import { build } from 'esbuild'
import { compileScript, parse } from '@vue/compiler-sfc'

let isProfile = process.env.PROFILE === '1'

function vuePlugin(ssr) {
  return {
    name: `vue-${ssr ? 'ssr' : 'client'}`,
    setup(pluginBuild) {
      pluginBuild.onLoad({ filter: /\.vue$/ }, async (args) => {
        let source = await fs.readFile(args.path, 'utf8')
        let { descriptor, errors } = parse(source, { filename: args.path })
        if (errors.length > 0) {
          return {
            errors: errors.map((e) => ({ text: e.message })),
          }
        }
        let id = crypto.createHash('sha256').update(args.path).digest('hex').slice(0, 8)
        let compiled = compileScript(descriptor, {
          id,
          inlineTemplate: true,
          templateOptions: {
            ssr,
          },
        })
        return {
          contents: compiled.content,
          loader: 'js',
        }
      })
    },
  }
}

let vueDefines = {
  'process.env.NODE_ENV': '"production"',
  __VUE_OPTIONS_API__: 'false',
  __VUE_PROD_DEVTOOLS__: 'false',
  __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
}

await Promise.all([
  build({
    entryPoints: ['index.ts'],
    bundle: true,
    minify: !isProfile,
    outfile: 'dist/index.js',
    format: 'esm',
    plugins: [vuePlugin(false)],
    define: vueDefines,
  }),
  build({
    entryPoints: ['hydrate.ts'],
    bundle: true,
    minify: !isProfile,
    outfile: 'dist/hydrate.js',
    format: 'esm',
    plugins: [vuePlugin(false)],
    define: vueDefines,
  }),
  build({
    entryPoints: ['ssr.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    outfile: 'dist/ssr.mjs',
    plugins: [vuePlugin(true)],
    define: vueDefines,
  }),
])
