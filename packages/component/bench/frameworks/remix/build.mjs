import * as fs from 'node:fs'
import * as path from 'node:path'
import { build } from 'esbuild'

let isProfile = process.env.PROFILE === '1'

for (let file of fs.existsSync('dist') ? fs.readdirSync('dist') : []) {
  if (file.startsWith('chunk-') && file.endsWith('.js')) {
    fs.unlinkSync(path.join('dist', file))
  }
}

await Promise.all([
  build({
    entryPoints: ['index.tsx'],
    bundle: true,
    minify: !isProfile,
    outfile: 'dist/index.js',
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
  build({
    entryPoints: ['hydrate.tsx'],
    bundle: true,
    minify: !isProfile,
    outfile: 'dist/hydrate.js',
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
  build({
    entryPoints: {
      'hydrate-islands': 'islands-client.tsx',
      'islands-entries': 'islands-entries.tsx',
    },
    bundle: true,
    minify: !isProfile,
    splitting: true,
    outdir: 'dist',
    format: 'esm',
    entryNames: '[name]',
    chunkNames: 'chunk-[hash]',
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
  build({
    entryPoints: ['ssr.tsx'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    outfile: 'dist/ssr.mjs',
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
  build({
    entryPoints: ['islands-server.tsx'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    outfile: 'dist/ssr-islands.mjs',
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
])
