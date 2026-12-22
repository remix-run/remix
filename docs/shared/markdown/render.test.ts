import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { addHeadingIds } from './headings.ts'
import { parseMarkdownDocument } from './parser.ts'
import { renderMarkdownHtml } from './render.ts'
import type { MarkdownHtmlOptions } from './types.ts'

async function render(source: string, options?: MarkdownHtmlOptions): Promise<string> {
  let { root } = parseMarkdownDocument(source)
  addHeadingIds(root)
  return renderMarkdownHtml(root, options)
}

describe('renderMarkdownHtml', () => {
  it('preserves raw HTML', async () => {
    let html = await render(
      '# Example\n\n<section data-example="raw"><p>Rendered HTML</p></section>\n',
    )

    assert.match(html, /<section data-example="raw"><p>Rendered HTML<\/p><\/section>/)
  })

  it('renders linked headings, transforms links, and renders disabled links as text', async () => {
    let html = await render('## Details\n\n[API](/api/example/) [Draft](/draft/)\n', {
      transformLink(href) {
        if (href === '/draft/') return null
        return href.startsWith('/api/') ? `/v1${href}` : undefined
      },
    })

    assert.equal(
      html,
      '<h2 id="details"><a class="docs-heading-link" href="#details">Details</a></h2>\n' +
        '<p><a href="/v1/api/example/">API</a> <span>Draft</span></p>',
    )
  })

  it('wraps tables in horizontal scrollers', async () => {
    let html = await render('| Name | Description |\n| --- | --- |\n| Remix | Web framework |\n')

    assert.match(html, /^<div class="docs-table-scroll"><table>.*<\/table><\/div>$/s)
  })

  it('wraps each h2 and its content in a section only when enabled', async () => {
    assert.doesNotMatch(await render('## First\n\nOne.\n'), /<section/)

    let html = await render(
      '# Title\n\nIntro.\n\n## First\n\nOne.\n\n### Detail\n\nTwo.\n\n## Second\n\nThree.\n',
      { sections: true },
    )

    assert.match(html, /^<h1 id="title">.*<\/h1>\n<p>Intro\.<\/p>\n<section class="docs-section">/s)
    assert.match(
      html,
      /<section class="docs-section"><h2 id="first">.*<\/h2>\n<p>One\.<\/p>\n<h3 id="detail">.*<\/h3>\n<p>Two\.<\/p>\n<\/section>/s,
    )
    assert.match(
      html,
      /<section class="docs-section"><h2 id="second">.*<p>Three\.<\/p><\/section>$/s,
    )
  })

  it('renders GitHub alerts as notices', async () => {
    let noteHtml = await render('> [!NOTE]\n> Read this **first**.\n>\n> Then this.\n')
    assert.match(noteHtml, /^<aside class="docs-notice" data-notice="note" aria-label="Note"><svg/)
    assert.match(
      noteHtml,
      /<div class="docs-notice__content">\n?<p>Read this <strong>first<\/strong>\.<\/p>\n<p>Then this\.<\/p>\n?<\/div><\/aside>$/,
    )
    assert.doesNotMatch(noteHtml, /\[!NOTE\]|<blockquote/)

    let warningHtml = await render('> [!WARNING]\n> Back up your database first.\n')
    assert.match(warningHtml, /data-notice="warning" aria-label="Warning"/)
    assert.match(warningHtml, /<p>Back up your database first\.<\/p>/)
  })

  it('leaves ordinary blockquotes and inline alert markers as blockquotes', async () => {
    assert.equal(
      await render('> [NOTE] is not an alert marker.\n'),
      '<blockquote>\n<p>[NOTE] is not an alert marker.</p>\n</blockquote>',
    )
    assert.equal(
      await render('> [!NOTE] Text on the same line.\n'),
      '<blockquote>\n<p>[!NOTE] Text on the same line.</p>\n</blockquote>',
    )
  })
})
