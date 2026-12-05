import type { Handle } from 'remix/component'

import type { CategorySummary, SubcollectionSection } from '../../data/catalog.ts'
import { Breadcrumbs } from '../../ui/breadcrumbs.tsx'
import { Layout } from '../../ui/layout.tsx'

export function CategoryPage(
  handle: Handle<{ category: CategorySummary; sections: SubcollectionSection[] }>,
) {
  return () => {
    let { category, sections } = handle.props

    return (
      <Layout
        title={`${category.name} | StarMaster`}
        description={`Browse ${category.productCount.toLocaleString('en-US')} products in ${category.name}.`}
        activeCollectionSlug={category.collectionSlug}
      >
        <Breadcrumbs
          items={[
            { label: 'Home', href: '/' },
            {
              label: category.collectionName,
              href: `/${encodeURIComponent(category.collectionSlug)}`,
            },
            {
              label: category.name,
              href: `/products/${encodeURIComponent(category.slug)}`,
              current: true,
            },
          ]}
        />
        <div class="catalog-page">
          <h1 id="main-heading" class="count-heading" tabIndex={-1}>
            {category.productCount.toLocaleString('en-US')} Products
          </h1>
          {sections.map((section, sectionIdx) => (
            <section
              key={section.id}
              class={
                sectionIdx < 2
                  ? 'subcollection-section'
                  : 'subcollection-section collection-section--deferred'
              }
            >
              <h2>{section.name}</h2>
              <div class="subcategory-grid">
                {section.subcategories.map((sub, subIdx) => (
                  <a
                    key={sub.slug}
                    class="subcategory-card"
                    href={`/products/${encodeURIComponent(category.slug)}/${encodeURIComponent(sub.slug)}`}
                    data-rmx-prefetch="intent"
                  >
                    <img
                      src={`/img/48/${encodeURIComponent(sub.imageKey)}`}
                      alt=""
                      width={48}
                      height={48}
                      loading={sectionIdx === 0 && subIdx < 6 ? 'eager' : 'lazy'}
                      decoding="async"
                      fetchPriority={sectionIdx === 0 && subIdx === 0 ? 'high' : undefined}
                    />
                    <div>
                      <div class="subcategory-name">{sub.name}</div>
                      <div class="subcategory-meta">
                        {sub.productCount.toLocaleString('en-US')} products
                      </div>
                    </div>
                  </a>
                ))}
              </div>
            </section>
          ))}
        </div>
      </Layout>
    )
  }
}
