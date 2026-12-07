import type { Handle } from 'remix/component'
import { clientEntry, css, on } from 'remix/component'

import type { PlayerAlbum, PlayerTrack } from '../../../ui/public/now-playing-store.ts'
import { getPlayer, loadPlayer, onPlayerLoad, playTrack } from '../../../ui/public/now-playing.tsx'

export interface PlayTrackButtonProps {
  album: PlayerAlbum
  tracks: PlayerTrack[]
  index: number
}

export const PlayTrackButton = clientEntry(
  import.meta.url,
  function PlayTrackButton(handle: Handle<PlayTrackButtonProps>) {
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
      let { album, tracks, index } = handle.props
      let track = tracks[index]
      let store = getPlayer()?.nowPlayingStore
      let isPlaying =
        store?.status === 'playing' &&
        store.album?.slug === album.slug &&
        store.currentIndex === index
      let actionLabel = isPlaying ? 'Pause' : 'Play'

      return (
        <button
          type="button"
          hidden={!hydrated}
          aria-label={`${actionLabel} Side ${track.side}, track ${track.position}: ${track.title}`}
          data-play-track={`${track.side}-${track.position}`}
          data-playing={isPlaying ? 'true' : undefined}
          mix={[
            css({
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '24px',
              height: '24px',
              marginLeft: '0.5rem',
              verticalAlign: 'middle',
              background: 'linear-gradient(180deg, #5e6a7c 0%, #434d5d 55%, #343d4b 100%)',
              color: '#f1f5f9',
              borderTop: '1px solid #8594a8',
              borderLeft: '1px solid #78869a',
              borderRight: '1px solid #161b23',
              borderBottom: '1px solid #12161d',
              borderRadius: '3px',
              boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 1px 2px rgba(0, 0, 0, 0.18)',
              transition: 'filter 100ms',
              '&[hidden]': { display: 'none' },
              '&:hover': { filter: 'brightness(1.12)' },
              '&:active': {
                background: 'linear-gradient(180deg, #2d3542 0%, #3d4656 100%)',
                borderTopColor: '#12161d',
                borderLeftColor: '#161b23',
                borderRightColor: '#78869a',
                borderBottomColor: '#8594a8',
                transform: 'translateY(1px)',
              },
              '&:focus-visible': { outline: '2px solid #2c3e50', outlineOffset: '2px' },
            }),
            on('pointerenter', () => void loadPlayer().catch(() => {})),
            on('focus', () => void loadPlayer().catch(() => {})),
            on('click', () => {
              playTrack(album, tracks, index)
            }),
          ]}
        >
          <svg aria-hidden="true" width="11" height="11" viewBox="0 0 16 16" fill="currentColor">
            <path
              d={isPlaying ? 'M4 3h3v10H4V3zm5 0h3v10H9V3z' : 'M4.5 2.75L13.5 8l-9 5.25V2.75z'}
            />
          </svg>
        </button>
      )
    }
  },
)
