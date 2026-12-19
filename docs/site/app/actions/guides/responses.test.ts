import * as assert from 'remix/assert'
import { afterAll, describe, it } from 'remix/test'

import { buildRegistry } from '../../data/registry.ts'
import { createDocsRouter } from '../../router.ts'
import { routes } from '../../routes.ts'
import { createAssetServer } from '../../assets.ts'
import { loadDocsNavigationItems } from './markdown-chapters.tsx'

const guideNavigation = await loadDocsNavigationItems()

describe('docs responses', () => {
  let assetServer = createAssetServer()
  let router = createDocsRouter({
    assetServer,
    docsContext: {
      docFiles: [],
      docFilesLookup: new Map(),
      registry: buildRegistry([], guideNavigation),
    },
  })

  afterAll(() => assetServer.close())

  it('shows unfinished chapters with links to package READMEs', async () => {
    let response = await router.fetch(
      new Request(
        new URL(
          routes.guides.chapter.href({ chapter: 'errors-and-cancellation' }),
          'http://localhost',
        ),
      ),
    )
    let html = await response.text()

    assert.equal(response.status, 200)
    assert.match(html, /This chapter is unfinished\./)
    assert.match(
      html,
      /https:\/\/github\.com\/remix-run\/remix\/blob\/main\/packages\/fetch-router\/README\.md/,
    )
  })

  it('renders chapter navigation, markdown alternate link, and Pagefind boundaries', async () => {
    let response = await router.fetch(
      new Request(
        new URL(routes.guides.chapter.href({ chapter: 'start-here' }), 'http://localhost'),
      ),
    )
    let html = await response.text()

    assert.equal(response.status, 200)
    assert.match(html, /<link rel="alternate" type="text\/markdown" href="\/start-here\.md"/)

    // Pagefind markup around searchable content and exclusions for nav chrome
    assert.match(html, /<main[^>]*data-pagefind-body/)
    assert.match(html, /data-pagefind-filter="section:Guides"/)
    assert.match(html, /href="\/_assets\/pagefind\/pagefind-component-ui\.css"/)
    assert.match(html, /src="\/_assets\/pagefind\/pagefind-component-ui\.js"/)
    assert.match(html, /<pagefind-config base-url="\/" bundle-path="\/_assets\/pagefind\/">/)
    assert.match(html, /<pagefind-modal[^>]*data-rmx-preserve-dom[^>]*reset-on-close/)
    assert.match(html, /<div data-docs-search-results/)
    assert.match(getOpeningTag(html, 'nav', 'docs-pagination'), /data-pagefind-ignore/)
    assert.match(getTagById(html, 'aside', 'docs-secondary-navigation'), /data-pagefind-ignore/)

    // Active chapter navigation and layout key
    let docsNavigation = getDocsNavigationHtml(html)
    assert.equal(docsNavigation.match(/aria-current="page"/g)?.length, 1)
    assert.match(docsNavigation, /href="\/"[^>]*>Introduction<\/a>/)
    assert.doesNotMatch(docsNavigation, />Guides<\/h2>/)
    assert.match(docsNavigation, /href="\/start-here\/" aria-current="page"/)
    assert.match(docsNavigation, /href="\/api\/"[^>]*>API Reference/)
    assert.match(
      getOpeningTag(html, 'div', 'docs-layout'),
      /data-rmx-key="docs-chapter-start-here"/,
    )
    assert.match(html, /\/_assets\/docs-shared\/ui\/public\/docs-shell\.tsx/)
    assert.match(html, /\/_assets\/docs-shared\/ui\/public\/code-block-copy\.tsx/)
  })

  it('serves chapter markdown source', async () => {
    let response = await router.fetch(
      new Request(
        new URL(routes.guides.markdown.href({ chapter: 'start-here' }), 'http://localhost'),
      ),
    )
    let markdown = await response.text()

    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Type'), 'text/markdown; charset=utf-8')
    assert.match(markdown, /^---\ntitle: Getting Started\n/)
    assert.match(markdown, /## What is Remix\?/)
  })

  it('inlines demo source in place of frames in chapter markdown', async () => {
    let response = await router.fetch(
      new Request(
        new URL(routes.guides.markdown.href({ chapter: 'rendering-ui' }), 'http://localhost'),
      ),
    )
    let markdown = await response.text()

    assert.equal(response.status, 200)
    assert.doesNotMatch(markdown, /^::frame/m)
    assert.match(markdown, /^```tsx\n[^`]*export function AccordionPrimitives\(/m)
  })

  it('drops preview-only frames whose source is already in the chapter', async () => {
    let response = await router.fetch(
      new Request(
        new URL(routes.guides.markdown.href({ chapter: 'interactivity' }), 'http://localhost'),
      ),
    )
    let markdown = await response.text()

    assert.equal(response.status, 200)
    assert.doesNotMatch(markdown, /^::frame/m)
    assert.doesNotMatch(markdown, /\/examples\/05-interactivity\/controlled-uncontrolled-inputs\//)
  })
})

function getOpeningTag(html: string, tagName: string, className: string): string {
  let match = new RegExp(`<${tagName}[^>]*class="${className}"[^>]*>`).exec(html)
  if (!match) throw new Error(`Missing ${tagName}.${className}`)
  return match[0]
}

function getTagById(html: string, tagName: string, id: string): string {
  let match = new RegExp(`<${tagName}[^>]*id="${id}"[^>]*>`).exec(html)
  if (!match) throw new Error(`Missing ${tagName}#${id}`)
  return match[0]
}

function getDocsNavigationHtml(html: string): string {
  let match = /<nav id="docs-navigation".*?<\/nav>/s.exec(html)
  if (!match) throw new Error('Missing docs navigation')
  return match[0]
}
