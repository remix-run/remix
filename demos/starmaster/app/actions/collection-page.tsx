import type { Handle } from 'remix/component'

import type { CollectionInfo } from '../data/catalog.ts'
import { Breadcrumbs } from '../ui/breadcrumbs.tsx'
import { Layout } from '../ui/layout.tsx'

export function CollectionPage(handle: Handle<{ collection: CollectionInfo }>) {
  return () => {
    let { collection } = handle.props
    return (
      <Layout
        title={`${collection.name} | StarMaster`}
        description={`Browse ${collection.categories.length} categories in ${collection.name}.`}
        activeCollectionSlug={collection.slug}
        activeCollectionIsCurrentPage
      >
        <Breadcrumbs
          items={[
            { label: 'Home', href: '/' },
            {
              label: collection.name,
              href: `/${encodeURIComponent(collection.slug)}`,
              current: true,
            },
          ]}
        />
        <div class="catalog-page">
          <h1 id="main-heading" class="count-heading" tabIndex={-1}>
            {collection.name}
          </h1>
          <div class="category-grid">
            {collection.categories.map((cat, idx) => (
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
                  loading={idx < 12 ? 'eager' : 'lazy'}
                  decoding="async"
                  fetchPriority={idx === 0 ? 'high' : undefined}
                />
                <span>{cat.name}</span>
              </a>
            ))}
          </div>
        </div>
      </Layout>
    )
  }
}
