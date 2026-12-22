import type { Handle } from 'remix/component'
import { unsafeHTML } from 'remix/component'

import { TableOfContentsBehavior } from './public/table-of-contents.tsx'

export type DocsHeadingLink = {
  id: string
  depth: 2 | 3
  title: string
  titleHtml: string
}

const minTableOfContentsHeadings = 4

/** "On this page" only helps when a page has more than three entries. */
export function hasTableOfContents(headings: readonly unknown[] | undefined): boolean {
  return (headings?.length ?? 0) >= minTableOfContentsHeadings
}

export function DocsTableOfContents(handle: Handle<{ headings: DocsHeadingLink[] }>) {
  return () => {
    let listId = `${handle.id}-list`

    return (
      <>
        <ol id={listId} class="docs-toc__list docs-selection-list">
          {handle.props.headings.map((heading) => (
            <li key={heading.id} class={heading.depth === 3 ? 'docs-toc__item--nested' : undefined}>
              <a
                class="docs-nav-item"
                href={`#${heading.id}`}
                innerHTML={unsafeHTML(heading.titleHtml)}
              />
            </li>
          ))}
        </ol>
        <TableOfContentsBehavior listId={listId} />
      </>
    )
  }
}
