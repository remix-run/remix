import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { connectGroupedResults } from './search-results.tsx'
import type {
  PagefindInstance,
  PagefindResult,
  PagefindSectionResult,
  SearchResultIds,
} from './search-results.tsx'

function createFakeInstance() {
  let loadingListeners: Array<() => void> = []
  let resultsListeners: Array<(search: { results: PagefindResult[] }) => void> = []
  let subheadingsByUrl = new Map<string, PagefindSectionResult[]>()
  let focusedInputs: Element[] = []

  let instance: PagefindInstance = {
    on(event: 'results' | 'loading' | 'error', callback: (...args: any[]) => void) {
      if (event === 'loading') loadingListeners.push(callback as () => void)
      else if (event === 'results') {
        resultsListeners.push(callback as (search: { results: PagefindResult[] }) => void)
      }
    },
    registerResults() {},
    getDisplaySubResults: (result, limit = 3) =>
      (subheadingsByUrl.get(result.url) ?? []).slice(0, limit),
    focusPreviousInput: (element) => {
      focusedInputs.push(element)
    },
    focusInputAndDelete() {},
    focusInputAndType() {},
    registerShortcut() {},
    deregisterAllShortcuts() {},
  }

  return {
    instance,
    focusedInputs,
    result(
      id: string,
      url: string,
      title: string,
      excerpt: string,
      subheadings: Array<[string, string]> = [],
    ): PagefindResult {
      subheadingsByUrl.set(
        url,
        subheadings.map(([subUrl, subTitle]) => ({ url: subUrl, title: subTitle, excerpt: '' })),
      )
      return { id, data: async () => ({ url, meta: { title }, excerpt }) }
    },
    emitLoading() {
      for (let listener of loadingListeners) listener()
    },
    emitResults(results: PagefindResult[]) {
      for (let listener of resultsListeners) listener({ results })
    },
  }
}

function waitForDom<result>(
  root: HTMLElement,
  query: () => result | null | undefined,
): Promise<result> {
  let initial = query()
  if (initial) return Promise.resolve(initial)

  return new Promise((resolve) => {
    let observer = new MutationObserver(() => {
      let match = query()
      if (match) {
        observer.disconnect()
        resolve(match)
      }
    })
    observer.observe(root, { childList: true, subtree: true, characterData: true })
  })
}

function moveFocus(root: HTMLElement, target: HTMLElement, key: string): Promise<void> {
  return new Promise((resolve) => {
    root.addEventListener('focusin', () => resolve(), { once: true })
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

describe('connectGroupedResults()', () => {
  it('preloads group IDs on loading, groups results with subheading limits, and navigates with arrow keys', async (t) => {
    let root = document.createElement('div')
    document.body.append(root)
    t.after(() => root.remove())

    let fake = createFakeInstance()
    let getResultIdsCalls = 0
    let pendingGroupIds = Promise.withResolvers<SearchResultIds>()

    t.after(
      connectGroupedResults(root, fake.instance, () => {
        getResultIdsCalls++
        return pendingGroupIds.promise
      }),
    )

    fake.emitLoading()
    assert.equal(getResultIdsCalls, 1)

    let guide = fake.result(
      'guide-1',
      '/interactivity/',
      'Interactivity',
      'Use <mark>prefetch</mark> <img src="x"> for faster transitions.',
      [
        ['/interactivity/#prefetch-links-before-navigation', 'Prefetch links before navigation'],
        ['/interactivity/#one', 'Section one'],
        ['/interactivity/#two', 'Section two'],
        ['/interactivity/#three', 'Section three'],
      ],
    )
    let pkg = fake.result('pkg-1', '/api/component/', 'remix/component', 'Package overview.', [
      ['/api/component/#intent', 'Prefetch by intent'],
      ['/api/component/#viewport', 'Prefetch in the viewport'],
      ['/api/component/#overrides', 'Prefetch overrides'],
      ['/api/component/#diagnostics', 'Prefetch diagnostics'],
    ])
    let api = fake.result(
      'api-1',
      '/api/component/function/prefetch/',
      'prefetch',
      'Call <mark>prefetch</mark> when there is spare bandwidth.',
      [['/api/component/function/prefetch/#timing', 'Prefetch timing']],
    )

    fake.emitResults([guide, pkg, api])
    assert.equal(getResultIdsCalls, 1)

    pendingGroupIds.resolve({ guides: new Set(['guide-1']), packageOverviews: new Set(['pkg-1']) })

    await waitForDom(root, () => {
      let links = [...root.querySelectorAll('a')].map((link) => link.textContent)
      return links.includes('Interactivity') &&
        links.includes('remix/component') &&
        links.includes('prefetch')
        ? links
        : null
    })

    let texts = (selector: string, scope: ParentNode = root) =>
      [...scope.querySelectorAll(selector)].map((el) => el.textContent)

    assert.deepEqual(texts('h2'), ['Guides', 'Packages', 'APIs'])
    assert.deepEqual(texts('section[aria-label="Guides"] a'), [
      'Interactivity',
      'Prefetch links before navigation',
      'Section one',
      'Section two',
    ])
    assert.deepEqual(texts('section[aria-label="Packages"] a'), [
      'remix/component',
      'Prefetch by intent',
      'Prefetch in the viewport',
      'Prefetch overrides',
    ])
    assert.deepEqual(texts('section[aria-label="APIs"] a'), ['prefetch'])
    assert.equal(root.querySelector('img'), null)
    assert.equal(root.querySelector('.pf-result-excerpt mark')?.textContent, 'prefetch')

    let allLinks = [...root.querySelectorAll('a')]
    allLinks[0].focus()
    allLinks[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }),
    )
    assert.deepEqual(fake.focusedInputs, [allLinks[0]])

    for (let index = 0; index < allLinks.length - 1; index++) {
      await moveFocus(root, allLinks[index], 'ArrowDown')
      assert.equal(document.activeElement, allLinks[index + 1])
    }
    await moveFocus(root, allLinks[allLinks.length - 1], 'ArrowUp')
    assert.equal(document.activeElement, allLinks[allLinks.length - 2])

    fake.emitResults([api])
    await waitForDom(root, () => (texts('h2').join() === 'APIs' ? true : null))
    assert.deepEqual(texts('h2'), ['APIs'])
  })

  it('falls back to ungrouped results when group loading fails and retries on the next search', async (t) => {
    let root = document.createElement('div')
    document.body.append(root)
    t.after(() => root.remove())

    let fake = createFakeInstance()
    let attempts = 0
    let errors: unknown[][] = []
    t.mock.method(console, 'error', (...args: unknown[]) => errors.push(args))

    t.after(
      connectGroupedResults(root, fake.instance, async () => {
        attempts++
        if (attempts === 1) throw new Error('index unavailable')
        return { guides: new Set(['guide-1']), packageOverviews: new Set() }
      }),
    )

    let guide = fake.result('guide-1', '/interactivity/', 'Interactivity', 'Fallback.')

    fake.emitResults([guide])
    let link = await waitForDom(root, () => root.querySelector('a'))
    assert.equal(link.textContent, 'Interactivity')
    assert.equal(root.querySelectorAll('h2').length, 0)
    assert.equal(errors.length, 1)

    fake.emitResults([guide])
    await waitForDom(root, () => root.querySelector('h2'))
    assert.equal(attempts, 2)
    assert.deepEqual(
      [...root.querySelectorAll('h2')].map((h) => h.textContent),
      ['Guides'],
    )
  })
})
