import { build, context } from 'esbuild'
import { solidPlugin } from 'esbuild-plugin-solid'

let isProfile = process.env.PROFILE === '1'
let isWatch = process.argv.includes('--watch')

let csrOptions = {
  entryPoints: ['index.tsx'],
  bundle: true,
  outfile: 'dist/index.js',
  format: 'esm',
  plugins: [solidPlugin()],
  minify: !isProfile,
  define: { 'process.env.NODE_ENV': '"production"' },
}

if (isWatch) {
  let ctx = await context(csrOptions)
  await ctx.watch()
  console.log('Watching...')
} else {
  await Promise.all([
    build(csrOptions),
    build({
      entryPoints: ['hydrate.tsx'],
      bundle: true,
      outfile: 'dist/hydrate.js',
      format: 'esm',
      plugins: [solidPlugin({ solid: { generate: 'dom', hydratable: true } })],
      minify: !isProfile,
      define: { 'process.env.NODE_ENV': '"production"' },
    }),
    build({
      entryPoints: ['ssr.tsx'],
      bundle: true,
      outfile: 'dist/ssr.mjs',
      format: 'esm',
      platform: 'node',
      conditions: ['node', 'import'],
      packages: 'external',
      plugins: [solidPlugin({ solid: { generate: 'ssr', hydratable: true } })],
      define: { 'process.env.NODE_ENV': '"production"' },
    }),
  ])
  console.log('Build complete')
}
