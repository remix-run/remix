import type { Handle } from 'remix/component'
import { Portal, css, on, ref } from 'remix/component'

import { nowPlayingStore } from './now-playing-store.ts'

const iconButtonStyle = css({
  flexShrink: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: '50%',
  color: 'white',
  transition: 'background 0.2s',
  '&:hover': { background: 'rgba(255, 255, 255, 0.25)' },
  '&:focus-visible': { outline: '2px solid white', outlineOffset: '2px' },
})

// Loaded on demand by the `NowPlaying` host in `now-playing.tsx`, which keeps it mounted across
// navigations.
export function NowPlayingBar(handle: Handle) {
  let wrapperEl: HTMLDivElement | null = null
  let progressEl: HTMLProgressElement | null = null
  let rafId: number | null = null
  // Closing stops the store straight away, so the bar keeps its album until it has slid shut.
  let shownAlbum = nowPlayingStore.status === 'idle' ? null : nowPlayingStore.album
  let closing = false

  function stopProgressLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
  }

  function syncProgress() {
    if (!progressEl) return
    let max = nowPlayingStore.duration
    progressEl.max = max
    progressEl.value = Math.min(max, Math.max(0, nowPlayingStore.elapsed))
  }

  function syncLoopState() {
    syncProgress()
    if (nowPlayingStore.status !== 'playing') {
      stopProgressLoop()
      return
    }
    if (rafId !== null || handle.signal.aborted) return
    function frame() {
      rafId = null
      if (handle.signal.aborted || nowPlayingStore.status !== 'playing') return
      syncProgress()
      rafId = requestAnimationFrame(frame)
    }
    rafId = requestAnimationFrame(frame)
  }

  async function slideShut() {
    closing = true
    await handle.update()
    try {
      // Empty when the closing animation is unsupported or disabled for reduced motion.
      await Promise.all((wrapperEl?.getAnimations() ?? []).map((animation) => animation.finished))
    } catch {
      // Playing again cancels the closing animation.
    }
    if (!closing || handle.signal.aborted) return
    closing = false
    shownAlbum = null
    void handle.update()
  }

  handle.queueTask(() => {
    if (handle.signal.aborted) return
    handle.signal.addEventListener('abort', stopProgressLoop, { once: true })
    nowPlayingStore.subscribe(() => {
      let { album, status } = nowPlayingStore
      if (status !== 'idle' && album) {
        shownAlbum = album
        closing = false
        void handle.update()
      } else if (shownAlbum && !closing) {
        void slideShut()
      }
      syncLoopState()
    }, handle.signal)
    syncLoopState()
  })

  function closePlayer() {
    let album = nowPlayingStore.album
    nowPlayingStore.stop()
    // The closed album's play button exists only on pages that show the album.
    let playButton = album
      ? document.querySelector<HTMLButtonElement>(`[data-play-album="${album.slug}"]`)
      : null
    if (playButton && !playButton.hidden) {
      playButton.focus()
      return
    }
    let main = document.querySelector<HTMLElement>('main')
    main?.focus()
  }

  return () => {
    let album = shownAlbum
    if (!album) {
      wrapperEl = null
      progressEl = null
      return null
    }

    let { status, duration } = nowPlayingStore
    let isPlaying = status === 'playing'

    return (
      // The layout's slot sits under the header and sticks to the top of the window.
      <Portal container={document.getElementById('now-playing-slot') ?? undefined}>
        <div
          data-closing={closing ? 'true' : undefined}
          mix={[
            ref((node) => {
              wrapperEl = node
            }),
            css({
              // Out of flow, so the bar slides over the page instead of pushing it down. Clicks beside
              // the bar reach the page.
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              pointerEvents: 'none',
              display: 'grid',
              gridTemplateRows: '1fr',
              animation: 'now-playing-open 220ms cubic-bezier(0.22, 1, 0.36, 1)',
              '&[data-closing]': {
                animation: 'now-playing-close 180ms ease-in forwards',
              },
              '@keyframes now-playing-open': { from: { gridTemplateRows: '0fr' } },
              '@keyframes now-playing-close': { to: { gridTemplateRows: '0fr' } },
              '@media (prefers-reduced-motion: reduce)': {
                '&, &[data-closing]': { animation: 'none' },
              },
            }),
          ]}
        >
          <div
            mix={css({
              // Bottom-aligned so the bar slides out from under the header instead of unrolling.
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'flex-end',
              minHeight: 0,
              overflow: 'hidden',
              // Room for the bar's shadow.
              paddingBottom: '6px',
            })}
          >
            <aside
              data-now-playing-bar
              data-state={status}
              aria-label="Now playing"
              mix={css({
                flexShrink: 0,
                display: 'flex',
                alignItems: 'center',
                gap: '0.75rem',
                width: 'fit-content',
                maxWidth: 'min(calc(100% - 40px), 560px)',
                margin: '0 auto',
                padding: '0.5rem 0.75rem',
                background: '#2c3e50',
                color: 'white',
                borderRadius: '0 0 8px 8px',
                boxShadow: '0 2px 4px rgba(0, 0, 0, 0.1)',
                pointerEvents: 'auto',
                viewTransitionName: 'now-playing-bar',
                '@media (max-width: 768px)': {
                  width: '100%',
                  maxWidth: 'none',
                  padding: '0.5rem 20px',
                  borderRadius: 0,
                },
              })}
            >
              <div
                data-now-playing-disc
                mix={css({
                  position: 'relative',
                  flexShrink: 0,
                  width: '40px',
                  height: '40px',
                  borderRadius: '50%',
                  overflow: 'hidden',
                  animation: 'now-playing-spin 6s linear infinite',
                  animationPlayState: isPlaying ? 'running' : 'paused',
                  '@keyframes now-playing-spin': { to: { transform: 'rotate(360deg)' } },
                  '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
                  '&::after': {
                    content: '""',
                    position: 'absolute',
                    inset: 0,
                    margin: 'auto',
                    width: '8px',
                    height: '8px',
                    borderRadius: '50%',
                    background: '#2c3e50',
                  },
                })}
              >
                <img
                  src={album.coverThumbnailUrl}
                  alt=""
                  width={40}
                  height={40}
                  mix={css({ display: 'block', width: '100%', height: '100%', objectFit: 'cover' })}
                />
              </div>

              <div mix={css({ flex: 1, minWidth: 0 })}>
                <p
                  aria-live="polite"
                  aria-atomic="true"
                  data-now-playing-text
                  mix={css({
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontSize: '0.875rem',
                    lineHeight: 1.4,
                    // A phone is too narrow for one line, and cutting it off would hide the track.
                    '@media (max-width: 768px)': { whiteSpace: 'normal' },
                  })}
                >
                  <strong>
                    {album.artist} - {album.previewTitle}
                  </strong>
                </p>
                <progress
                  data-now-playing-progress
                  aria-label="Track progress"
                  value={0}
                  max={duration}
                  mix={[
                    ref((node) => {
                      progressEl = node
                      syncLoopState()
                    }),
                    css({
                      appearance: 'none',
                      display: 'block',
                      width: '100%',
                      height: '4px',
                      marginTop: '0.3rem',
                      border: 'none',
                      borderRadius: '2px',
                      overflow: 'hidden',
                      background: 'rgba(255, 255, 255, 0.2)',
                      '&::-webkit-progress-bar': { background: 'transparent' },
                      '&::-webkit-progress-value': { background: 'white' },
                      '&::-moz-progress-bar': { background: 'white' },
                    }),
                  ]}
                />
              </div>

              <button
                type="button"
                aria-label={isPlaying ? 'Pause' : 'Play'}
                mix={[
                  iconButtonStyle,
                  css({ width: '36px', height: '36px', background: 'rgba(255, 255, 255, 0.14)' }),
                  on('click', () => {
                    nowPlayingStore.toggle()
                  }),
                ]}
              >
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                >
                  <path
                    d={
                      isPlaying ? 'M4 3h3v10H4V3zm5 0h3v10H9V3z' : 'M4.5 2.75L13.5 8l-9 5.25V2.75z'
                    }
                  />
                </svg>
              </button>
              <button
                type="button"
                aria-label="Close player"
                mix={[
                  iconButtonStyle,
                  css({ width: '24px', height: '24px', opacity: 0.8 }),
                  on('click', closePlayer),
                ]}
              >
                <svg aria-hidden="true" width="10" height="10" viewBox="0 0 12 12" fill="none">
                  <path
                    d="M2.5 2.5l7 7M9.5 2.5l-7 7"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </aside>
          </div>
        </div>
      </Portal>
    )
  }
}
