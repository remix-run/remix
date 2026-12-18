import { build } from 'esbuild'

let isProfile = process.env.PROFILE === '1'

await build({
  entryPoints: ['index.ts'],
  bundle: true,
  minify: !isProfile,
  outfile: 'dist/index.js',
  format: 'esm',
  define: { 'process.env.NODE_ENV': '"production"' },
})
