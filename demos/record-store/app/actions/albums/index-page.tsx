import type { Handle } from 'remix/component'
import { Frame, css } from 'remix/component'

import type { AlbumWithCover } from '../../utils/album-images.ts'
import { getAlbumGenreLabel } from '../../data/album-genres.ts'
import { routes } from '../../routes.ts'
import { AlbumCard, AlbumCoverPreload } from '../../ui/album-card.tsx'
import { AlbumSearchForm } from '../../ui/album-search-form.tsx'
import { Layout } from '../../ui/layout.tsx'
import type { AlbumSort } from './public/sort-select.tsx'
import { SortSelect } from './public/sort-select.tsx'

export interface IndexPageProps {
  catalogSrc: string
  firstAlbum: AlbumWithCover | undefined
  genres: string[]
}

export function IndexPage(handle: Handle<IndexPageProps>) {
  return () => {
    let { catalogSrc, firstAlbum, genres } = handle.props

    return (
      <Layout head={<AlbumCoverPreload album={firstAlbum} />}>
        <h1>Browse Records</h1>

        <div class="card" mix={css({ marginBottom: '2rem' })}>
          <AlbumSearchForm />
        </div>

        <div class="card" mix={css({ marginBottom: '2rem' })}>
          <h3>Browse by Category</h3>
          <div mix={css({ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '1rem' })}>
            <a
              data-rmx-prefetch="intent"
              data-rmx-target="catalog"
              href={routes.albums.index.href()}
              class="btn btn-secondary"
            >
              All
            </a>
            {genres.map((genre) => (
              <a
                data-rmx-prefetch="intent"
                data-rmx-target="catalog"
                href={routes.albums.genre.href({ genre })}
                class="btn btn-secondary"
              >
                {getAlbumGenreLabel(genre)}
              </a>
            ))}
          </div>
        </div>

        <Frame name="catalog" src={catalogSrc} />
      </Layout>
    )
  }
}

export interface CatalogProps {
  albums: AlbumWithCover[]
  genre?: string
  sort: AlbumSort
  sortHrefs: Record<AlbumSort, string>
}

export function Catalog(handle: Handle<CatalogProps>) {
  return () => {
    let { albums, genre, sort, sortHrefs } = handle.props

    return (
      <section aria-labelledby="catalog-heading">
        <div
          mix={css({
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '1rem',
            marginBottom: '1rem',
          })}
        >
          <h2 id="catalog-heading">
            {genre ? getAlbumGenreLabel(genre) : 'All Records'} ({albums.length})
          </h2>
          <form
            method="GET"
            action={genre ? routes.albums.genre.href({ genre }) : routes.albums.index.href()}
            data-rmx-target="catalog"
            mix={css({ display: 'flex', gap: '0.5rem' })}
          >
            <SortSelect value={sort} hrefs={sortHrefs} />
            <noscript>
              <button type="submit" class="btn btn-secondary">
                Sort
              </button>
            </noscript>
          </form>
        </div>

        <div class="grid">
          {albums.map((album, index) => (
            <AlbumCard album={album} imageLoading={index < 4 ? 'eager' : 'lazy'} />
          ))}
        </div>
      </section>
    )
  }
}

export function GenreNotFoundPage(handle: Handle<{ genre: string }>) {
  return () => (
    <Layout>
      <div class="card">
        <h1>Category Not Found</h1>
        <p>No records found in the "{handle.props.genre}" category.</p>
        <p mix={css({ marginTop: '1rem' })}>
          <a data-rmx-prefetch="intent" href={routes.albums.index.href()} class="btn">
            Browse All Records
          </a>
        </p>
      </div>
    </Layout>
  )
}
