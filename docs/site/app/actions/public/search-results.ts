interface PagefindSectionResult {
  url: string
  title: string
  excerpt: string
}

interface PagefindResultData {
  url: string
  meta: { title?: string; url?: string }
  excerpt: string
}

interface PagefindResult {
  id: string
  data(): Promise<PagefindResultData>
}

interface SearchResultIds {
  guides: ReadonlySet<string>
  packageOverviews: ReadonlySet<string>
}

interface PagefindInstance {
  on(
    event: 'results',
    callback: (search: { results: PagefindResult[] }) => void,
    owner: Element,
  ): void
  on(event: 'loading' | 'error', callback: () => void, owner: Element): void
  registerResults(element: HTMLElement, capabilities: { keyboardNavigation: boolean }): void
  getDisplaySubResults(result: PagefindResultData, limit?: number): PagefindSectionResult[]
  focusPreviousInput(element: Element): void
  focusInputAndDelete(element: Element): void
  focusInputAndType(element: Element, key: string): void
  registerShortcut(shortcut: { label: string; description: string }, owner: HTMLElement): void
  deregisterAllShortcuts(owner: HTMLElement): void
}

declare global {
  interface Window {
    PagefindComponents?: {
      getInstanceManager(): { getInstance(name: string): PagefindInstance }
    }
  }
}

export async function startGroupedSearch(): Promise<void> {
  let results = document.querySelector<HTMLElement>('[data-docs-search-results]')
  let bundlePath = document.querySelector('pagefind-config')?.getAttribute('bundle-path')
  if (!results || !bundlePath) return

  await customElements.whenDefined('pagefind-modal')
  let instance = window.PagefindComponents?.getInstanceManager().getInstance('default')
  if (!instance || !results.isConnected) return

  let bundleUrl = new URL('pagefind.js', new URL(bundlePath, document.baseURI))
  connectGroupedResults(results, instance, async () => {
    let pagefind: {
      createInstance(options: { basePath: string }): {
        search(
          term: null,
          options: {
            filters: Record<string, string>
          },
        ): Promise<{ results: { id: string }[] }>
        destroy(): Promise<void>
      }
    } = await import(bundleUrl.href)
    let search = pagefind.createInstance({ basePath: new URL('.', bundleUrl).href })

    try {
      // Pagefind result IDs are available before the excerpts are fetched.
      let [guides, packageOverviews] = await Promise.all([
        search.search(null, { filters: { section: 'Guides' } }),
        search.search(null, { filters: { kind: 'Package Overview' } }),
      ])
      return {
        guides: new Set(guides.results.map((result) => result.id)),
        packageOverviews: new Set(packageOverviews.results.map((result) => result.id)),
      }
    } finally {
      await search.destroy()
    }
  })
}

