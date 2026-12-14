import { createController, type RouterTypes } from 'remix/router'
import { and, eq, ilike, ne, type OrderByTuple } from 'remix/data-table'
import * as s from 'remix/data-schema'

import { albums, albumTracks } from '../../data/schema.ts'
import { routes } from '../../routes.ts'
import { getAlbumImage, resolveAlbumCover } from '../../utils/album-images.ts'
import { browsingResponseInit } from '../browsing-response.ts'
import { Catalog, GenreNotFoundPage, IndexPage } from './index-page.tsx'
import { AlbumNotFoundPage, ShowPage } from './show-page.tsx'
import { RelatedAlbums } from './related-albums.tsx'
import { albumSorts, type AlbumSort } from './public/sort-select.tsx'

export default createController(routes.albums, {
  actions: {
    index: (context) => renderBrowse(context),
    genre: (context) => renderBrowse(context, context.params.genre),

    async show({ db, params, render, request }) {
      let rows = await db
        .query(albums)
        .leftJoin(albumTracks, eq(albums.id, albumTracks.album_id))
        .where(eq(albums.slug, params.slug))
        .select({
          ...albums,
          trackSide: albumTracks.side,
          trackPosition: albumTracks.position,
          trackTitle: albumTracks.title,
        })
        .orderBy(albumTracks.side, 'asc')
        .orderBy(albumTracks.position, 'asc')
        .all()
      let [album] = rows

      if (!album) {
        return render(<AlbumNotFoundPage />, { status: 404 })
      }

      let tracks = rows.flatMap(({ trackSide, trackPosition, trackTitle }) =>
        trackPosition === null
          ? []
          : [{ album_id: album.id, side: trackSide, position: trackPosition, title: trackTitle }],
      )
      let imageUrls = await Promise.all(
        s
          .parse(s.array(s.string()), JSON.parse(album.image_urls))
          .map((href) => getAlbumImage(href)),
      )
      let requestedImage = Number(new URL(request.url).searchParams.get('image'))
      let startIndex =
        Number.isInteger(requestedImage) && requestedImage > 0 && requestedImage <= imageUrls.length
          ? requestedImage - 1
          : 0

      return render(
        <ShowPage album={album} tracks={tracks} imageUrls={imageUrls} startIndex={startIndex} />,
        browsingResponseInit(request),
      )
    },

    async related({ db, params, render, request }) {
      let album = await db.findOne(albums, { where: { slug: params.slug } })
      if (!album) {
        return render(<p>Record not found.</p>, {
          status: 404,
          headers: { 'Cache-Control': 'no-store' },
        })
      }

      let relatedAlbums = await db.findMany(albums, {
        where: and(ilike('genre', album.genre), ne('id', album.id)),
        orderBy: ['id', 'asc'],
        limit: 3,
      })
      relatedAlbums = await Promise.all(relatedAlbums.map(resolveAlbumCover))

      return render(<RelatedAlbums albums={relatedAlbums} />, browsingResponseInit(request))
    },
  },
})

const albumOrder: Record<AlbumSort, OrderByTuple<typeof albums>> = {
  featured: ['id', 'asc'],
  title: ['title', 'asc'],
  artist: ['artist', 'asc'],
  price: ['price', 'asc'],
  year: ['release_year', 'desc'],
}

// One URL, two representations: the whole page, or just the catalog frame it targets.
async function renderBrowse(
  { db, render, request, url }: RouterTypes['context'],
  genre?: string,
): Promise<Response> {
  let isCatalogFrame = request.headers.get('X-Remix-Target') === 'catalog'
  let sortParam = s.parseSafe(s.enum_(albumSorts), url.searchParams.get('sort'))
  let sort = sortParam.success ? sortParam.value : 'featured'
  let matchingAlbums = await db.findMany(albums, {
    where: genre ? ilike('genre', genre) : undefined,
    orderBy: albumOrder[sort],
  })

  if (genre && matchingAlbums.length === 0) {
    return isCatalogFrame
      ? render(<p>No records found in the "{genre}" category.</p>, { status: 404 })
      : render(<GenreNotFoundPage genre={genre} />, { status: 404 })
  }

  matchingAlbums = await Promise.all(matchingAlbums.map(resolveAlbumCover))

  if (isCatalogFrame) {
    let sortHrefs = Object.fromEntries(
      albumSorts.map((value) => {
        let options = { searchParams: { sort: value } }
        let href = genre
          ? routes.albums.genre.href({ genre }, options)
          : routes.albums.index.href(null, options)
        return [value, href]
      }),
    ) as Record<AlbumSort, string>

    return render(
      <Catalog albums={matchingAlbums} genre={genre} sort={sort} sortHrefs={sortHrefs} />,
      browsingResponseInit(request),
    )
  }

  let genreRows = await db.query(albums).select('genre').distinct().orderBy('genre', 'asc').all()

  return render(
    <IndexPage
      catalogSrc={url.pathname + url.search}
      firstAlbum={matchingAlbums[0]}
      genres={genreRows.map((row) => row.genre)}
    />,
    browsingResponseInit(request),
  )
}
