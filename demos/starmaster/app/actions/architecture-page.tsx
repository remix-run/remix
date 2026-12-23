import type { Handle } from 'remix/component'

import { Layout } from '../ui/layout.tsx'
import { ArchitectureTabs } from './public/architecture-tabs.tsx'

export function ArchitecturePage(_handle: Handle) {
  return () => (
    <Layout title="Architecture | StarMaster" showSidebar={false} includeDeferredStyles>
      <header class="arch-hero">
        <div style={{ maxWidth: '38rem' }}>
          <p class="hero-eyebrow">Remix 3 Web-Standards Architecture</p>
          <h1
            id="main-heading"
            class="count-heading"
            tabIndex={-1}
            style={{ marginBottom: '.5rem' }}
          >
            Architecture
          </h1>
          <p class="hero-lede">
            StarMaster on Remix 3 serves the exact 1,008,768-product NextFaster SQLite + FTS5
            catalog with inline critical CSS, deferred off-screen shelves, selective{' '}
            <code>clientEntry()</code> islands, and real-time SSE + BroadcastChannel sync.
          </p>
          <ul class="arch-tags" aria-label="Core technologies">
            <li class="arch-tag">Remix 3 Router</li>
            <li class="arch-tag">Remix Component SSR</li>
            <li class="arch-tag">SQLite + FTS5</li>
            <li class="arch-tag">Inline Critical CSS</li>
            <li class="arch-tag">SSE + BroadcastChannel</li>
            <li class="arch-tag">Strict CSP Nonces</li>
          </ul>
        </div>

        <div class="arch-flow" aria-hidden="true">
          <span class="arch-node">Navigate</span>
          <span>→</span>
          <span class="arch-node arch-node--accent">HTML + Inline CSS</span>
          <span>→</span>
          <span class="arch-node">Remix Islands</span>
          <span>→</span>
          <span class="arch-node">Frame / SSE</span>
        </div>
      </header>

      <section class="panel-card" aria-labelledby="wire-comparison-heading">
        <h2 id="wire-comparison-heading">Critical path vs. SPA waterfalls</h2>
        <p class="muted" style={{ marginBottom: '1rem' }}>
          Render-blocking bytes required before First Contentful Paint on a cold load.
        </p>
        <div class="wire-bar-row">
          <span>SPA / NextFaster</span>
          <div class="wire-bar-track">
            <div class="wire-bar-fill wire-bar-fill--muted" style={{ width: '100%' }} />
          </div>
          <span class="subcategory-meta">~723 KiB JS + CSS</span>
        </div>
        <div class="wire-bar-row">
          <span>StarMaster (CDN CSS)</span>
          <div class="wire-bar-track">
            <div class="wire-bar-fill wire-bar-fill--muted" style={{ width: '28%' }} />
          </div>
          <span class="subcategory-meta">21.5 KiB blocking CSS (2nd origin)</span>
        </div>
        <div class="wire-bar-row">
          <strong>StarMaster (Remix 3)</strong>
          <div class="wire-bar-track">
            <div class="wire-bar-fill" style={{ width: '6%' }} />
          </div>
          <strong class="subcategory-meta" style={{ color: 'var(--accent1)' }}>
            0 blocking CSS reqs (~1.8 KiB inline)
          </strong>
        </div>
      </section>

      <ArchitectureTabs />

      <section class="panel-card">
        <h2>Core Web Vitals comparison</h2>
        <p class="muted">Architectural levers engineered to win on cold, warm, and mobile loads.</p>
        <div class="table-scroll">
          <table class="compare-table">
            <thead>
              <tr>
                <th scope="col">Vital</th>
                <th scope="col">Reference StarMaster</th>
                <th scope="col">Remix 3 StarMaster</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <strong>LCP &amp; FCP</strong>
                </td>
                <td>Render-blocking cross-origin stylesheet (21.5 KB) before first paint</td>
                <td>Inline critical CSS (~1.8 KB br) + preloaded same-origin WebP hero</td>
              </tr>
              <tr>
                <td>
                  <strong>CLS</strong>
                </td>
                <td>Fixed media dimensions (0.0001 shift on live analytics)</td>
                <td>0.0000 across every route via explicit aspect ratios &amp; system fonts</td>
              </tr>
              <tr>
                <td>
                  <strong>INP</strong>
                </td>
                <td>Runtime attribute expression eval + SSE round-trip</td>
                <td>Direct Remix island handlers + yield-to-paint optimistic updates</td>
              </tr>
              <tr>
                <td>
                  <strong>Navigation</strong>
                </td>
                <td>Speculation Rules prefetch (full MPA reload)</td>
                <td>Intent hover + pointerdown prefetch + Remix Frame swaps</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <footer class="muted" style={{ fontSize: '.82rem', marginTop: '1rem' }}>
        Catalog dataset sourced from{' '}
        <a href="https://next-faster.vercel.app/" target="_blank" rel="noreferrer">
          NextFaster
        </a>{' '}
        · Reference demo:{' '}
        <a href="https://starmaster.fly.dev/" target="_blank" rel="noreferrer">
          StarMaster
        </a>{' '}
        · Framework:{' '}
        <a href="https://github.com/remix-run/remix" target="_blank" rel="noreferrer">
          Remix 3
        </a>
      </footer>
    </Layout>
  )
}
