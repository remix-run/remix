import { defaultPrefetch, defaultResolveFrame, run } from 'remix/component'

const prefetchCache = new Map<string, Promise<Response>>()
const SCROLL_KEY = 'starmaster:scroll:categories-nav'

// Load deferred stylesheet non-blocking after initial paint on catalog pages
function ensureDeferredStylesheet(): void {
  if (document.querySelector('link[rel="stylesheet"][href^="/styles.css"]')) return
  let preload = document.querySelector<HTMLLinkElement>('link[rel="preload"][href^="/styles.css"]')
  if (preload) {
    preload.rel = 'stylesheet'
    return
  }
  let link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '/styles.css?v=1'
  document.head.appendChild(link)
}

function installSidebarScrollPersistence(): void {
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let save = () => {
    let nav = document.getElementById('categories-nav')
    if (!nav) return
    try {
      localStorage.setItem(SCROLL_KEY, String(nav.scrollTop))
    } catch {
      // Ignore storage quota errors
    }
  }

  document.addEventListener(
    'scroll',
    (event) => {
      if ((event.target as Element | null)?.id !== 'categories-nav') return
      if (saveTimer) return
      saveTimer = setTimeout(() => {
        saveTimer = undefined
        save()
      }, 100)
    },
    { capture: true, passive: true },
  )

  document.addEventListener(
    'click',
    (event) => {
      let target = event.target as Element | null
      if (target?.closest('#categories-nav a')) {
        save()
      }
    },
    { capture: true, passive: true },
  )
}

function prefetchHref(href: string): void {
  if (prefetchCache.has(href)) return
  let pending = fetch(href, {
    headers: { 'X-Remix-Prefetch': '1' },
  })
  prefetchCache.set(href, pending)
  setTimeout(() => prefetchCache.delete(href), 30_000)
}

function installPointerdownPrefetch(): void {
  document.addEventListener(
    'pointerdown',
    (event) => {
      let anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>(
        'a[data-rmx-prefetch="intent"]',
      )
      if (!anchor || anchor.origin !== window.location.origin) return
      prefetchHref(anchor.href)
    },
    { capture: true, passive: true },
  )
}

export const app = run({
  async loadModule(moduleUrl: string, exportName: string) {
    let mod = (await import(moduleUrl)) as Record<string, unknown>
    let Component = mod[exportName]
    if (typeof Component !== 'function') {
      throw new Error(`Unknown component: ${moduleUrl}#${exportName}`)
    }
    return Component as never
  },
  prefetch(src, options) {
    return defaultPrefetch(src, options, {
      fetch(url, init) {
        let key = String(url)
        let existing = prefetchCache.get(key)
        if (existing) return existing.then((res) => res.clone())
        let pending = fetch(url, init)
        prefetchCache.set(key, pending)
        setTimeout(() => prefetchCache.delete(key), 30_000)
        return pending.then((res) => res.clone())
      },
    })
  },
  resolveFrame(src, options) {
    return defaultResolveFrame(src, options, {
      fetch(url, init) {
        let method = (init.method ?? 'GET').toUpperCase()
        let key = String(url)
        if (method !== 'GET') {
          prefetchCache.clear()
          return fetch(url, init)
        }
        let cached = prefetchCache.get(key)
        if (cached) {
          prefetchCache.delete(key)
          return cached.then((res) => res.clone())
        }
        return fetch(url, init)
      },
    })
  },
})

ensureDeferredStylesheet()
installSidebarScrollPersistence()
installPointerdownPrefetch()

if (import.meta.hot) {
  import.meta.hot.on('server:update', async () => {
    try {
      await app.ready()
      await app.frames.top.reload()
    } catch (error) {
      console.error('Error reloading top frame on server update', error)
    }
  })
}

app.ready().catch((error: unknown) => {
  console.error('Frame adoption failed:', error)
})
