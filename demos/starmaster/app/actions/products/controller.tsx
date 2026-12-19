import { createController } from 'remix/router'
import { Auth } from 'remix/middleware/auth'
import { and, eq } from 'remix/data-table'

import {
  getCategory,
  getCategorySubcollections,
  getProduct,
  getProductsBySubcategory,
  getSubcategory,
} from '../../data/catalog.ts'
import { wishlistItems, type User } from '../../data/schema.ts'
import { routes } from '../../routes.ts'
import { NotFoundPage } from '../../ui/not-found-page.tsx'
import { CategoryPage } from './category-page.tsx'
import { ProductPage } from './product-page.tsx'
import { SubcategoryPage } from './subcategory-page.tsx'

export default createController(routes.products, {
  actions: {
    category({ params, render }) {
      let category = getCategory(params.category)
      if (!category) {
        return render(
          <NotFoundPage
            message="Category not found"
            description="The category you requested could not be found on StarMaster."
          />,
          { status: 404, headers: { 'Cache-Control': 'private, no-cache' } },
        )
      }
      let sections = getCategorySubcollections(category)
      return render(<CategoryPage category={category} sections={sections} />, {
        headers: { 'Cache-Control': 'private, no-cache' },
      })
    },

    subcategory({ params, render }) {
      let subcategory = getSubcategory(params.category, params.subcategory)
      if (!subcategory) {
        return render(
          <NotFoundPage
            message="Subcategory not found"
            description="The subcategory you requested could not be found on StarMaster."
          />,
          { status: 404, headers: { 'Cache-Control': 'private, no-cache' } },
        )
      }
      let products = getProductsBySubcategory(subcategory)
      return render(<SubcategoryPage subcategory={subcategory} products={products} />, {
        headers: { 'Cache-Control': 'private, no-cache' },
      })
    },

    async show({ db, params, render, get }) {
      let found = getProduct(params.category, params.subcategory, params.product)
      if (!found) {
        return render(
          <NotFoundPage
            message="Product not found"
            description="The product you requested could not be found on StarMaster."
          />,
          { status: 404, headers: { 'Cache-Control': 'private, no-cache' } },
        )
      }

      let authState = get(Auth)
      let user = authState?.ok ? (authState.identity as User) : null
      let isSaved = false
      if (user) {
        let saved = await db.findOne(wishlistItems, {
          where: and(eq('user_id', user.id), eq('product_slug', found.product.slug)),
        })
        isSaved = saved !== null
      }

      return render(
        <ProductPage
          product={found.product}
          related={found.related}
          isLoggedIn={user !== null}
          isSaved={isSaved}
        />,
        { headers: { 'Cache-Control': 'private, no-cache' } },
      )
    },
  },
})
