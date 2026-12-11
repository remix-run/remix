import { clientEntry, on, type Handle } from 'remix/component'

type ArchTabId = 'compare' | 'remix' | 'sse' | 'server'

const TABS: ReadonlyArray<{ id: ArchTabId; label: string }> = [
  { id: 'compare', label: 'vs React' },
  { id: 'remix', label: 'Remix 3' },
  { id: 'sse', label: 'Live SSE' },
  { id: 'server', label: 'Server & SQLite' },
]

export const ArchitectureTabs = clientEntry(
  import.meta.url,
  function ArchitectureTabs(handle: Handle) {
    let active: ArchTabId = 'compare'

    return () => (
      <section class="panel-card" aria-label="Architecture deep dive">
        <div class="arch-tabs" role="tablist" aria-label="Architecture topics">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              id={`arch-tab-${tab.id}`}
              type="button"
              role="tab"
              class="arch-tab"
              aria-selected={active === tab.id ? 'true' : 'false'}
              aria-controls={`arch-panel-${tab.id}`}
              tabIndex={active === tab.id ? 0 : -1}
              mix={on('click', () => {
                active = tab.id
                handle.update()
              })}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div
          id="arch-panel-compare"
          role="tabpanel"
          aria-labelledby="arch-tab-compare"
          hidden={active !== 'compare'}
        >
          <div class="arch-grid">
            <article class="arch-card">
              <h3>Component → direct markup</h3>
              <p>
                Remix components run setup once and update explicitly via{' '}
                <code>handle.update()</code>. Static catalog shelves never ship to the browser at
                all.
              </p>
              <pre class="arch-code">{`export const CartBadge = clientEntry(
  import.meta.url,
  function CartBadge(handle: Handle<{ initialCount: number }>) {
    let count = handle.props.initialCount
    return () => <span hidden={count <= 0}>{count}</span>
  }
)`}</pre>
            </article>
            <article class="arch-card">
              <h3>Debounced search without hooks</h3>
              <p>
                Local closure state + standard <code>AbortController</code> + <code>on()</code>{' '}
                event listeners keep search typing under 16ms INP even on 4× throttled mobile CPUs.
              </p>
              <pre class="arch-code">{`on('input', (event) => {
  query = event.currentTarget.value
  clearTimeout(timer)
  timer = setTimeout(() => runSearch(query), 110)
})`}</pre>
            </article>
          </div>
        </div>

        <div
          id="arch-panel-remix"
          role="tabpanel"
          aria-labelledby="arch-tab-remix"
          hidden={active !== 'remix'}
        >
          <div class="arch-grid">
            <article class="arch-card">
              <h3>Inline critical CSS + deferred stylesheet</h3>
              <p>
                Above-the-fold styles inline under a per-request CSP nonce (~1.8 KB Brotli) so Cold
                FCP and LCP never wait on an external stylesheet handshake. Secondary styles load
                immutable from <code>/styles.css?v=1</code>.
              </p>
            </article>
            <article class="arch-card">
              <h3>Intent prefetching + Frame swaps</h3>
              <p>
                Hovering or pressing a link with <code>data-rmx-prefetch="intent"</code> warms the
                HTML response in memory before click, paired with Speculation Rules for full-doc
                navigations.
              </p>
            </article>
          </div>
        </div>

        <div
          id="arch-panel-sse"
          role="tabpanel"
          aria-labelledby="arch-tab-sse"
          hidden={active !== 'sse'}
        >
          <div class="arch-flow" style={{ marginBottom: '1rem' }}>
            <span class="arch-node">Tab A action</span>
            <span aria-hidden="true">→</span>
            <span class="arch-node">POST /api/cart/*</span>
            <span aria-hidden="true">→</span>
            <span class="arch-node arch-node--accent">live-bus + BroadcastChannel</span>
            <span aria-hidden="true">→</span>
            <span class="arch-node">Tab B badge, cart, orders &amp; wishlist</span>
          </div>
          <p class="muted">
            One lightweight <code>GET /live</code> Server-Sent Events stream plus same-browser{' '}
            <code>BroadcastChannel</code> keeps cart counts, cart line items, order history, and
            wishlist board columns synchronized across tabs without polling.
          </p>
        </div>

        <div
          id="arch-panel-server"
          role="tabpanel"
          aria-labelledby="arch-tab-server"
          hidden={active !== 'server'}
        >
          <div class="arch-grid">
            <article class="arch-card">
              <h3>Real 1,008,768-row SQLite + FTS5</h3>
              <p>
                Seeded from the NextFaster catalog dump into WAL-mode SQLite with{' '}
                <code>products_fts</code> (<code>unicode61 remove_diacritics 2</code>),{' '}
                <code>mmap_size=256MB</code>, and bounded LRU caches matching StarMaster’s exact
                query boundaries.
              </p>
            </article>
            <article class="arch-card">
              <h3>Disk-cached WebP imagery</h3>
              <p>
                <code>/img/:size/:key</code> transforms original catalog photographs into immutable
                cached WebP assets at exact <code>40×40</code>, <code>48×48</code>,{' '}
                <code>96×96</code>, and <code>256×256</code> sizes with{' '}
                <code>Cache-Control: public, max-age=31536000, immutable</code>.
              </p>
            </article>
          </div>
        </div>
      </section>
    )
  },
)
