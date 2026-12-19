import * as assert from 'remix/assert'
import { createRoot } from 'remix/component'
import { describe, it } from 'remix/test'
import type { TestContext } from 'remix/test'

import {
  startTableOfContentsBehavior,
  TableOfContentsBehavior,
} from './public/table-of-contents.tsx'
import { initializeTableOfContentsScript } from './table-of-contents.tsx'

describe('initial table of contents selection', () => {
  it('uses the restored viewport position before hydration', (t) => {
    let fixture = createTableOfContentsFixture(t, { startBehavior: false })

    fixture.setHeadingTops([-200, 80, 360])
    let script = document.createElement('script')
    script.text = initializeTableOfContentsScript
    fixture.list.after(script)

    assert.equal(fixture.firstLink.hasAttribute('aria-current'), false)
    assert.equal(fixture.secondLink.getAttribute('aria-current'), 'location')
  })
})

describe('startTableOfContentsBehavior', () => {
  it('synchronizes the current link after scrolling', async (t) => {
    let fixture = createTableOfContentsFixture(t)

    assert.equal(fixture.firstLink.getAttribute('aria-current'), 'location')
    assert.equal(fixture.secondLink.hasAttribute('aria-current'), false)
    assert.equal(fixture.list.getAttribute('data-has-current'), '')
    assert.equal(fixture.list.style.getPropertyValue('--docs-selection-indicator-y'), '0px')
    assert.equal(fixture.list.style.getPropertyValue('--docs-selection-indicator-height'), '32px')

    fixture.setHeadingTops([-200, 80, 360])
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('scroll'))
    await nextAnimationFrame()

    assert.equal(fixture.firstLink.hasAttribute('aria-current'), false)
    assert.equal(fixture.secondLink.getAttribute('aria-current'), 'location')
    assert.equal(fixture.list.style.getPropertyValue('--docs-selection-indicator-y'), '36px')
  })

  it('preserves fractional indicator geometry', async (t) => {
    let fixture = createTableOfContentsFixture(t)

    fixture.setHeadingTops([-200, 80, 360])
    fixture.setLinkRects([
      { y: 0, height: 32 },
      { y: 36.25, height: 49.59375 },
      { y: 89.84375, height: 32 },
    ])
    window.dispatchEvent(new Event('scroll'))
    await nextAnimationFrame()

    assert.equal(fixture.list.style.getPropertyValue('--docs-selection-indicator-y'), '36.25px')
    assert.equal(
      fixture.list.style.getPropertyValue('--docs-selection-indicator-height'),
      '49.59375px',
    )
  })

  it('restarts when navigation re-renders the client entry', (t) => {
    let fixture = createTableOfContentsFixture(t, { startBehavior: false })
    let rootContainer = document.createElement('div')
    let root = createRoot(rootContainer)
    t.after(() => root.dispose())

    root.render(<TableOfContentsBehavior listId="test-toc" />)
    root.flush()
    assert.equal(fixture.firstLink.getAttribute('aria-current'), 'location')

    fixture.list.id = 'next-toc'
    root.render(<TableOfContentsBehavior listId="next-toc" />)
    root.flush()
    assert.equal(fixture.firstLink.getAttribute('aria-current'), 'location')
    assert.equal(fixture.list.getAttribute('data-has-current'), '')
  })

  it('restores server-rendered state during cleanup', (t) => {
    let fixture = createTableOfContentsFixture(t)

    fixture.cleanup()

    assert.equal(fixture.firstLink.getAttribute('aria-current'), 'location')
    assert.equal(fixture.list.hasAttribute('data-has-current'), false)
    assert.equal(fixture.list.style.getPropertyValue('--docs-selection-indicator-y'), '')
    assert.equal(fixture.list.style.getPropertyValue('--docs-selection-indicator-height'), '')
  })
})

function createTableOfContentsFixture(t: TestContext, options: { startBehavior?: boolean } = {}) {
  let container = document.createElement('div')
  container.style.minHeight = '5000px'
  container.innerHTML = `
    <ol id="test-toc">
      <li><a id="first-link" href="#first-heading" aria-current="location">First</a></li>
      <li><a id="second-link" href="#second-heading">Second</a></li>
      <li><a id="third-link" href="#third-heading">Third</a></li>
    </ol>
    <h2 id="first-heading">First</h2>
    <h2 id="second-heading">Second</h2>
    <h2 id="third-heading">Third</h2>
  `
  document.body.append(container)

  let headingTops = [180, 420, 760]
  let headings = Array.from(container.querySelectorAll<HTMLElement>('h2'))
  let links = Array.from(container.querySelectorAll<HTMLAnchorElement>('a'))
  let list = container.querySelector<HTMLOListElement>('ol')
  if (!list || headings.length !== 3 || links.length !== 3) {
    throw new Error('Missing table of contents fixture elements')
  }

  let linkRects = [
    { y: 0, height: 32 },
    { y: 36, height: 32 },
    { y: 72, height: 32 },
  ]

  for (let [index, heading] of headings.entries()) {
    t.mock.method(heading, 'getBoundingClientRect', () =>
      DOMRect.fromRect({ y: headingTops[index] }),
    )
  }
  for (let [index, link] of links.entries()) {
    t.mock.method(link, 'getBoundingClientRect', () => DOMRect.fromRect(linkRects[index]))
  }
  t.mock.method(list, 'getBoundingClientRect', () => DOMRect.fromRect())

  let controller = new AbortController()
  if (options.startBehavior !== false) {
    startTableOfContentsBehavior(list, controller.signal)
  }

  function cleanup() {
    controller.abort()
    container.remove()
  }
  t.after(cleanup)

  return {
    list,
    firstLink: links[0],
    secondLink: links[1],
    setHeadingTops(tops: number[]) {
      headingTops = tops
    },
    setLinkRects(rects: Array<{ y: number; height: number }>) {
      linkRects = rects
    },
    cleanup,
  }
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve()))
}
