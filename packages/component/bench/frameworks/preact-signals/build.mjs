import { build } from 'esbuild'

let isProfile = process.env.PROFILE === '1'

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
    entryPoints: ['ssr.tsx'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    outfile: 'dist/ssr.mjs',
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
])
