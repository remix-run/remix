import { clientEntry, on, type Handle } from 'remix/component'

import type { SearchResult } from '../../data/catalog.ts'

const THEME_KEY = 'starmaster_theme'
const LIVE_CHANNEL = 'starmaster:live'

export type LiveBroadcastPayload =
  | { type: 'cart'; itemCount: number; subtotalCents?: number }
  | { type: 'orders'; orderId?: number; poNumber?: string }
  | { type: 'wishlist' }

export function broadcastLive(payload: LiveBroadcastPayload): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(`starmaster:live-${payload.type}`, { detail: payload }))
  try {
    let channel = new BroadcastChannel(LIVE_CHANNEL)
    channel.postMessage(payload)
    channel.close()
  } catch {
    // BroadcastChannel unavailable in restricted contexts
  }
}

export function broadcastCartCount(itemCount: number, subtotalCents?: number): void {
  broadcastLive({ type: 'cart', itemCount, subtotalCents })
}

export function showToast(message: string, link?: { href: string; label: string }): void {
  if (typeof document === 'undefined') return
  let container = document.getElementById('toast-container')
  if (!container) return

  let toast = document.createElement('div')
  toast.className = 'toast'
  toast.setAttribute('role', 'status')
  toast.append(document.createTextNode(message))
  if (link) {
    let a = document.createElement('a')
    a.href = link.href
    a.textContent = link.label
    toast.append(a)
  }
  container.appendChild(toast)
  setTimeout(() => {
    toast.remove()
  }, 4000)
}

export const MobileMenuButton = clientEntry(
  import.meta.url,
  function MobileMenuButton(handle: Handle) {
    let open = false
    let buttonEl: HTMLButtonElement | null = null

    function setOpen(next: boolean, restoreFocus = false) {
      open = next
      let nav = document.getElementById('categories-nav')
      let scrim = document.getElementById('sidebar-scrim')
      if (nav) nav.dataset.open = open ? 'true' : 'false'
      if (scrim) scrim.dataset.open = open ? 'true' : 'false'
      document.body.style.overflow = open ? 'hidden' : ''
      handle.update()
      if (!open && restoreFocus) {
        buttonEl?.focus()
      }
    }

    handle.queueTask(() => {
      let scrim = document.getElementById('sidebar-scrim')
      let onScrimClick = () => {
        if (open) setOpen(false, true)
      }
      let onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault()
          setOpen(false, true)
        }
      }
      scrim?.addEventListener('click', onScrimClick, { signal: handle.signal })
      window.addEventListener('keydown', onKeyDown, { signal: handle.signal })
      handle.signal.addEventListener('abort', () => {
        document.body.style.overflow = ''
      })
    })

    return () => (
      <button
        type="button"
        class="header-action mobile-only"
        aria-expanded={open ? 'true' : 'false'}
        aria-controls="categories-nav"
        aria-label={open ? 'Close categories' : 'Browse categories'}
        mix={on('click', (event) => {
          buttonEl = event.currentTarget as HTMLButtonElement
          setOpen(!open)
        })}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
    )
  },
)