function connectGroupedResults(
  root: HTMLElement,
  instance: PagefindInstance,
  getResultIds: () => Promise<SearchResultIds>,
): void {
  let generation = 0
  let resultIds: Promise<SearchResultIds | undefined> | undefined
  let loads = new Map<Element, () => Promise<void>>()
  let observer = new IntersectionObserver(
    (entries) => {
      for (let entry of entries) {
        if (entry.isIntersecting) void loads.get(entry.target)?.()
      }
    },
    { rootMargin: '160px' },
  )

  function clear() {
    generation++
    observer.disconnect()
    loads.clear()
    root.replaceChildren()
    instance.deregisterAllShortcuts(root)
  }

  instance.registerResults(root, { keyboardNavigation: true })
  instance.on('loading', clear, root)
  instance.on('error', clear, root)
  instance.on(
    'results',
    async ({ results }) => {
      clear()
      if (!results.length) return

      let current = generation
      resultIds ??= getResultIds().catch(() => {
        resultIds = undefined
        return undefined
      })
      let ids = await resultIds
      if (current !== generation || !root.isConnected) return

      if (ids?.guides.size) {
        let guides: PagefindResult[] = []
        let packageOverviews: PagefindResult[] = []
        let api: PagefindResult[] = []
        for (let result of results) {
          if (ids.guides.has(result.id)) {
            guides.push(result)
          } else if (ids.packageOverviews.has(result.id)) {
            packageOverviews.push(result)
          } else {
            api.push(result)
          }
        }
        renderGroup('Guides', guides, 5)
        renderGroup('Packages', packageOverviews, 3)
        renderGroup('APIs', api, 0)
      } else {
        // Development can serve an index built before section tags were added.
        renderGroup('', results)
      }
    },
    root,
  )

  function renderGroup(title: string, results: PagefindResult[], subheadingLimit?: number) {
    if (!results.length) return

    let list = document.createElement('ul')
    list.className = 'pf-results'
    if (title) {
      let group = document.createElement('section')
      let heading = document.createElement('h2')
      heading.className = 'docs-search-group-heading'
      heading.textContent = title
      group.setAttribute('aria-label', title)
      group.append(heading, list)
      root.append(group)
    } else {
      root.append(list)
    }

    for (let result of results) {
      let item = document.createElement('li')
      item.className = 'pf-result'
      item.setAttribute('aria-hidden', 'true')
      item.innerHTML = `<div class="pf-result-card"><div class="pf-result-content">
        <p class="pf-skeleton pf-skeleton-title"></p>
        <p class="pf-skeleton pf-skeleton-excerpt"></p>
      </div></div>`
      list.append(item)

      let pending: Promise<void> | undefined
      loads.set(item, () => {
        observer.unobserve(item)
        return (pending ??= result
          .data()
          .then((data) => {
            if (!root.contains(item)) return
            let subheadings =
              subheadingLimit === 0 ? [] : instance.getDisplaySubResults(data, subheadingLimit)
            renderResult(item, data, subheadings)
            item.removeAttribute('aria-hidden')
          })
          .catch(() => item.remove()))
      })
      observer.observe(item)
    }

    // Keep the first match keyboard-accessible even before scrolling.
    if (list.firstElementChild) void loads.get(list.firstElementChild)?.()
  }

  root.addEventListener('keydown', async (event) => {
    let link = event.target
    if (!(link instanceof HTMLAnchorElement) || event.altKey || event.ctrlKey || event.metaKey) {
      return
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      let direction = event.key === 'ArrowDown' ? 1 : -1
      let items = [...root.querySelectorAll('.pf-result')]
      let item = link.closest('.pf-result')
      if (!item) return

      let links = [...item.querySelectorAll('a')]
      let next = links[links.indexOf(link) + direction]
      for (let index = items.indexOf(item) + direction; !next && items[index]; index += direction) {
        let candidate = items[index]
        await loads.get(candidate)?.()
        if (document.activeElement !== link) return
        let links = candidate.querySelectorAll('a')
        next = direction === 1 ? links[0] : links[links.length - 1]
      }
      if (next) {
        next.focus()
      } else if (direction === -1) {
        instance.focusPreviousInput(link)
      }
    } else if (event.key === 'Backspace') {
      event.preventDefault()
      instance.focusInputAndDelete(link)
    } else if (event.key === '/') {
      event.preventDefault()
      instance.focusPreviousInput(link)
    } else if (event.key.length === 1) {
      event.preventDefault()
      instance.focusInputAndType(link, event.key)
    }
  })

  root.addEventListener('focusin', (event) => {
    if (!(event.target instanceof HTMLAnchorElement)) return
    event.target.setAttribute('data-pf-selected', '')
    instance.registerShortcut({ label: '↑↓', description: 'navigate' }, root)
    instance.registerShortcut({ label: '↵', description: 'select' }, root)
    instance.registerShortcut({ label: '/', description: 'search' }, root)
  })
  root.addEventListener('focusout', (event) => {
    if (event.target instanceof HTMLAnchorElement) event.target.removeAttribute('data-pf-selected')
    if (!(event.relatedTarget instanceof Node) || !root.contains(event.relatedTarget)) {
      instance.deregisterAllShortcuts(root)
    }
  })
}

function renderResult(
  item: HTMLElement,
  result: PagefindResultData,
  subResults: PagefindSectionResult[],
) {
  let card = document.createElement('div')
  card.className = 'pf-result-card'
  let content = document.createElement('div')
  content.className = 'pf-result-content'
  let title = document.createElement('p')
  title.className = 'pf-result-title'
  title.append(
    searchLink(result.meta.url || result.url, result.meta.title || result.url, 'pf-result-link'),
  )
  content.append(title)
  if (result.excerpt) content.append(searchExcerpt(result.excerpt, 'pf-result-excerpt'))
  card.append(content)
  item.replaceChildren(card)

  if (subResults.length) {
    let list = document.createElement('ul')
    list.className = 'pf-heading-chips'
    for (let section of subResults) {
      let chip = document.createElement('li')
      chip.className = 'pf-heading-chip'
      chip.append(
        searchLink(section.url, section.title, 'pf-heading-link'),
        searchExcerpt(section.excerpt, 'pf-heading-excerpt'),
      )
      list.append(chip)
    }
    item.append(list)
  }
}

function searchLink(href: string, title: string, className: string) {
  let link = document.createElement('a')
  let url = new URL(href, document.baseURI)
  if (url.origin === location.origin) link.href = url.href
  link.textContent = title
  link.className = className
  return link
}

function searchExcerpt(html: string, className: string) {
  let excerpt = document.createElement('p')
  excerpt.className = className
  let parsed = document.createElement('template')
  parsed.innerHTML = html
  for (let node of parsed.content.childNodes) {
    if (node instanceof HTMLElement && node.localName === 'mark') {
      let mark = document.createElement('mark')
      mark.textContent = node.textContent
      excerpt.append(mark)
    } else if (node.nodeType === Node.TEXT_NODE) {
      excerpt.append(node.textContent ?? '')
    }
  }
  return excerpt
}
