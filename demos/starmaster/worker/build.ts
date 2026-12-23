import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'

import { DEFERRED_STYLES } from '../app/ui/styles.ts'

const DEMO_ROOT = path.resolve(import.meta.dirname, '..')
const DIST_CLIENT = path.join(DEMO_ROOT, 'dist/client')
const ASSETS_OUT = path.join(DIST_CLIENT, 'assets')
const META_PATH = path.join(DEMO_ROOT, 'tmp/client-meta.json')

const CLIENT_ENTRIES = [
  'app/actions/public/entry.tsx',
  'app/actions/public/shell-islands.tsx',
  'app/actions/public/analytics-live.tsx',
  'app/actions/public/architecture-tabs.tsx',
  'app/actions/products/public/product-actions.tsx',
  'app/actions/order/public/cart-controls.tsx',
  'app/actions/order-history/public/order-history-live.tsx',
  'app/actions/wishlist/public/wishlist-board.tsx',
]

fs.mkdirSync(ASSETS_OUT, { recursive: true })
fs.mkdirSync(path.dirname(META_PATH), { recursive: true })

// Clean stale JS bundles (keep dist/client/img intact!)
for (let f of fs.readdirSync(ASSETS_OUT)) {
  if (f.endsWith('.js') || f.endsWith('.map')) {
    fs.rmSync(path.join(ASSETS_OUT, f), { force: true })
  }
}

console.log('[build-worker] bundling client islands with esbuild (tree-shaken + split)...')
execFileSync(
  'pnpm',
  [
    'dlx',
    'esbuild',
    ...CLIENT_ENTRIES,
    '--bundle',
    '--splitting',
    '--format=esm',
    '--minify',
    '--target=es2022',
    '--jsx=automatic',
    '--jsx-import-source=remix/component',
    `--outdir=${ASSETS_OUT}`,
    '--entry-names=[name]-[hash]',
    '--chunk-names=chunk-[hash]',
    `--metafile=${META_PATH}`,
  ],
  { cwd: DEMO_ROOT, stdio: 'inherit' },
)

const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8')) as {
  outputs: Record<string, { entryPoint?: string; bytes: number }>
}

const entryUrlBySource: Record<string, string> = {}
let entryScriptHref = ''

for (let [outFile, info] of Object.entries(meta.outputs)) {
  if (!info.entryPoint) continue
  let normalizedEntry = info.entryPoint.replace(/\\/g, '/')
  let relOut = path.relative(DIST_CLIENT, path.resolve(DEMO_ROOT, outFile)).replace(/\\/g, '/')
  let publicUrl = `/${relOut}`
  entryUrlBySource[normalizedEntry] = publicUrl
  if (normalizedEntry.endsWith('app/actions/public/entry.tsx')) {
    entryScriptHref = publicUrl
  }
}

if (!entryScriptHref) {
  throw new Error('Failed to locate bundled entry.tsx output URL')
}

// Write static CSS, favicons, and Cloudflare Pages/Workers _headers
fs.writeFileSync(path.join(DIST_CLIENT, 'styles.css'), DEFERRED_STYLES, 'utf8')
const favicon = fs.readFileSync(path.join(DEMO_ROOT, 'public/favicon.svg'), 'utf8')
fs.writeFileSync(path.join(DIST_CLIENT, 'favicon.svg'), favicon, 'utf8')
fs.writeFileSync(path.join(DIST_CLIENT, 'favicon.ico'), favicon, 'utf8')
fs.writeFileSync(
  path.join(DIST_CLIENT, '_headers'),
  `/assets/*
  Cache-Control: public, max-age=31536000, immutable

/img/*
  Content-Type: image/webp
  Cache-Control: public, max-age=31536000, immutable

/styles.css
  Cache-Control: public, max-age=31536000, immutable

/favicon.svg
  Cache-Control: public, max-age=31536000, immutable

/favicon.ico
  Content-Type: image/svg+xml
  Cache-Control: public, max-age=31536000, immutable
`,
  'utf8',
)

console.log('[build-worker] client manifest:', entryUrlBySource)

// Now bundle the Cloudflare Worker itself into dist/worker.js, rewriting import.meta.url inside
// app/**/public/*.tsx to the exact pre-bundled fingerprinted /assets/<name>-<hash>.js URLs!
const pluginScript = `
import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'

const DEMO_ROOT = ${JSON.stringify(DEMO_ROOT)}
const ENTRY_MAP = ${JSON.stringify(entryUrlBySource)}
const ENTRY_SCRIPT_HREF = ${JSON.stringify(entryScriptHref)}

function findEsbuildModulePath() {
  for (let dir of (process.env.PATH ?? '').split(path.delimiter)) {
    let bin = path.join(dir, 'esbuild')
    if (fs.existsSync(bin)) {
      // bin is inside <pkg>/node_modules/.bin/esbuild -> sibling <pkg>/node_modules/esbuild/lib/main.js
      let pkgEntry = path.resolve(dir, '../esbuild/lib/main.js')
      if (fs.existsSync(pkgEntry)) return pkgEntry
    }
  }
  throw new Error('Could not locate esbuild module in PATH')
}

const clientEntryUrlPlugin = {
  name: 'rewrite-client-entry-urls',
  setup(build) {
    build.onLoad({ filter: /\\/public\\/.*\\.tsx$/ }, async (args) => {
      let rel = path.relative(DEMO_ROOT, args.path).replace(/\\\\/g, '/')
      let publicUrl = ENTRY_MAP[rel]
      if (!publicUrl) return null
      let source = await fs.promises.readFile(args.path, 'utf8')
      let rewritten = source.replace(
        /^(export const \\w+ = clientEntry\\(\\s*)import\\.meta\\.url/gm,
        '$1' + JSON.stringify(publicUrl),
      )
      return { contents: rewritten, loader: 'tsx' }
    })
  },
}

let esbuild = await import(pathToFileURL(findEsbuildModulePath()).href)
await esbuild.build({
  entryPoints: [path.join(DEMO_ROOT, 'worker/entry.tsx')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['workerd', 'worker', 'browser', 'import'],
  target: 'es2022',
  keepNames: true,
  minify: true,
  jsx: 'automatic',
  jsxImportSource: 'remix/component',
  define: {
    __ENTRY_SCRIPT_HREF__: JSON.stringify(ENTRY_SCRIPT_HREF),
  },
  external: ['node:*'],
  outfile: path.join(DEMO_ROOT, 'dist/worker.js'),
  plugins: [clientEntryUrlPlugin],
})
console.log('[build-worker] bundled dist/worker.js')
`

const tmpBuilder = path.join(DEMO_ROOT, 'tmp/bundle-worker.mjs')
fs.writeFileSync(tmpBuilder, pluginScript, 'utf8')
console.log('[build-worker] bundling Cloudflare Worker -> dist/worker.js...')
execFileSync('pnpm', ['dlx', '--package=esbuild', 'node', tmpBuilder], {
  cwd: DEMO_ROOT,
  stdio: 'inherit',
})
console.log('[build-worker] build complete!')
