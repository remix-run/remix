import type { Handle } from 'remix/component'
import { Portal, css, on, ref } from 'remix/component'

import { nowPlayingStore } from './now-playing-store.ts'

const METER_BAR_COUNT = 8
const METER_BAR_INDICES = Array.from({ length: METER_BAR_COUNT }, (_, i) => i)
const VIEWPORT_MARGIN = 16
const NARROW_MEDIA_QUERY = '(max-width: 768px)'
const POSITION_STORAGE_KEY = 'record-store-now-playing-pos'

interface StoredPosition {
  rx: number
  ry: number
}

const bevelButtonStyle = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'linear-gradient(180deg, #5e6a7c 0%, #434d5d 55%, #343d4b 100%)',
  color: '#f1f5f9',
  borderTop: '1px solid #8594a8',
  borderLeft: '1px solid #78869a',
  borderRight: '1px solid #161b23',
  borderBottom: '1px solid #12161d',
  borderRadius: '3px',
  boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.14)',
  transition: 'filter 100ms',
  '&:hover:not(:disabled)': { filter: 'brightness(1.12)' },
  '&:active:not(:disabled)': {
    background: 'linear-gradient(180deg, #2d3542 0%, #3d4656 100%)',
    borderTopColor: '#12161d',
    borderLeftColor: '#161b23',
    borderRightColor: '#78869a',
    borderBottomColor: '#8594a8',
    transform: 'translateY(1px)',
  },
  '&:focus-visible': { outline: '2px solid #67ff9a', outlineOffset: '1px' },
  '&:disabled': { opacity: 0.38, cursor: 'default' },
})

const meterBarStyle = css({
  width: '4px',
  height: '2px',
  borderRadius: '1px',
  background: '#163022',
  transition: 'height 60ms linear, background-color 60ms linear',
  '&[data-level="1"]': { height: '4px', background: '#22c55e' },
  '&[data-level="2"]': { height: '7px', background: '#4ade80' },
  '&[data-level="3"]': { height: '10px', background: '#4ade80' },
  '&[data-level="4"]': { height: '13px', background: '#86efac' },
  '&[data-level="5"]': { height: '16px', background: '#facc15' },
  '&[data-level="6"]': { height: '18px', background: '#fb7185' },
})

const srOnlyStyle = css({
  position: 'absolute',
  width: '1px',
  height: '1px',
  padding: 0,
  margin: '-1px',
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
})

function formatElapsed(seconds: number): string {
  let total = Math.max(0, Math.floor(seconds))
  let mins = Math.floor(total / 60)
  let secs = total % 60
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function readStoredPosition(): StoredPosition | null {
  try {
    let raw = localStorage.getItem(POSITION_STORAGE_KEY)
    if (!raw) return null
    let parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as StoredPosition).rx === 'number' &&
      typeof (parsed as StoredPosition).ry === 'number' &&
      Number.isFinite((parsed as StoredPosition).rx) &&
      Number.isFinite((parsed as StoredPosition).ry)
    ) {
      return {
        rx: clamp((parsed as StoredPosition).rx, 0, 1),
        ry: clamp((parsed as StoredPosition).ry, 0, 1),
      }
    }
  } catch {
    // Storage may be unavailable.
  }
  return null
}

function writeStoredPosition(position: StoredPosition | null) {
  try {
    if (position === null) {
      localStorage.removeItem(POSITION_STORAGE_KEY)
    } else {
      localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify(position))
    }
  } catch {
    // Storage may be unavailable.
  }
}

