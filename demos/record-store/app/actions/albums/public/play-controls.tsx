import type { Handle } from 'remix/component'
import { clientEntry, css, on } from 'remix/component'

import {
  nowPlayingStore,
  type PlayerAlbum,
  type PlayerTrack,
} from '../../../ui/public/now-playing-store.ts'

export interface PlayControlsProps {
  album: PlayerAlbum
  tracks: PlayerTrack[]
}

const bevelButtonStyle = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '0.45rem',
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
  '&:hover:not(:disabled)': { filter: 'brightness(1.12)' },
  '&:active:not(:disabled)': {
    background: 'linear-gradient(180deg, #2d3542 0%, #3d4656 100%)',
    borderTopColor: '#12161d',
    borderLeftColor: '#161b23',
    borderRightColor: '#78869a',
    borderBottomColor: '#8594a8',
    transform: 'translateY(1px)',
  },
  '&:focus-visible': { outline: '2px solid #2c3e50', outlineOffset: '2px' },
})

export const PlayRecordButton = clientEntry(
  import.meta.url,
  function PlayRecordButton(handle: Handle<PlayControlsProps>) {
    let hydrated = false

    handle.queueTask(() => {
      if (handle.signal.aborted) return
      hydrated = true
      nowPlayingStore.subscribe(() => {
        handle.update()
      }, handle.signal)
      handle.update()
    })

    return () => {
      let { album, tracks } = handle.props
      let isCurrentAlbum =
        nowPlayingStore.status !== 'idle' && nowPlayingStore.album?.slug === album.slug
      let isPlaying = isCurrentAlbum && nowPlayingStore.status === 'playing'
      let label = !isCurrentAlbum ? 'Play record' : isPlaying ? 'Pause' : 'Resume'

      return (
        <button
          type="button"
          hidden={!hydrated}
          data-play-record
          mix={[
            bevelButtonStyle,
            css({
              padding: '0.45rem 0.9rem',
              marginBottom: '1rem',
              fontSize: '0.95rem',
              fontWeight: 600,
            }),
            on('click', () => {
              if (isCurrentAlbum) {
                nowPlayingStore.toggle()
              } else {
                nowPlayingStore.playAlbum(album, tracks, 0)
              }
            }),
          ]}
        >
          {isPlaying ? (
            <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
              <path d="M4 3h3v10H4V3zm5 0h3v10H9V3z" />
            </svg>
          ) : (
            <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
              <path d="M4.5 2.75L13.5 8l-9 5.25V2.75z" />
            </svg>
          )}
          {label}
        </button>
      )
    }
  },
)

export const PlayableTracklist = clientEntry(
  import.meta.url,
  function PlayableTracklist(handle: Handle<PlayControlsProps>) {
    let hydrated = false

    handle.queueTask(() => {
      if (handle.signal.aborted) return
      hydrated = true
      nowPlayingStore.subscribe(() => {
        handle.update()
      }, handle.signal)
      handle.update()
    })

    return () => {
      let { album, tracks } = handle.props
      let indexedTracks = tracks.map((track, index) => ({ ...track, index }))

      return (
        <section aria-labelledby="tracks-heading" mix={css({ marginTop: '1lh' })}>
          <h2 id="tracks-heading" mix={css({ fontSize: 'inherit' })}>
            Tracks
          </h2>
          {Array.from(
            Map.groupBy(indexedTracks, (track) => track.side),
            ([side, sideTracks]) => (
              <div key={side}>
                <h3 mix={css({ font: 'inherit', textDecoration: 'underline' })}>Side {side}</h3>
                <ol mix={css({ listStylePosition: 'inside' })}>
                  {sideTracks.map((track) => {
                    let isPlaying =
                      nowPlayingStore.status === 'playing' &&
                      nowPlayingStore.album?.slug === album.slug &&
                      nowPlayingStore.currentIndex === track.index
                    let actionLabel = isPlaying ? 'Pause' : 'Play'

                    return (
                      <li
                        key={track.position}
                        value={track.position}
                        data-playing={isPlaying ? 'true' : undefined}
                        mix={css({
                          margin: '0.25rem 0',
                          padding: '0.15rem 0.35rem',
                          borderRadius: '3px',
                          '&[data-playing="true"]': {
                            background: '#dcfce7',
                            color: '#14532d',
                            fontWeight: 600,
                          },
                        })}
                      >
                        {track.title}
                        <button
                          type="button"
                          hidden={!hydrated}
                          aria-label={`${actionLabel} Side ${track.side}, track ${track.position}: ${track.title}`}
                          data-play-track={`${track.side}-${track.position}`}
                          mix={[
                            bevelButtonStyle,
                            css({
                              width: '24px',
                              height: '24px',
                              marginLeft: '0.5rem',
                              verticalAlign: 'middle',
                            }),
                            on('click', () => {
                              nowPlayingStore.playAlbum(album, tracks, track.index)
                            }),
                          ]}
                        >
                          {isPlaying ? (
                            <svg
                              aria-hidden="true"
                              width="11"
                              height="11"
                              viewBox="0 0 16 16"
                              fill="currentColor"
                            >
                              <path d="M4 3h3v10H4V3zm5 0h3v10H9V3z" />
                            </svg>
                          ) : (
                            <svg
                              aria-hidden="true"
                              width="11"
                              height="11"
                              viewBox="0 0 16 16"
                              fill="currentColor"
                            >
                              <path d="M4.5 2.75L13.5 8l-9 5.25V2.75z" />
                            </svg>
                          )}
                        </button>
                      </li>
                    )
                  })}
                </ol>
              </div>
            ),
          )}
        </section>
      )
    }
  },
)
