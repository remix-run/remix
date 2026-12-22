import { createRoot, css, ref } from 'remix/component'
import type { Handle } from 'remix/component'

export interface PagefindSectionResult {
  url: string
  title: string
  excerpt: string
}

export interface PagefindResultData {
  url: string
  meta: { title?: string; url?: string }
  excerpt: string
}

export interface PagefindResult {
  id: string
  data(): Promise<PagefindResultData>
}

export interface SearchResultIds {
  guides: ReadonlySet<string>
  packageOverviews: ReadonlySet<string>
}

export interface PagefindInstance {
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

export function connectGroupedResults(
  root: HTMLElement,
  instance: PagefindInstance,
  getResultIds: () => Promise<SearchResultIds>,
): () => void {
  let resultsView = createRoot(root)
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

  function loadResultIds() {
    return (resultIds ??= getResultIds().catch((error) => {
      console.error('Failed to load docs search result groups:', error)
      resultIds = undefined
      return undefined
    }))
  }

  function clear() {
    generation++
    resultsView.render(null)
    observer.disconnect()
    loads.clear()
    instance.deregisterAllShortcuts(root)
  }

  instance.registerResults(root, { keyboardNavigation: true })
  instance.on(
    'loading',
    () => {
      clear()
      void loadResultIds()
    },
    root,
  )
  instance.on('error', clear, root)
  instance.on(
    'results',
    async ({ results }) => {
      clear()
      if (!results.length) return

      let current = generation
      let ids = await loadResultIds()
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
        resultsView.render(
          <>
            {renderGroup('Guides', guides, 3)}
            {renderGroup('Packages', packageOverviews, 3)}
            {renderGroup('APIs', api, 0)}
          </>,
        )
      } else {
        // Development can serve an index built before section tags were added.
        resultsView.render(renderGroup('', results))
      }
    },
    root,
  )

  function renderGroup(title: string, results: PagefindResult[], subheadingLimit?: number) {
    if (!results.length) return null

    let list = (
      <ul class="pf-results">
        {results.map((result, index) => (
          <SearchResult
            key={result.id}
            result={result}
            getSubheadings={(data) =>
              subheadingLimit === 0 ? [] : instance.getDisplaySubResults(data, subheadingLimit)
            }
            observe={(item, loadResult, signal) => {
              function load() {
                observer.unobserve(item)
                return loadResult()
              }

              loads.set(item, load)
              signal.addEventListener('abort', () => {
                observer.unobserve(item)
                loads.delete(item)
              })

              // Let keyboard navigation reach the first match without waiting for visibility.
              if (index === 0) void load()
              else observer.observe(item)
            }}
          />
        ))}
      </ul>
    )
    return title ? (
      <section
        aria-label={title}
        mix={css({ '& + section': { marginTop: 'var(--rmx-space-lg)' } })}
      >
        <h2
          mix={css({
            margin: '0 0 var(--rmx-space-sm)',
            paddingBlockEnd: 'var(--rmx-space-xs)',
            borderBlockEnd: '1px solid var(--rmx-color-border-subtle)',
            color: 'var(--rmx-color-text-secondary)',
            fontSize: 'var(--rmx-font-size-md)',
            fontWeight: 'var(--rmx-font-weight-semibold)',
          })}
        >
          {title}
        </h2>
        {list}
      </section>
    ) : (
      list
    )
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
    instance.registerShortcut({ label: '↑↓', description: 'navigate' }, root)
    instance.registerShortcut({ label: '↵', description: 'select' }, root)
    instance.registerShortcut({ label: '/', description: 'search' }, root)
  })
  root.addEventListener('focusout', (event) => {
    if (!(event.relatedTarget instanceof Node) || !root.contains(event.relatedTarget)) {
      instance.deregisterAllShortcuts(root)
    }
  })

  return () => {
    clear()
    resultsView.dispose()
  }
}

const searchResultLink = css({
  textDecoration: 'none',
  '&:is(:hover, :focus)': { textDecoration: 'underline' },
  // Make the whole row clickable and give it a keyboard focus ring.
  '&::after': {
    content: '""',
    position: 'absolute',
    inset: 0,
    borderRadius: 'var(--rmx-radius-md)',
  },
  '&:focus-visible': { outline: 'none' },
  '&:focus-visible::after': { outline: '2px solid var(--rmx-color-focus-ring)' },
})