export const SearchBox = clientEntry(import.meta.url, function SearchBox(handle: Handle) {
  let query = ''
  let results: SearchResult[] = []
  let activeIndex = -1
  let searched = false
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let activeController: AbortController | undefined

  handle.signal.addEventListener('abort', () => {
    if (debounceTimer) clearTimeout(debounceTimer)
    activeController?.abort()
  })

  handle.queueTask(() => {
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (results.length === 0 && !searched) return
        let target = event.target as Element | null
        if (!target?.closest('.header-search')) {
          results = []
          searched = false
          activeIndex = -1
          handle.update()
        }
      },
      { signal: handle.signal },
    )
  })

  function clearSearch(inputEl?: HTMLInputElement | null) {
    query = ''
    results = []
    activeIndex = -1
    searched = false
    if (debounceTimer) clearTimeout(debounceTimer)
    activeController?.abort()
    handle.update()
    inputEl?.focus()
  }

  async function runSearch(value: string) {
    activeController?.abort()
    let trimmed = value.trim()
    if (!trimmed) {
      results = []
      activeIndex = -1
      searched = false
      handle.update()
      return
    }

    let controller = new AbortController()
    activeController = controller
    try {
      let res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) return
      let data = (await res.json()) as { results: SearchResult[] }
      if (controller.signal.aborted) return
      results = data.results
      activeIndex = -1
      searched = true
      handle.update()
    } catch {
      // Ignore aborted fetches
    }
  }

  return () => {
    let open = results.length > 0 || (searched && query.trim().length > 0)
    let activeId = activeIndex >= 0 ? `search-opt-${activeIndex}` : undefined

    return (
      <search class="search-form">
        <form
          action="/api/search"
          method="get"
          mix={on('submit', (event) => {
            event.preventDefault()
            if (activeIndex >= 0 && results[activeIndex]) {
              window.location.assign(results[activeIndex].href)
            } else if (results[0]) {
              window.location.assign(results[0].href)
            }
          })}
        >
          <label class="search-wrap" for="site-search">
            <span class="sr-only">Search products</span>
            <svg
              class="search-icon"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              id="site-search"
              class="search-input"
              type="search"
              name="q"
              value={query}
              placeholder="Search SKUs, categories…"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="search"
              role="combobox"
              list={undefined}
              aria-autocomplete="list"
              aria-controls="search-dropdown-results"
              aria-expanded={open ? 'true' : 'false'}
              aria-haspopup="listbox"
              aria-activedescendant={activeId}
              mix={[
                on('input', (event) => {
                  query = (event.currentTarget as HTMLInputElement).value
                  if (debounceTimer) clearTimeout(debounceTimer)
                  if (!query.trim()) {
                    results = []
                    searched = false
                    activeIndex = -1
                    handle.update()
                    return
                  }
                  debounceTimer = setTimeout(() => void runSearch(query), 110)
                }),
                on('keydown', (event) => {
                  if (event.key === 'Escape') {
                    results = []
                    searched = false
                    activeIndex = -1
                    handle.update()
                    return
                  }
                  if (!results.length) return
                  if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    activeIndex = Math.min(results.length - 1, activeIndex + 1)
                    handle.update()
                    requestAnimationFrame(() => {
                      document
                        .getElementById(`search-opt-${activeIndex}`)
                        ?.scrollIntoView({ block: 'nearest' })
                    })
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault()
                    activeIndex = Math.max(0, activeIndex <= 0 ? 0 : activeIndex - 1)
                    handle.update()
                    requestAnimationFrame(() => {
                      document
                        .getElementById(`search-opt-${activeIndex}`)
                        ?.scrollIntoView({ block: 'nearest' })
                    })
                  } else if (event.key === 'Enter' && activeIndex >= 0) {
                    event.preventDefault()
                    window.location.assign(results[activeIndex].href)
                  }
                }),
              ]}
            />
            {query ? (
              <button
                type="button"
                class="search-clear"
                aria-label="Clear search"
                mix={on('click', () => {
                  clearSearch(document.getElementById('site-search') as HTMLInputElement | null)
                })}
              >
                ✕
              </button>
            ) : null}
          </label>
          <div
            id="search-dropdown-results"
            class="search-results"
            role="listbox"
            aria-label="Search results"
          >
            {results.map((item, idx) => (
              <a
                key={item.href}
                id={`search-opt-${idx}`}
                role="option"
                aria-selected={idx === activeIndex ? 'true' : 'false'}
                href={item.href}
                class={idx === activeIndex ? 'search-option active' : 'search-option'}
                mix={on('click', () => {
                  results = []
                  searched = false
                  handle.update()
                })}
              >
                <img
                  src={`/img/40/${encodeURIComponent(item.imageKey)}`}
                  alt=""
                  width={40}
                  height={40}
                  decoding="async"
                />
                <div class="search-option-body">
                  <div class="search-option-title">{item.title}</div>
                  <div class="search-option-sub">{item.subtitle}</div>
                </div>
                <span class="search-option-price">${(item.priceCents / 100).toFixed(2)}</span>
              </a>
            ))}
            {searched && results.length === 0 && query.trim() ? (
              <div class="search-empty" role="status">
                No results found
              </div>
            ) : null}
          </div>
        </form>
      </search>
    )
  }
})

