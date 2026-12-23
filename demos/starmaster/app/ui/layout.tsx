import { unsafeHTML, type Handle, type RemixNode } from 'remix/component'
import { getContext } from 'remix/middleware/async-context'
import { getCspNonce } from 'remix/middleware/csp'

import {
  AuthBlock,
  CartBadge,
  MobileMenuButton,
  SearchBox,
  ThemeToggle,
} from '../actions/public/shell-islands.tsx'
import { getShellState } from './shell-context.ts'
import { Document } from './document.tsx'

export interface LayoutProps {
  title?: string
  description?: string
  head?: RemixNode
  activeCollectionSlug?: string
  activeCollectionIsCurrentPage?: boolean
  showSidebar?: boolean
  includeDeferredStyles?: boolean
  children?: RemixNode
}

const RESTORE_SCROLL_SCRIPT = `(()=>{try{var nav=document.getElementById('categories-nav');var v=localStorage.getItem('starmaster:scroll:categories-nav');if(nav&&v!=null){var n=Number(v);if(Number.isFinite(n))nav.scrollTop=n;}}catch(e){}document.documentElement.classList.remove('persist-scroll-pending');})();`

function userInitials(username: string): string {
  let clean = username.replace(/[^a-zA-Z0-9]/g, '')
  return (clean.slice(0, 2) || 'SM').toUpperCase()
}

