import type { Handle } from 'remix/component'
import { clientEntry, css, on } from 'remix/component'

import type { PlayerAlbum } from './now-playing-store.ts'
import { getPlayer, loadPlayer, onPlayerLoad, playAlbum } from './now-playing.tsx'

export interface PlayPreviewButtonProps {
  album: PlayerAlbum
  /** Overlay the bottom-right corner of the nearest positioned ancestor, such as a record cover. */
  overlay?: boolean
}

export const PlayPreviewButton = clientEntry(
  import.meta.url,
  function PlayPreviewButton(handle: Handle<PlayPreviewButtonProps>) {
    let hydrated = false

    handle.queueTask(() => {
      if (handle.signal.aborted) return
      hydrated = true
      // Until the player loads nothing can be playing, so subscribe only once it exists.
      let player = getPlayer()
      if (player) {
        player.nowPlayingStore.subscribe(() => handle.update(), handle.signal)
      } else {
        onPlayerLoad(() => {
          getPlayer()?.nowPlayingStore.subscribe(() => handle.update(), handle.signal)
          handle.update()
        }, handle.signal)
      }
      handle.update()
    })

    return () => {
      let { album, overlay } = handle.props
      let store = getPlayer()?.nowPlayingStore
      let isPlaying = store?.status === 'playing' && store.album?.slug === album.slug
      let actionLabel = isPlaying ? 'Pause preview' : 'Play preview'

      return (
        <button
          type="button"
          hidden={!hydrated}
          title={`${actionLabel}: ${album.previewTitle}`}
          aria-label={`${actionLabel}: ${album.previewTitle} from ${album.title}`}
          data-play-album={album.slug}
          data-playing={isPlaying ? 'true' : undefined}
          mix={[
            css({
              flexShrink: 0,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '36px',
              height: '36px',
              borderRadius: '50%',
              background: 'rgba(20, 24, 31, 0.82)',
              color: 'white',
              boxShadow: '0 1px 4px rgba(0, 0, 0, 0.4)',
              transition: 'background-color 100ms, transform 100ms',
              '&[hidden]': { display: 'none' },
              '&:hover': { background: '#14181f', transform: 'scale(1.08)' },
              '&[data-playing]': { background: '#15803d' },
              '&:focus-visible': { outline: '2px solid #2c3e50', outlineOffset: '2px' },
            }),
            overlay && css({ position: 'absolute', right: '0.5rem', bottom: '0.5rem' }),
            on('pointerenter', () => void loadPlayer().catch(() => {})),
            on('focus', () => void loadPlayer().catch(() => {})),
            on('click', () => {
              playAlbum(album)
            }),
          ]}
        >
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <path
              d={isPlaying ? 'M4 3h3v10H4V3zm5 0h3v10H9V3z' : 'M4.5 2.75L13.5 8l-9 5.25V2.75z'}
            />
          </svg>
        </button>
      )
    }
  },
)