export const CartBadge = clientEntry(
  import.meta.url,
  function CartBadge(
    handle: Handle<{
      id?: string
      initialCount: number
      hasSession: boolean
      connectSse?: boolean
    }>,
  ) {
    let count = handle.props.initialCount
    let syncedFromProps = handle.props.initialCount
    let pulse = false
    let pulseTimer: ReturnType<typeof setTimeout> | undefined
    let sseStarted = false
    let mounted = false

    function setCount(next: number) {
      if (next === count) return
      count = next
      pulse = true
      if (pulseTimer) clearTimeout(pulseTimer)
      pulseTimer = setTimeout(() => {
        pulse = false
        handle.update()
      }, 280)
      handle.update()
    }

    function ensureSse() {
      if (sseStarted || handle.props.connectSse === false || handle.signal.aborted) return
      sseStarted = true
      let es = new EventSource('/live?topics=cart.badge,cart.lines,orders.history,wishlist.board')
      es.addEventListener(
        'cart',
        (event) => {
          try {
            let data = JSON.parse(event.data) as { itemCount?: number; subtotalCents?: number }
            if (typeof data.itemCount === 'number') {
              setCount(data.itemCount)
              window.dispatchEvent(
                new CustomEvent('starmaster:live-cart', {
                  detail: {
                    type: 'cart',
                    itemCount: data.itemCount,
                    subtotalCents: data.subtotalCents,
                  },
                }),
              )
            }
          } catch {
            // Ignore malformed SSE payload
          }
        },
        { signal: handle.signal },
      )
      es.addEventListener(
        'orders',
        (event) => {
          try {
            let data = JSON.parse(event.data) as { orderId?: number; poNumber?: string }
            window.dispatchEvent(
              new CustomEvent('starmaster:live-orders', {
                detail: { type: 'orders', ...data },
              }),
            )
          } catch {
            // Ignore
          }
        },
        { signal: handle.signal },
      )
      es.addEventListener(
        'wishlist',
        () => {
          window.dispatchEvent(
            new CustomEvent('starmaster:live-wishlist', { detail: { type: 'wishlist' } }),
          )
        },
        { signal: handle.signal },
      )
      handle.signal.addEventListener('abort', () => es.close())
    }

    handle.queueTask(() => {
      if (mounted) return
      mounted = true

      // Bind to handle.signal (component lifetime), NOT per-render task signal!
      window.addEventListener(
        'starmaster:live-cart',
        (event) => {
          let detail = (event as CustomEvent<{ itemCount?: number }>).detail
          if (typeof detail?.itemCount === 'number') {
            setCount(detail.itemCount)
            ensureSse()
          }
        },
        { signal: handle.signal },
      )

      try {
        let channel = new BroadcastChannel(LIVE_CHANNEL)
        channel.addEventListener(
          'message',
          (event) => {
            let data = event.data as LiveBroadcastPayload | undefined
            if (!data?.type) return
            if (data.type === 'cart' && typeof data.itemCount === 'number') {
              setCount(data.itemCount)
            }
            window.dispatchEvent(new CustomEvent(`starmaster:live-${data.type}`, { detail: data }))
          },
          { signal: handle.signal },
        )
        handle.signal.addEventListener('abort', () => channel.close())
      } catch {
        // Ignore if BroadcastChannel is unsupported
      }

      if (handle.props.hasSession && handle.props.connectSse !== false) {
        let timer = setTimeout(ensureSse, 800)
        handle.signal.addEventListener('abort', () => clearTimeout(timer))
      }
      handle.signal.addEventListener('abort', () => {
        if (pulseTimer) clearTimeout(pulseTimer)
      })
    })

    return () => {
      if (handle.props.initialCount !== syncedFromProps) {
        count = handle.props.initialCount
        syncedFromProps = handle.props.initialCount
      }
      let badgeId = handle.props.id ?? 'cart-badge'
      return (
        <span
          id={badgeId}
          class={pulse ? 'cart-badge cart-badge--pulse' : 'cart-badge'}
          hidden={count <= 0}
          aria-live="polite"
        >
          {count > 0 ? count : ''}
          {count > 0 ? <span class="sr-only"> items in cart</span> : null}
        </span>
      )
    }
  },
)