// Loaded on demand by the `NowPlaying` host in `now-playing.tsx`, which keeps it mounted across
// navigations.
export function NowPlayingDock(handle: Handle) {
  let dockEl: HTMLElement | null = null
  let progressEl: HTMLProgressElement | null = null
  let timeEl: HTMLSpanElement | null = null
  let meterEl: HTMLDivElement | null = null
  let rafId: number | null = null

  let isNarrow = false
  let storedPosition: StoredPosition | null = null
  let activePointerId: number | null = null
  let dragStartX = 0
  let dragStartY = 0
  let dragStartLeft = 0
  let dragStartTop = 0
  let dragMoved = false

  function getBounds() {
    let width = dockEl?.offsetWidth ?? 328
    let height = dockEl?.offsetHeight ?? 190
    let maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - VIEWPORT_MARGIN - width)
    let maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - VIEWPORT_MARGIN - height)
    return {
      minLeft: VIEWPORT_MARGIN,
      maxLeft,
      minTop: VIEWPORT_MARGIN,
      maxTop,
      baseLeft: maxLeft,
      baseTop: maxTop,
    }
  }

  function applyTranslate(left: number, top: number) {
    if (!dockEl) return
    let { minLeft, maxLeft, minTop, maxTop, baseLeft, baseTop } = getBounds()
    let clampedLeft = clamp(left, minLeft, maxLeft)
    let clampedTop = clamp(top, minTop, maxTop)
    dockEl.style.translate = `${Math.round(clampedLeft - baseLeft)}px ${Math.round(clampedTop - baseTop)}px`
    return { left: clampedLeft, top: clampedTop, minLeft, maxLeft, minTop, maxTop }
  }

  function saveFromCoords(left: number, top: number) {
    let { minLeft, maxLeft, minTop, maxTop } = getBounds()
    let rangeX = maxLeft - minLeft
    let rangeY = maxTop - minTop
    storedPosition = {
      rx: rangeX > 0 ? clamp((left - minLeft) / rangeX, 0, 1) : 1,
      ry: rangeY > 0 ? clamp((top - minTop) / rangeY, 0, 1) : 1,
    }
    writeStoredPosition(storedPosition)
  }

  function applyPosition() {
    if (!dockEl) return
    if (isNarrow || storedPosition === null) {
      dockEl.style.translate = ''
      return
    }
    let { minLeft, maxLeft, minTop, maxTop } = getBounds()
    let left = minLeft + storedPosition.rx * (maxLeft - minLeft)
    let top = minTop + storedPosition.ry * (maxTop - minTop)
    applyTranslate(left, top)
  }

  function resetPosition() {
    storedPosition = null
    writeStoredPosition(null)
    if (dockEl) dockEl.style.translate = ''
  }

  function stopProgressLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
  }

  function syncReadouts() {
    let elapsed = Math.max(0, nowPlayingStore.elapsed)
    let max = nowPlayingStore.duration
    if (progressEl) {
      progressEl.max = max
      progressEl.value = Math.min(max, elapsed)
    }
    if (timeEl) {
      timeEl.textContent = formatElapsed(elapsed)
    }
    if (meterEl) {
      let levels = nowPlayingStore.getLevels(METER_BAR_COUNT)
      let bars = meterEl.children
      for (let i = 0; i < bars.length; i++) {
        let level = Math.round((levels[i] ?? 0) * 6)
        bars[i]!.setAttribute('data-level', String(level))
      }
    }
  }

  function startProgressLoop() {
    if (rafId !== null || handle.signal.aborted || nowPlayingStore.status !== 'playing') return
    function frame() {
      rafId = null
      if (handle.signal.aborted || nowPlayingStore.status !== 'playing') return
      syncReadouts()
      rafId = requestAnimationFrame(frame)
    }
    rafId = requestAnimationFrame(frame)
  }

  function syncLoopState() {
    syncReadouts()
    if (nowPlayingStore.status === 'playing') {
      startProgressLoop()
    } else {
      stopProgressLoop()
    }
  }

  handle.queueTask(() => {
    if (handle.signal.aborted) return
    storedPosition = readStoredPosition()
    let media = window.matchMedia(NARROW_MEDIA_QUERY)
    isNarrow = media.matches
    media.addEventListener(
      'change',
      (event) => {
        isNarrow = event.matches
        applyPosition()
      },
      { signal: handle.signal },
    )
    window.addEventListener('resize', applyPosition, { signal: handle.signal })
    handle.signal.addEventListener('abort', stopProgressLoop, { once: true })
    nowPlayingStore.subscribe(() => {
      handle.update()
      syncLoopState()
    }, handle.signal)
    syncLoopState()
    applyPosition()
  })

  function closePlayer() {
    let track = nowPlayingStore.currentTrack
    nowPlayingStore.stop()
    // The closed track's button exists only while its album page is showing.
    let playButton = track
      ? document.querySelector<HTMLButtonElement>(
          `[data-play-track="${track.side}-${track.position}"]`,
        )
      : null
    if (playButton && !playButton.hidden) {
      playButton.focus()
      return
    }
    let main = document.querySelector<HTMLElement>('main')
    main?.focus()
  }

  function onHandlePointerDown(event: PointerEvent) {
    if (isNarrow || event.button !== 0 || !dockEl) return
    let target = event.currentTarget as HTMLElement
    target.setPointerCapture(event.pointerId)
    target.setAttribute('data-dragging', 'true')
    activePointerId = event.pointerId
    dragStartX = event.clientX
    dragStartY = event.clientY
    let rect = dockEl.getBoundingClientRect()
    dragStartLeft = rect.left
    dragStartTop = rect.top
    dragMoved = false
  }

  function onHandlePointerMove(event: PointerEvent) {
    if (activePointerId !== event.pointerId || isNarrow || !dockEl) return
    let dx = event.clientX - dragStartX
    let dy = event.clientY - dragStartY
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) dragMoved = true
    applyTranslate(dragStartLeft + dx, dragStartTop + dy)
  }

  function finishDrag(event: PointerEvent) {
    if (activePointerId !== event.pointerId) return
    let target = event.currentTarget as HTMLElement
    if (target.hasPointerCapture(event.pointerId)) {
      target.releasePointerCapture(event.pointerId)
    }
    target.removeAttribute('data-dragging')
    activePointerId = null
    if (dragMoved && dockEl && !isNarrow) {
      let rect = dockEl.getBoundingClientRect()
      saveFromCoords(rect.left, rect.top)
    }
  }

  function onHandleKeyDown(event: KeyboardEvent) {
    if (isNarrow || !dockEl) return
    if (event.key === 'Home') {
      event.preventDefault()
      resetPosition()
      return
    }
    let step = event.shiftKey ? 64 : 16
    let dx = 0
    let dy = 0
    if (event.key === 'ArrowLeft') dx = -step
    else if (event.key === 'ArrowRight') dx = step
    else if (event.key === 'ArrowUp') dy = -step
    else if (event.key === 'ArrowDown') dy = step
    else return

    event.preventDefault()
    let rect = dockEl.getBoundingClientRect()
    let applied = applyTranslate(rect.left + dx, rect.top + dy)
    if (applied) saveFromCoords(applied.left, applied.top)
  }

  return () => {
    let { album, currentTrack, status, hasPrev, hasNext, duration } = nowPlayingStore
    if (status === 'idle' || !album || !currentTrack) {
      dockEl = null
      progressEl = null
      timeEl = null
      meterEl = null
      return null
    }

    let isPlaying = status === 'playing'
    let marqueeText = `${album.artist} – ${currentTrack.title}`

    return (
      <Portal>
        <aside
          data-now-playing-dock
          data-state={status}
          aria-label="Now playing"
          mix={[
            ref((node) => {
              dockEl = node
              applyPosition()
            }),
            css({
              position: 'fixed',
              right: '1rem',
              bottom: '1rem',
              width: '328px',
              maxWidth: 'calc(100vw - 2rem)',
              zIndex: 100,
              background: 'linear-gradient(180deg, #4b5563 0%, #333b47 52%, #252b35 100%)',
              color: '#e2e8f0',
              borderTop: '1px solid #768499',
              borderLeft: '1px solid #69768a',
              borderRight: '1px solid #161a21',
              borderBottom: '1px solid #11151b',
              borderRadius: '6px',
              padding: '0.35rem 0.625rem 0.625rem',
              boxShadow: '0 12px 28px rgba(0, 0, 0, 0.42), 0 0 0 1px #14181f',
              viewTransitionName: 'now-playing-dock',
              animation: 'now-playing-slide-in 220ms cubic-bezier(0.22, 1, 0.36, 1) both',
              '@keyframes now-playing-slide-in': {
                from: { opacity: 0, transform: 'translateY(16px)' },
                to: { opacity: 1, transform: 'translateY(0)' },
              },
              '@media (max-width: 768px)': {
                left: '16px',
                right: '16px',
                width: 'auto',
                maxWidth: 'none',
                bottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
              },
              '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
            }),
          ]}
        >
          <div
            mix={css({
              display: 'flex',
              alignItems: 'center',
              gap: '0.45rem',
              margin: '-0.35rem -0.625rem 0.5rem',
              padding: '0.25rem 0.45rem 0.25rem 0.625rem',
              background: 'linear-gradient(90deg, #1b222c 0%, #2b3544 50%, #1b222c 100%)',
              borderBottom: '1px solid #141920',
              borderRadius: '5px 5px 0 0',
            })}
          >
            <button
              type="button"
              data-now-playing-handle
              aria-label="Move player"
              aria-describedby="now-playing-move-hint"
              mix={[
                css({
                  flex: 1,
                  minWidth: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  padding: '0.1rem 0',
                  touchAction: 'none',
                  cursor: 'grab',
                  userSelect: 'none',
                  borderRadius: '2px',
                  '&[data-dragging="true"]': { cursor: 'grabbing' },
                  '&:focus-visible': { outline: '2px solid #67ff9a', outlineOffset: '1px' },
                  '@media (max-width: 768px)': { cursor: 'default', touchAction: 'auto' },
                }),
                on('pointerdown', (event) => onHandlePointerDown(event)),
                on('pointermove', (event) => onHandlePointerMove(event)),
                on('pointerup', (event) => finishDrag(event)),
                on('pointercancel', (event) => finishDrag(event)),
                on('dblclick', () => {
                  if (!isNarrow) resetPosition()
                }),
                on('keydown', (event) => onHandleKeyDown(event)),
              ]}
            >
              <span
                mix={css({
                  fontFamily: "ui-monospace, 'SFMono-Regular', 'Courier New', monospace",
                  fontSize: '0.625rem',
                  fontWeight: 700,
                  letterSpacing: '0.16em',
                  color: '#cbd5e1',
                  whiteSpace: 'nowrap',
                })}
              >
                NOW PLAYING
              </span>
              <span
                aria-hidden="true"
                mix={css({
                  flex: 1,
                  height: '4px',
                  borderTop: '1px solid rgba(255, 255, 255, 0.16)',
                  borderBottom: '1px solid rgba(0, 0, 0, 0.55)',
                })}
              />
            </button>
            <span id="now-playing-move-hint" mix={srOnlyStyle}>
              Use arrow keys to move, Home to reset
            </span>
            <button
              type="button"
              aria-label="Close player"
              data-now-playing-close
              mix={[
                bevelButtonStyle,
                css({ width: '20px', height: '20px', borderRadius: '2px', flexShrink: 0 }),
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
          </div>

          <div
            mix={css({
              display: 'grid',
              gridTemplateColumns: '54px minmax(0, 1fr)',
              alignItems: 'center',
              gap: '0.625rem',
            })}
          >
            <div
              mix={css({
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '54px',
                height: '54px',
                borderRadius: '50%',
                background: '#131820',
                borderTop: '1px solid #0c1016',
                borderLeft: '1px solid #0c1016',
                borderRight: '1px solid #596577',
                borderBottom: '1px solid #596577',
                boxShadow: 'inset 0 2px 5px rgba(0, 0, 0, 0.75)',
              })}
            >
              <div
                data-now-playing-disc
                mix={css({
                  position: 'relative',
                  width: '46px',
                  height: '46px',
                  borderRadius: '50%',
                  overflow: 'hidden',
                  border: '1px solid #0f172a',
                  animation: 'now-playing-spin 6s linear infinite',
                  animationPlayState: isPlaying ? 'running' : 'paused',
                  '@keyframes now-playing-spin': {
                    from: { transform: 'rotate(0deg)' },
                    to: { transform: 'rotate(360deg)' },
                  },
                  '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
                  '&::after': {
                    content: '""',
                    position: 'absolute',
                    inset: 0,
                    margin: 'auto',
                    width: '10px',
                    height: '10px',
                    borderRadius: '50%',
                    background: '#1f2630',
                    border: '2px solid #94a3b8',
                  },
                })}
              >
                <img
                  src={album.coverThumbnailUrl}
                  alt=""
                  width={46}
                  height={46}
                  mix={css({ width: '100%', height: '100%', objectFit: 'cover' })}
                />
              </div>
            </div>

            <div
              mix={css({
                minWidth: 0,
                background: '#08110c',
                color: '#67ff9a',
                fontFamily: "ui-monospace, 'SFMono-Regular', 'Courier New', monospace",
                borderTop: '1px solid #040806',
                borderLeft: '1px solid #040806',
                borderRight: '1px solid #525f72',
                borderBottom: '1px solid #5e6b7f',
                borderRadius: '3px',
                padding: '0.4rem 0.5rem',
                boxShadow: 'inset 0 2px 6px rgba(0, 0, 0, 0.85)',
              })}
            >
              <div
                mix={css({
                  display: 'flex',
                  alignItems: 'flex-end',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                })}
              >
                <div mix={css({ display: 'flex', alignItems: 'baseline', gap: '0.35rem' })}>
                  <span
                    aria-hidden="true"
                    mix={css({
                      fontSize: '0.75rem',
                      color: isPlaying ? '#67ff9a' : '#facc15',
                      textShadow: isPlaying
                        ? '0 0 6px rgba(103, 255, 154, 0.65)'
                        : '0 0 6px rgba(250, 204, 21, 0.5)',
                    })}
                  >
                    {isPlaying ? '▶' : '❚❚'}
                  </span>
                  <span
                    data-now-playing-time
                    mix={[
                      ref((node) => {
                        timeEl = node
                        syncReadouts()
                      }),
                      css({
                        fontSize: '1.125rem',
                        fontWeight: 700,
                        lineHeight: 1,
                        letterSpacing: '0.06em',
                        fontVariantNumeric: 'tabular-nums',
                        textShadow: '0 0 8px rgba(103, 255, 154, 0.55)',
                      }),
                    ]}
                  >
                    0:00
                  </span>
                </div>

                <div
                  data-now-playing-meter
                  aria-hidden="true"
                  mix={[
                    ref((node) => {
                      meterEl = node
                      syncReadouts()
                    }),
                    css({
                      display: 'flex',
                      alignItems: 'flex-end',
                      gap: '2px',
                      height: '18px',
                    }),
                  ]}
                >
                  {METER_BAR_INDICES.map((index) => (
                    <span key={index} data-meter-bar={index} data-level="0" mix={meterBarStyle} />
                  ))}
                </div>
              </div>

              <span aria-live="polite" aria-atomic="true" data-now-playing-track mix={srOnlyStyle}>
                {currentTrack.title}
              </span>

              <div
                aria-hidden="true"
                mix={css({
                  width: '100%',
                  marginTop: '0.35rem',
                  paddingTop: '0.25rem',
                  borderTop: '1px solid rgba(103, 255, 154, 0.14)',
                  overflow: 'hidden',
                  whiteSpace: 'nowrap',
                  fontSize: '0.8125rem',
                  lineHeight: 1.3,
                  color: '#86efac',
                  textShadow: '0 0 6px rgba(103, 255, 154, 0.45)',
                })}
              >
                <span
                  mix={css({
                    display: 'inline-block',
                    minWidth: '100%',
                    animation: 'now-playing-marquee 12s linear infinite',
                    animationPlayState: isPlaying ? 'running' : 'paused',
                    '@keyframes now-playing-marquee': {
                      '0%, 12%': { transform: 'translateX(0)' },
                      '56%': { transform: 'translateX(-100%)' },
                      '56.01%': { transform: 'translateX(100%)' },
                      '100%': { transform: 'translateX(0)' },
                    },
                    '@media (prefers-reduced-motion: reduce)': {
                      display: 'block',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      animation: 'none',
                    },
                  })}
                >
                  {marqueeText}
                </span>
              </div>
            </div>
          </div>

          <a
            href={album.href}
            data-rmx-prefetch="intent"
            data-now-playing-album
            mix={css({
              display: 'block',
              marginTop: '0.45rem',
              fontSize: '0.75rem',
              lineHeight: 1.3,
              color: '#cbd5e1',
              textDecoration: 'none',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              '&:hover': { color: '#67ff9a', textDecoration: 'underline' },
            })}
          >
            {album.title} · {album.artist}
          </a>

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
                height: '8px',
                marginTop: '0.4rem',
                borderTop: '1px solid #0e1319',
                borderLeft: '1px solid #0e1319',
                borderRight: '1px solid #596577',
                borderBottom: '1px solid #637085',
                borderRadius: '2px',
                overflow: 'hidden',
                background: '#0a1210',
                accentColor: '#4ade80',
                '&::-webkit-progress-bar': { background: '#0a1210' },
                '&::-webkit-progress-value': {
                  background: 'linear-gradient(90deg, #22c55e 0%, #67ff9a 100%)',
                },
                '&::-moz-progress-bar': {
                  background: 'linear-gradient(90deg, #22c55e 0%, #67ff9a 100%)',
                },
              }),
            ]}
          />

          <div
            mix={css({
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: '0.35rem',
              marginTop: '0.5rem',
            })}
          >
            <button
              type="button"
              aria-label="Previous track"
              data-now-playing-prev
              disabled={!hasPrev}
              mix={[
                bevelButtonStyle,
                css({ height: '28px' }),
                on('click', () => {
                  nowPlayingStore.prev()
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
                <path d="M3 3h2v10H3V3zm3.5 5L14 3v10L6.5 8z" />
              </svg>
            </button>
            <button
              type="button"
              aria-label={isPlaying ? 'Pause' : 'Play'}
              data-now-playing-toggle
              mix={[
                bevelButtonStyle,
                css({ height: '28px' }),
                on('click', () => {
                  nowPlayingStore.toggle()
                }),
              ]}
            >
              {isPlaying ? (
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                >
                  <path d="M4 3h3v10H4V3zm5 0h3v10H9V3z" />
                </svg>
              ) : (
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                >
                  <path d="M4.5 2.75L13.5 8l-9 5.25V2.75z" />
                </svg>
              )}
            </button>
            <button
              type="button"
              aria-label="Next track"
              data-now-playing-next
              disabled={!hasNext}
              mix={[
                bevelButtonStyle,
                css({ height: '28px' }),
                on('click', () => {
                  nowPlayingStore.next()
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
                <path d="M11 3h2v10h-2V3zM2 3l7.5 5L2 13V3z" />
              </svg>
            </button>
          </div>
        </aside>
        <div
          data-now-playing-spacer
          aria-hidden="true"
          mix={css({
            // Desktop docks can be dragged off the footer; the fixed mobile bar cannot, so only
            // narrow screens reserve room to scroll the page clear of it.
            display: 'none',
            '@media (max-width: 768px)': {
              display: 'block',
              background: '#34495e',
              height: 'calc(216px + env(safe-area-inset-bottom, 0px))',
            },
          })}
        />
      </Portal>
    )
  }
}
