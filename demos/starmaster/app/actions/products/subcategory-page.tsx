import type { Handle } from 'remix/component'

import { formatPrice, type ProductInfo, type SubcategoryInfo } from '../../data/catalog-types.ts'
import { Breadcrumbs } from '../../ui/breadcrumbs.tsx'
import { Layout } from '../../ui/layout.tsx'

export function SubcategoryPage(
  handle: Handle<{
    subcategory: SubcategoryInfo
    products: ProductInfo[]
  }>,
) {
  return () => {
    let { subcategory, products } = handle.props
    let catEncoded = encodeURIComponent(subcategory.categorySlug)
    let subEncoded = encodeURIComponent(subcategory.slug)
    let basePath = `/products/${catEncoded}/${subEncoded}`

    return (
      <Layout
        title={`${subcategory.name} | StarMaster`}
        description={`Explore ${products.length.toLocaleString('en-US')} ${subcategory.name} products.`}
        activeCollectionSlug={subcategory.collectionSlug}
      >
        <Breadcrumbs
          items={[
            { label: 'Home', href: '/' },
            {
              label: subcategory.collectionName,
              href: `/${encodeURIComponent(subcategory.collectionSlug)}`,
            },
            { label: subcategory.categoryName, href: `/products/${catEncoded}` },
            { label: subcategory.name, href: basePath, current: true },
          ]}
        />
        <div class="catalog-page">
          <h1 id="main-heading" class="count-heading" tabIndex={-1}>
            {products.length.toLocaleString('en-US')}{' '}
            {products.length === 1 ? 'Product' : 'Products'}
          </h1>
          <div class="product-grid">
            {products.map((prod, idx) => (
              <a
                key={prod.slug}
                class="product-card"
                href={`${basePath}/${encodeURIComponent(prod.slug)}`}
                data-rmx-prefetch="intent"
              >
                <img
                  src={`/img/48/${encodeURIComponent(prod.imageKey)}`}
                  alt=""
                  width={48}
                  height={48}
                  loading={idx < 8 ? 'eager' : 'lazy'}
                  decoding="async"
                  fetchPriority={idx === 0 ? 'high' : undefined}
                />
                <div class="product-card-body">
                  <div class="product-card-name">{prod.name}</div>
                  <p class="product-card-desc">{prod.description}</p>
                  <div class="product-card-price">{formatPrice(prod.priceCents)}</div>
                </div>
              </a>
            ))}
          </div>
        </div>
      </Layout>
    )
  }
}
