import type { Handle } from 'remix/component'

import { formatPrice, type ProductInfo } from '../../data/catalog-types.ts'
import { Breadcrumbs } from '../../ui/breadcrumbs.tsx'
import { Layout } from '../../ui/layout.tsx'
import { ProductActions } from './public/product-actions.tsx'

export function ProductPage(
  handle: Handle<{
    product: ProductInfo
    related: ProductInfo[]
    isLoggedIn: boolean
    isSaved: boolean
  }>,
) {
  return () => {
    let { product, related, isLoggedIn, isSaved } = handle.props
    let heroUrl = `/img/256/${encodeURIComponent(product.imageKey)}`
    let catEncoded = encodeURIComponent(product.categorySlug)
    let subEncoded = encodeURIComponent(product.subcategorySlug)
    let subHref = `/products/${catEncoded}/${subEncoded}`

    return (
      <Layout
        title={`${product.name} | StarMaster`}
        description={product.description}
        activeCollectionSlug={product.collectionSlug}
        head={<link rel="preload" as="image" href={heroUrl} fetchPriority="high" />}
      >
        <Breadcrumbs
          items={[
            { label: 'Home', href: '/' },
            {
              label: product.collectionName,
              href: `/${encodeURIComponent(product.collectionSlug)}`,
            },
            { label: product.categoryName, href: `/products/${catEncoded}` },
            { label: product.subcategoryName, href: subHref },
            {
              label: product.name,
              href: `${subHref}/${encodeURIComponent(product.slug)}`,
              current: true,
            },
          ]}
        />

        <div class="product-detail">
          <h1 id="main-heading" tabIndex={-1}>
            {product.name}
          </h1>
          <div class="product-detail-main">
            <img
              class="product-hero"
              src={heroUrl}
              alt={product.name}
              width={256}
              height={256}
              loading="eager"
              fetchPriority="high"
              decoding="async"
            />
            <p class="product-description">{product.description}</p>
          </div>

          <p class="product-price">{formatPrice(product.priceCents)}</p>

          <ProductActions
            productSlug={product.slug}
            isLoggedIn={isLoggedIn}
            initialSaved={isSaved}
          />

          {related.length > 0 ? (
            <section class="related-products" aria-labelledby="related-heading">
              <h2 id="related-heading">Explore more products</h2>
              <div class="product-grid">
                {related.map((item) => (
                  <a
                    key={item.slug}
                    class="product-card"
                    href={`/products/${encodeURIComponent(item.categorySlug)}/${encodeURIComponent(item.subcategorySlug)}/${encodeURIComponent(item.slug)}`}
                    data-rmx-prefetch="intent"
                  >
                    <img
                      src={`/img/48/${encodeURIComponent(item.imageKey)}`}
                      alt=""
                      width={48}
                      height={48}
                      loading="lazy"
                      decoding="async"
                    />
                    <div class="product-card-body">
                      <div class="product-card-name">{item.name}</div>
                      <p class="product-card-desc">{item.description}</p>
                      <div class="product-card-price">{formatPrice(item.priceCents)}</div>
                    </div>
                  </a>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </Layout>
    )
  }
}
