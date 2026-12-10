import * as fs from 'node:fs'
import * as path from 'node:path'
import { build } from 'esbuild'
import type { Plugin } from 'esbuild'

import { compileRemixBlocks } from '@remix-run/component-compiler'

let isProduction = process.env.NODE_ENV === 'production'

let remixBlocksPlugin: Plugin = {
  name: 'remix-blocks',
  setup(buildApi) {
    buildApi.onLoad({ filter: /\.tsx$/ }, (args) => {
      let source = fs.readFileSync(args.path, 'utf-8')
      let result = compileRemixBlocks(source, { filename: args.path })
      return {
        contents: result.code,
        loader: 'tsx',
        resolveDir: path.dirname(args.path),
      }
    })
  },
}

await build({
  entryPoints: [path.resolve(import.meta.dirname, '../remix/index.tsx')],
  bundle: true,
  minify: isProduction,
  outfile: path.resolve(import.meta.dirname, 'dist/index.js'),
  format: 'esm',
  tsconfig: path.resolve(import.meta.dirname, '../remix/tsconfig.json'),
  plugins: [remixBlocksPlugin],
})

console.log('Build complete (remix-blocks)')