export function Layout(handle: Handle<LayoutProps>) {
  return () => {
    let {
      title = 'StarMaster',
      description,
      head,
      activeCollectionSlug,
      activeCollectionIsCurrentPage = false,
      showSidebar = true,
      includeDeferredStyles = false,
      children,
    } = handle.props
    let { user, cartCount, ownerKey, pathname, collections } = getShellState()
    let nonce = getCspNonce(getContext())
    let initials = user ? userInitials(user.username) : ''

    return (
      <Document
        title={title}
        description={description}
        head={head}
        includeDeferredStyles={includeDeferredStyles}
      >
        <a href="#main-heading" class="sr-only skip-link">
          Skip to main content
        </a>

        <header class="site-header">
          <div class="header-bar">
            <div class="header-start">
              <MobileMenuButton />
              <a href="/" class="logo" data-rmx-prefetch="intent">
                <span class="logo-mark" aria-hidden="true">
                  ✦
                </span>
                StarMaster
              </a>
            </div>

            <div class="header-search">
              <SearchBox />
            </div>

            <nav class="header-actions" aria-label="Account and shopping">
              <a href="/order" class="header-action" aria-label="Cart" data-no-prefetch>
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <circle cx="9" cy="21" r="1" />
                  <circle cx="20" cy="21" r="1" />
                  <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
                </svg>
                <span class="header-action-label">Cart</span>
                <CartBadge
                  id="cart-badge"
                  initialCount={cartCount}
                  hasSession={ownerKey !== null}
                />
              </a>

              <a href="/wishlist" class="header-action desktop-only" data-no-prefetch>
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
                </svg>
                <span>Wishlist</span>
              </a>

              <a href="/order-history" class="header-action desktop-only" data-no-prefetch>
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
                  <rect x="8" y="2" width="8" height="4" rx="1" />
                  <path d="M9 14h6M9 18h6M9 10h6" />
                </svg>
                <span>Orders</span>
              </a>

              <span class="header-divider desktop-only" aria-hidden="true" />

              <button
                type="button"
                class="header-action auth-trigger"
                popoverTarget="auth-panel"
                aria-haspopup="dialog"
                aria-label={user ? `Account (${user.username})` : 'Log in or sign up'}
              >
                {user ? (
                  <span class="auth-avatar" aria-hidden="true">
                    {initials}
                  </span>
                ) : (
                  <>
                    <svg
                      width="17"
                      height="17"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      aria-hidden="true"
                    >
                      <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                      <circle cx="12" cy="7" r="4" />
                    </svg>
                    <span class="header-action-label">Log in</span>
                    <span class="desktop-only" aria-hidden="true">
                      ▾
                    </span>
                  </>
                )}
              </button>

              <div id="auth-panel" class="auth-panel" popover="auto">
                {user ? (
                  <div class="auth-menu">
                    <div class="auth-account-card">
                      <span class="auth-avatar auth-avatar--lg" aria-hidden="true">
                        {initials}
                      </span>
                      <div>
                        <div class="auth-account-name">{user.username}</div>
                        <div class="auth-account-sub">Signed in</div>
                      </div>
                    </div>
                    <a href="/order" class="auth-menu-link" data-no-prefetch>
                      <span>Cart</span>
                      <CartBadge
                        id="cart-badge-auth"
                        initialCount={cartCount}
                        hasSession={ownerKey !== null}
                        connectSse={false}
                      />
                    </a>
                    <a href="/wishlist" class="auth-menu-link" data-no-prefetch>
                      Wishlist
                    </a>
                    <a href="/order-history" class="auth-menu-link" data-no-prefetch>
                      Order history
                    </a>
                    <form method="post" action="/auth/logout">
                      <button type="submit" class="btn-outline" style={{ width: '100%' }}>
                        Sign out
                      </button>
                    </form>
                  </div>
                ) : (
                  <div>
                    <AuthBlock prefix="header" title="Log in to StarMaster" returnTo={pathname} />
                    <nav class="auth-guest-nav" aria-label="Shopping shortcuts">
                      <a href="/order" class="auth-menu-link" data-no-prefetch>
                        <span>Cart</span>
                        <CartBadge
                          id="cart-badge-auth"
                          initialCount={cartCount}
                          hasSession={ownerKey !== null}
                          connectSse={false}
                        />
                      </a>
                      <a href="/wishlist" class="auth-menu-link" data-no-prefetch>
                        Wishlist
                      </a>
                      <a href="/order-history" class="auth-menu-link" data-no-prefetch>
                        Order history
                      </a>
                    </nav>
                  </div>
                )}
              </div>
            </nav>
          </div>
        </header>

        <div class={showSidebar ? 'app-shell' : 'app-shell app-shell--no-sidebar'}>
          <button
            type="button"
            id="sidebar-scrim"
            class="sidebar-scrim"
            aria-label="Close categories"
          />
          <nav
            id="categories-nav"
            class="sidebar"
            aria-label="Collections"
            data-persist-scroll="starmaster:scroll:categories-nav"
          >
            <h2>Collections</h2>
            <ul>
              {collections.map((col) => {
                let current: 'page' | 'location' | undefined =
                  activeCollectionSlug === col.slug
                    ? activeCollectionIsCurrentPage
                      ? 'page'
                      : 'location'
                    : undefined
                return (
                  <li key={col.slug}>
                    <a href={`/${col.slug}`} data-rmx-prefetch="intent" aria-current={current}>
                      {col.name}
                    </a>
                  </li>
                )
              })}
            </ul>
          </nav>
          <script nonce={nonce} innerHTML={unsafeHTML(RESTORE_SCROLL_SCRIPT)} />

          <main id="main-content" class="main-content">
            {children}
          </main>
        </div>

        <footer class="site-footer">
          <div class="footer-inner">
            <a href="/" class="footer-logo" data-rmx-prefetch="intent">
              <span class="logo-mark" aria-hidden="true">
                ✦
              </span>
              StarMaster
            </a>
            <nav class="footer-links" aria-label="Site">
              <a href="/architecture" data-rmx-prefetch="intent">
                Architecture
              </a>
              <a href="/analytics" data-no-prefetch>
                Analytics
              </a>
              <a
                href="https://github.com/remix-run/remix"
                target="_blank"
                rel="noreferrer"
                aria-label="View Remix on GitHub"
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path d="M12 .5a12 12 0 0 0-3.79 23.39c.6.11.82-.26.82-.58v-2.04c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.49 1 .11-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.62-5.48 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.22.7.82.58A12 12 0 0 0 12 .5Z" />
                </svg>
              </a>
            </nav>
            <ThemeToggle />
          </div>
        </footer>

        <div id="toast-container" aria-live="polite" aria-atomic="true" />
      </Document>
    )
  }
}
