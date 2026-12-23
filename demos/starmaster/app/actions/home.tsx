import type { Handle } from 'remix/component'

import { Layout } from '../ui/layout.tsx'
import { getShellState } from '../ui/shell-context.ts'

export function HomePage(_handle: Handle) {
  return () => {
    let { collections, stats } = getShellState()

    return (
      <Layout
        title="StarMaster"
        description={`Explore ${stats.totalProducts.toLocaleString('en-US')} products across ${stats.totalCollections} collections on StarMaster.`}
      >
        <section class="hero-card" aria-labelledby="main-heading">
          <div>
            <p class="hero-eyebrow">Meridian Index</p>
            <h1 id="main-heading" class="catalog-banner" tabIndex={-1}>
              Browse the <em>{stats.totalProducts.toLocaleString('en-US')}</em>-SKU catalog
            </h1>
            <p class="hero-lede">
              Server-rendered shelves, live cart and search over the wire—built with Remix 3 for
              instant paint, zero layout shift, and sub-frame interaction latency.
            </p>
          </div>
          <dl class="hero-stats">
            <div class="hero-stat">
              <dt class="hero-stat-label">Products</dt>
              <dd class="hero-stat-val">{stats.totalProducts.toLocaleString('en-US')}</dd>
            </div>
            <div class="hero-stat">
              <dt class="hero-stat-label">Collections</dt>
              <dd class="hero-stat-val">{stats.totalCollections}</dd>
            </div>
            <div class="hero-stat">
              <dt class="hero-stat-label">Categories</dt>
              <dd class="hero-stat-val">{stats.totalCategories}</dd>
            </div>
          </dl>
        </section>

        <div>
          {collections.map((col, colIdx) => {
            let isFirst = colIdx === 0
            return (
              <section
                key={col.slug}
                class={
                  isFirst ? 'collection-section' : 'collection-section collection-section--deferred'
                }
              >
                <div class="collection-header">
                  <span class="collection-num">{String(col.index).padStart(2, '0')} ·</span>
                  <h2>
                    <a
                      href={`/${encodeURIComponent(col.slug)}`}
                      class="collection-heading"
                      data-rmx-prefetch="intent"
                    >
                      {col.name}
                    </a>
                  </h2>
                </div>
                <div class="category-grid">
                  {col.categories.map((cat, catIdx) => (
                    <a
                      key={cat.slug}
                      class="category-tile"
                      href={`/products/${encodeURIComponent(cat.slug)}`}
                      data-rmx-prefetch="intent"
                    >
                      <img
                        src={`/img/48/${encodeURIComponent(cat.imageKey)}`}
                        alt=""
                        width={48}
                        height={48}
                        loading={isFirst && catIdx < 8 ? 'eager' : 'lazy'}
                        decoding="async"
                        fetchPriority={isFirst && catIdx === 0 ? 'high' : undefined}
                      />
                      <span>{cat.name}</span>
                    </a>
                  ))}
                </div>
              </section>
            )
          })}
        </div>
      </Layout>
    )
  }
}
