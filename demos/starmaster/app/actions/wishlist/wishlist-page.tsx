import type { Handle } from 'remix/component'

import type { User } from '../../data/schema.ts'
import { Layout } from '../../ui/layout.tsx'
import { AuthBlock } from '../public/shell-islands.tsx'
import { WishlistBoard, type WishlistBoardColumn } from './public/wishlist-board.tsx'

export function WishlistPage(
  handle: Handle<{
    user: User | null
    columns: WishlistBoardColumn[]
  }>,
) {
  return () => {
    let { user, columns } = handle.props

    return (
      <Layout title="Wishlist | StarMaster" showSidebar={false} includeDeferredStyles>
        <div class="wishlist-page">
          <div class="page-heading">
            <h1 id="main-heading" tabIndex={-1}>
              Wishlist board
            </h1>
            <p class="muted">
              <span class="desktop-only">
                Drag gifts between columns — Christmas, birthdays, or your own lists.
              </span>
              <span class="mobile-only">Move gifts between lists with the grip handle.</span>
            </p>
          </div>

          {!user ? (
            <div class="summary-box" style={{ maxWidth: '24rem' }}>
              <p class="muted" style={{ marginBottom: '.75rem' }}>
                Sign in to save a wishlist and sync it across tabs.
              </p>
              <AuthBlock
                prefix="wishlist"
                title="Log in to manage your wishlist"
                returnTo="/wishlist"
              />
            </div>
          ) : (
            <WishlistBoard initialColumns={columns} />
          )}
        </div>
      </Layout>
    )
  }
}