export const ThemeToggle = clientEntry(import.meta.url, function ThemeToggle(handle: Handle) {
  let mode: 'light' | 'dark' | 'system' = 'system'
  let mounted = false

  function systemTheme(): 'light' | 'dark' {
    if (typeof window === 'undefined') return 'light'
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }

  function readEffective(): 'light' | 'dark' {
    return mode === 'light' || mode === 'dark' ? mode : systemTheme()
  }

  function applyToDocument(nextMode: 'light' | 'dark' | 'system') {
    mode = nextMode
    let meta = document.querySelector('meta[name="color-scheme"]')
    let scheme = mode === 'system' ? 'light dark' : mode
    if (meta) meta.setAttribute('content', scheme)
    document.documentElement.style.colorScheme = scheme
    handle.update()
  }

  handle.queueTask(() => {
    if (mounted) return
    mounted = true
    try {
      let stored = localStorage.getItem(THEME_KEY)
      if (stored === 'light' || stored === 'dark') {
        applyToDocument(stored)
      }
    } catch {
      // Ignore storage errors
    }

    let media = window.matchMedia('(prefers-color-scheme: dark)')
    media.addEventListener('change', () => handle.update(), { signal: handle.signal })

    window.addEventListener(
      'storage',
      (event) => {
        if (event.key !== THEME_KEY) return
        let v = event.newValue
        applyToDocument(v === 'light' || v === 'dark' ? v : 'system')
      },
      { signal: handle.signal },
    )
  })

  return () => {
    let current = readEffective()
    let next = current === 'dark' ? 'light' : 'dark'

    return (
      <button
        id="theme-toggle"
        type="button"
        class="theme-toggle"
        aria-pressed={mode !== 'system' ? 'true' : 'false'}
        aria-label={`Switch to ${next} mode`}
        mix={on('click', () => {
          let sys = systemTheme()
          let target: 'light' | 'dark' = readEffective() === 'dark' ? 'light' : 'dark'
          let nextMode: 'light' | 'dark' | 'system' = target === sys ? 'system' : target
          try {
            if (nextMode === 'system') localStorage.removeItem(THEME_KEY)
            else localStorage.setItem(THEME_KEY, nextMode)
          } catch {
            // Ignore storage errors
          }
          applyToDocument(nextMode)
        })}
      >
        {current === 'dark' ? (
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
          </svg>
        ) : (
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
          </svg>
        )}
      </button>
    )
  }
})

export const AuthBlock = clientEntry(
  import.meta.url,
  function AuthBlock(
    handle: Handle<{
      prefix: string
      title: string
      returnTo: string
    }>,
  ) {
    let mode: 'login' | 'signup' = 'login'
    let error = ''
    let pending = false

    return () => {
      let { prefix, title, returnTo } = handle.props
      let action = mode === 'login' ? '/auth/login' : '/auth/signup'
      let errorId = `${prefix}-${mode}-error`
      let hasError = error.length > 0

      return (
        <div class="login-block">
          <p class="auth-title" id={`${prefix}-auth-title`}>
            {mode === 'login' ? title : 'Create account'}
          </p>
          <form
            method="post"
            action={action}
            class="auth-form"
            aria-labelledby={`${prefix}-auth-title`}
            mix={on('submit', async (event) => {
              event.preventDefault()
              if (pending) return
              pending = true
              error = ''
              handle.update()
              let form = event.currentTarget as HTMLFormElement
              try {
                let res = await fetch(action, {
                  method: 'POST',
                  body: new FormData(form),
                  headers: { Accept: 'application/json' },
                })
                let payload = (await res.json()) as {
                  ok?: boolean
                  error?: string
                  redirectTo?: string
                }
                if (!res.ok || !payload.ok) {
                  error = payload.error || 'Authentication failed'
                  pending = false
                  handle.update()
                  return
                }
                window.location.assign(payload.redirectTo || returnTo || '/')
              } catch {
                error = 'Network error. Please try again.'
                pending = false
                handle.update()
              }
            })}
          >
            <input type="hidden" name="returnTo" value={returnTo} />
            <div class="field">
              <label for={`${prefix}-username`}>Username</label>
              <input
                id={`${prefix}-username`}
                type="text"
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="next"
                required
                minLength={2}
                maxLength={50}
                aria-invalid={hasError ? 'true' : 'false'}
                aria-describedby={hasError ? errorId : undefined}
              />
            </div>
            <div class="field">
              <label for={`${prefix}-password`}>Password</label>
              <input
                id={`${prefix}-password`}
                type="password"
                name="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                enterKeyHint="done"
                required
                minLength={mode === 'signup' ? 8 : 1}
                maxLength={100}
                aria-invalid={hasError ? 'true' : 'false'}
                aria-describedby={hasError ? errorId : undefined}
              />
            </div>
            <div id={errorId} class="form-error" role="alert">
              {error}
            </div>
            <button type="submit" class="btn-primary" disabled={pending}>
              {pending ? 'Working…' : mode === 'login' ? 'Log in' : 'Create account'}
            </button>
          </form>
          <button
            type="button"
            class="auth-switch"
            mix={on('click', () => {
              mode = mode === 'login' ? 'signup' : 'login'
              error = ''
              handle.update()
            })}
          >
            {mode === 'login' ? 'Create a new account' : 'Already have an account? Log in'}
          </button>
        </div>
      )
    }
  },
)
