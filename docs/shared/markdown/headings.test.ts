import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { addHeadingIds, readMarkdownHeadingsFromRoot } from './headings.ts'
import { parseMarkdownRoot } from './parser.ts'

function sectionsFrom(source: string) {
  let root = parseMarkdownRoot(source)
  addHeadingIds(root)
  return readMarkdownHeadingsFromRoot(root)
}

describe('addHeadingIds / readMarkdownHeadingsFromRoot', () => {
  it('collects h2 and h3 headings with their depth', () => {
    let sections = sectionsFrom('# H1\n\n## H2 one\n\n### H3\n\n#### H4\n\n## H2 two\n')
    assert.deepEqual(
      sections.map(({ title, depth }) => ({ title, depth })),
      [
        { title: 'H2 one', depth: 2 },
        { title: 'H3', depth: 3 },
        { title: 'H2 two', depth: 2 },
      ],
    )
  })

  it('slugifies heading ids, prefers explicit {#id} markers, and strips them from titles', () => {
    let sections = sectionsFrom('## Custom Title {#custom-id}\n\n## Data and Validation\n')
    assert.deepEqual(
      sections.map(({ id, title }) => ({ id, title })),
      [
        { id: 'custom-id', title: 'Custom Title' },
        { id: 'data-and-validation', title: 'Data and Validation' },
      ],
    )
  })

  it('disambiguates duplicate heading slugs', () => {
    let sections = sectionsFrom('## Overview\n\n## Overview\n')
    assert.deepEqual(
      sections.map((section) => section.id),
      ['overview', 'overview-1'],
    )
  })

  it('falls back to the section id when a heading is empty or has no slug characters', () => {
    assert.equal(sectionsFrom('## \n')[0].id, 'section')
    assert.equal(sectionsFrom('## $\n')[0].id, 'section')
  })

  it('renders inline markdown in section titleHtml', () => {
    let sections = sectionsFrom('## `code` and *em*\n')
    assert.equal(sections[0].title, 'code and em')
    assert.equal(sections[0].titleHtml, '<code>code</code> and <em>em</em>')
  })
})