function SearchResult(
  handle: Handle<{
    result: PagefindResult
    getSubheadings: (data: PagefindResultData) => PagefindSectionResult[]
    observe: (item: Element, load: () => Promise<void>, signal: AbortSignal) => void
  }>,
) {
  let data: PagefindResultData | undefined
  let subheadings: PagefindSectionResult[] = []
  let failed = false
  let pending: Promise<void> | undefined

  async function load() {
    try {
      let result = await handle.props.result.data()
      if (handle.signal.aborted) return
      subheadings = handle.props.getSubheadings(result)
      data = result
    } catch (error) {
      console.error('Failed to load docs search result:', error)
      failed = true
    }
    if (!handle.signal.aborted) await handle.update()
  }

  return () =>
    failed ? null : (
      <li
        class="pf-result"
        aria-hidden={data ? undefined : true}
        mix={ref((item, signal) => handle.props.observe(item, () => (pending ??= load()), signal))}
      >
        <div
          mix={css({
            position: 'relative',
            paddingBlockStart: 'var(--rmx-space-md)',
            paddingBlockEnd: subheadings.length ? 0 : 'var(--rmx-space-md)',
            borderBlock: '1px solid transparent',
          })}
        >
          {data ? (
            <>
              <p
                mix={css({
                  margin: 0,
                  fontSize: 'var(--docs-font-size-small)',
                  fontWeight: 'var(--rmx-font-weight-semibold)',
                  lineHeight: 1.4,
                })}
              >
                <a
                  href={searchHref(data.meta.url || data.url)}
                  mix={[
                    searchResultLink,
                    css({
                      color: 'var(--rmx-color-text-link)',
                      '&:hover': { color: 'var(--rmx-color-text-link-hover)' },
                    }),
                  ]}
                >
                  {data.meta.title || data.url}
                </a>
              </p>
              {data.excerpt ? (
                <p class="pf-result-excerpt">{highlightedText(data.excerpt)}</p>
              ) : null}
            </>
          ) : (
            <>
              <p class="pf-skeleton pf-skeleton-title" />
              <p class="pf-skeleton pf-skeleton-excerpt" />
            </>
          )}
        </div>
        {subheadings.length ? (
          <ul
            role="list"
            mix={css({
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              margin: 0,
              padding: 0,
              paddingInlineStart: 'var(--rmx-space-md)',
              listStyle: 'none',
            })}
          >
            {subheadings.map((section) => (
              <li
                key={section.url}
                mix={css({
                  position: 'relative',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '2px',
                  paddingBlock: 'var(--rmx-space-sm)',
                  borderBlock: '1px solid transparent',
                  fontSize: 'var(--docs-font-size-label)',
                })}
              >
                <a
                  href={searchHref(section.url)}
                  mix={[
                    searchResultLink,
                    css({
                      color: 'var(--rmx-color-text-primary)',
                      fontWeight: 'var(--rmx-font-weight-medium)',
                      lineHeight: 1.3,
                      '&:hover': { color: 'var(--rmx-color-text-link)' },
                      '&::before': {
                        content: '"#"',
                        color: 'var(--rmx-color-text-muted)',
                        marginInlineEnd: 'var(--rmx-space-xs)',
                      },
                    }),
                  ]}
                >
                  {section.title}
                </a>
                <p class="pf-heading-excerpt">{highlightedText(section.excerpt)}</p>
              </li>
            ))}
          </ul>
        ) : null}
      </li>
    )
}

function searchHref(href: string) {
  try {
    let url = new URL(href, document.baseURI)
    return url.origin === location.origin ? url.href : undefined
  } catch {
    return undefined
  }
}

function highlightedText(html: string) {
  // Pagefind supplies the excerpt HTML. Only carry text and highlights into the rendered tree.
  let parsed = document.createElement('template')
  parsed.innerHTML = html
  return Array.from(parsed.content.childNodes, (node) => {
    if (node instanceof HTMLElement && node.localName === 'mark') {
      return <mark>{node.textContent}</mark>
    }
    return node.nodeType === Node.TEXT_NODE ? node.textContent : null
  })
}
