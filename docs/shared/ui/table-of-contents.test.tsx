import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import { renderToString } from 'remix/component/server'

import { DocsTableOfContents } from './table-of-contents.tsx'

describe('DocsTableOfContents', () => {
  it('renders heading links without an initial current item and indents h3 links', async () => {
    let html = await renderToString(
      <DocsTableOfContents
        headings={[
          { id: 'section', depth: 2, title: 'Section', titleHtml: 'Section' },
          { id: 'detail', depth: 3, title: 'Detail', titleHtml: 'Detail' },
        ]}
      />,
    )

    assert.match(html, /<li><a href="#section" class="docs-nav-item">Section<\/a><\/li>/)
    assert.doesNotMatch(html, /aria-current=/)
    assert.match(
      html,
      /<li class="docs-toc__item--nested"><a href="#detail" class="docs-nav-item">Detail<\/a><\/li>/,
    )
  })
})
