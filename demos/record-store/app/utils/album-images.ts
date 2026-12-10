import * as path from 'node:path'
import type { Database } from 'remix/data-table'
import { and, inList, notNull } from 'remix/data-table'

import type { Album } from '../data/schema.ts'
import { albumTracks } from '../data/schema.ts'
import type { PlayerAlbum } from '../ui/public/now-playing-store.ts'
import { assets, albumImageWidths } from './assets.ts'

export interface AlbumImage {
  src: string
  srcSet?: string
}

export interface AlbumWithCover extends Album {
  cover_srcset?: string
  // What the player needs to play the album's preview, when it has one.
  preview?: PlayerAlbum
}

export async function getAlbumImageHref(
  href: string,
  transform: 'album-image-640' | 'album-thumbnail' = 'album-image-640',
): Promise<string> {
  if (!href.startsWith('/images/') || href === '/images/placeholder.jpg') return href

  return assets.getHref(path.resolve(import.meta.dirname, '..', href.slice(1)), {
    transform: [transform],
  })
}

export async function getAlbumImage(href: string): Promise<AlbumImage> {
  let src = await getAlbumImageHref(href)
  if (src === href) return { src }

  let candidates = await Promise.all(
    albumImageWidths.map(async (width) => {
      let url = await assets.getHref(path.resolve(import.meta.dirname, '..', href.slice(1)), {
        transform: [`album-image-${width}`],
      })
      return `${url} ${width}w`
    }),
  )
  return { src, srcSet: candidates.join(', ') }
}

export async function resolveAlbumCover(album: Album): Promise<AlbumWithCover> {
  let image = await getAlbumImage(album.cover_url)
  return { ...album, cover_url: image.src, cover_srcset: image.srcSet }
}

/** An album's preview is the recorded clip of `track`, one of its tracks. */
export async function getAlbumPreview(
  album: Album,
  track: { title: string; audio_url: string },
): Promise<PlayerAlbum> {
  return {
    slug: album.slug,
    title: album.title,
    artist: album.artist,
    coverThumbnailUrl: await getAlbumImageHref(album.cover_url, 'album-thumbnail'),
    previewTitle: track.title,
    previewUrl: track.audio_url,
  }
}

/** Resolves the covers for a list of record cards and attaches each album's preview. */
export async function resolveAlbumCards(db: Database, albums: Album[]): Promise<AlbumWithCover[]> {
  if (albums.length === 0) return []
  let clipTracks = await db.findMany(albumTracks, {
    where: and(
      inList(
        'album_id',
        albums.map((album) => album.id),
      ),
      notNull('audio_url'),
    ),
    orderBy: [
      ['side', 'asc'],
      ['position', 'asc'],
    ],
  })

  return Promise.all(
    albums.map(async (album) => {
      let track = clipTracks.find((clipTrack) => clipTrack.album_id === album.id)
      let [card, preview] = await Promise.all([
        resolveAlbumCover(album),
        track?.audio_url
          ? getAlbumPreview(album, { title: track.title, audio_url: track.audio_url })
          : undefined,
      ])
      return { ...card, preview }
    }),
  )
}
