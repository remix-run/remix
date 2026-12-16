import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as assert from 'remix/assert'
import { describe, it, type TestContext } from 'remix/test'

import { renderMarkdownFile, type DocFile } from './markdown.ts'

describe('renderMarkdownFile()', () => {
  it('adds linked heading IDs and collects h2 and h3 headings for the table of contents', async (t) => {
    let result = await renderMarkdown(
      t,
      '# API Name\n\n## Summary\n\n### Detail\n\n## Summary\n\n## `Code` and *emphasis*\n',
    )

    assert.match(result.html, /<h1 id="api-name">/)
    assert.match(result.html, /class="docs-heading-link" href="#summary"/)
    assert.deepEqual(result.headings, [
      { id: 'summary', depth: 2, title: 'Summary', titleHtml: 'Summary' },
      { id: 'detail', depth: 3, title: 'Detail', titleHtml: 'Detail' },
      { id: 'summary-1', depth: 2, title: 'Summary', titleHtml: 'Summary' },
      {
        id: 'code-and-emphasis',
        depth: 2,
        title: 'Code and emphasis',
        titleHtml: '<code>Code</code> and <em>emphasis</em>',
      },
    ])
  })

  it('renders highlighted code blocks with the shared copy contract', async (t) => {
    let result = await renderMarkdown(t, '```ts\nlet count = 1\n```\n')

    assert.match(result.html, /<div class="docs-code-block" data-code-block="">/)
    assert.match(result.html, /<pre class="shiki shiki-themes github-light github-dark"/)
    assert.match(result.html, /<button[^>]*data-code-block-copy/)
    assert.match(result.html, /aria-label="Copy code to clipboard"/)
  })

  it('uses and removes explicit heading IDs', async (t) => {
    let result = await renderMarkdown(t, '## Custom title {#custom-id}\n')

    assert.deepEqual(result.headings, [
      {
        id: 'custom-id',
        depth: 2,
        title: 'Custom title',
        titleHtml: 'Custom title',
      },
    ])
    assert.match(result.html, /<h2 id="custom-id">/)
    assert.doesNotMatch(result.html, /\{#custom-id\}/)
  })

  it('preserves raw HTML', async (t) => {
    let result = await renderMarkdown(t, '<aside data-api-note>Rendered HTML</aside>\n')

    assert.match(result.html, /<aside data-api-note>Rendered HTML<\/aside>/)
  })

  it('rewrites import-path API links to docs URLs', async (t) => {
    let result = await renderMarkdown(
      t,
      '[Route docs](/remix/router/type/Route.md?raw=true#details)\n',
    )

    assert.match(result.html, /href="\/api\/router\/type\/Route.md\?raw=true#details"/)
  })

  it('links API and MDN symbols inside highlighted code without self-linking', async (t) => {
    let routeDoc: DocFile = {
      kind: 'api',
      path: '/docs/Route.md',
      type: 'type',
      name: 'Route',
      package: 'remix/router',
      urlPath: 'router/type/Route',
    }
    let routerDoc: DocFile = {
      kind: 'api',
      path: '/docs/Router.md',
      type: 'interface',
      name: 'Router',
      package: 'remix/router',
      urlPath: 'router/interface/Router',
    }
    let result = await renderMarkdown(
      t,
      '---\ntitle: Router\n---\n\n```ts\nlet route: Route\nlet router: Router\nlet res: Response\n```\n',
      {
        addCodeLinks: true,
        docFilesLookup: new Map([
          ['Route', routeDoc],
          ['Router', routerDoc],
        ]),
      },
    )

    assert.match(result.html, /href="\/api\/router\/type\/Route\/"/)
    assert.doesNotMatch(result.html, /href="\/api\/router\/interface\/Router\/"/)
    assert.match(
      result.html,
      /href="https:\/\/developer\.mozilla\.org\/en-US\/docs\/Web\/API\/Response" target="_blank"/,
    )
  })

  it('returns an error fallback when the markdown file cannot be read', async () => {
    let missingFile = path.join(os.tmpdir(), 'remix-docs-missing-file.md')
    let result = await renderMarkdownFile(missingFile, new Map(), false)

    assert.deepEqual(result.headings, [])
    assert.match(result.html, /Error loading file/)
    assert.ok(result.html.includes(missingFile))
  })
})

async function renderMarkdown(
  t: TestContext,
  source: string,
  options: {
    addCodeLinks?: boolean
    docFilesLookup?: Map<string, DocFile>
  } = {},
) {
  let directory = fs.mkdtempSync(path.join(os.tmpdir(), 'remix-docs-markdown-'))
  let file = path.join(directory, 'page.md')
  fs.writeFileSync(file, source)
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))

  return renderMarkdownFile(
    file,
    options.docFilesLookup ?? new Map(),
    options.addCodeLinks ?? false,
  )
}
