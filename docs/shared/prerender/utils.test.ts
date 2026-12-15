import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import type { TestContext } from 'remix/test'

import { rewriteExtensionsToJs, writeResult } from './utils.ts'

async function createTempDir(t: TestContext): Promise<string> {
  let outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-docs-prerender-'))
  t.after(() => fs.rm(outputDir, { recursive: true, force: true }))
  return outputDir
}

describe('writeResult()', () => {
  it('rewrites TypeScript extensions in dynamic imports', async (t) => {
    let outputDir = await createTempDir(t)
    let response = new Response(
      `export let quoted = import('./quoted.ts')
export let template = import(\`./template.ts\`)
`,
      { headers: { 'Content-Type': 'application/javascript' } },
    )

    await writeResult(outputDir, '/entry.ts', '/entry.ts', response)

    assert.equal(
      await fs.readFile(path.join(outputDir, 'entry.js'), 'utf8'),
      `export let quoted = import('./quoted.js')
export let template = import(\`./template.js\`)
`,
    )
  })

  it('writes URL-encoded paths to decoded file paths', async (t) => {
    let outputDir = await createTempDir(t)
    let response = new Response('export let value = 1', {
      headers: { 'Content-Type': 'application/javascript' },
    })

    await writeResult(
      outputDir,
      '/assets/npm/.pnpm/pkg%402.0.0/index.ts',
      '/assets/npm/.pnpm/pkg%402.0.0/index.ts',
      response,
    )

    assert.equal(
      await fs.readFile(path.join(outputDir, 'assets/npm/.pnpm/pkg@2.0.0/index.js'), 'utf8'),
      'export let value = 1',
    )
  })

  it('skips 204 No Content responses without writing a file', async (t) => {
    let outputDir = await createTempDir(t)
    t.mock.method(console, 'warn', () => {})

    await writeResult(outputDir, '/empty', '/empty/index.html', new Response(null, { status: 204 }))

    await assert.rejects(() => fs.access(path.join(outputDir, 'empty', 'index.html')), {
      code: 'ENOENT',
    })
  })
})

describe('rewriteExtensionsToJs()', () => {
  it('rewrites script and link extensions while preserving anchor hrefs, code blocks, and comments', () => {
    let input = [
      '<link rel="modulepreload" href="/assets/entry.tsx?v=1" />',
      '<script type="module" src="/assets/app.ts"></script>',
      '<script type="application/json">{"moduleUrl":"/assets/widget.tsx"}</script>',
      '<!-- rmx:h:0 --><a href="https://github.com/remix-run/remix/blob/main/demo.tsx">View Source</a><!-- /rmx:h -->',
      '<pre><code>import "./example.ts"</code></pre>',
    ].join('')

    assert.equal(
      rewriteExtensionsToJs(input),
      [
        '<link rel="modulepreload" href="/assets/entry.js?v=1" />',
        '<script type="module" src="/assets/app.js"></script>',
        '<script type="application/json">{"moduleUrl":"/assets/widget.js"}</script>',
        '<!-- rmx:h:0 --><a href="https://github.com/remix-run/remix/blob/main/demo.tsx">View Source</a><!-- /rmx:h -->',
        '<pre><code>import "./example.ts"</code></pre>',
      ].join(''),
    )
  })
})
