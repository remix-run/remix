import { animateEntrance, animateExit, prefersReducedMotion } from '@remix-run/ui/animation'
import * as tooltip from '@remix-run/ui/tooltip'
import { css, ref } from 'remix/component'

const alignments = [
  {
    label: 'Align left',
    icon: 'M4 6h16M4 12h10M4 18h14',
  },
  {
    label: 'Align center',
    icon: 'M4 6h16M7 12h10M5 18h14',
  },
  {
    label: 'Align right',
    icon: 'M4 6h16M10 12h10M6 18h14',
  },
  {
    label: 'Justify',
    icon: 'M4 6h16M4 12h16M4 18h16',
  },
]

export default function ExampleTooltipDetached() {
  let tip = tooltip.createHandle<string>()
  let viewportNode: HTMLElement | null = null
  let latestDirection: tooltip.TooltipDirection | null = null

  function measureContent(node: HTMLElement) {
    if (!viewportNode || node.offsetWidth === 0) return
    viewportNode.style.width = `${node.offsetWidth}px`
    viewportNode.style.height = `${node.offsetHeight}px`
  }

  return () => (
    <div
      mix={css({
        colorScheme: 'light dark',
        display: 'flex',
        justifyContent: 'center',
        color: 'light-dark(#202027, #eeeef2)',
        font: '14px/1.6 "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
      })}
    >
      <div
        role="toolbar"
        aria-label="Text alignment"
        mix={css({
          display: 'flex',
          gap: '2px',
          padding: '4px',
          border: '1px solid light-dark(#d8d8df, #44444c)',
          borderRadius: '10px',
          background: 'light-dark(#fff, #25252b)',
        })}
      >
        {alignments.map((item) => (
          <button
            key={item.label}
            type="button"
            aria-label={item.label}
            mix={[
              tooltip.trigger({
                handle: tip,
                payload: item.label,
              }),
              css({
                display: 'inline-flex',
                padding: '8px',
                border: 0,
                borderRadius: '6px',
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
                '&:hover, &[data-state="open"]': {
                  background: 'light-dark(#f0f0f5, #303038)',
                },
                '&:focus-visible': {
                  outline: '2px solid light-dark(#70707c, #a0a0ac)',
                  outlineOffset: '1px',
                },
              }),
            ]}
          >
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.75"
              stroke-linecap="round"
            >
              <path d={item.icon} />
            </svg>
          </button>
        ))}
      </div>
      <tooltip.Context handle={tip} delay={400} closeDelay={150}>
        {({ payload, direction }) => {
          latestDirection = direction
          let reduced = prefersReducedMotion()
          let offset = direction === 'left' ? -10 : direction === 'right' ? 10 : 0
          let duration = reduced || !direction ? 0 : 180
          let easing = 'cubic-bezier(0.22, 1, 0.36, 1)'

          return (
            <tooltip.Portal>
              <div
                data-direction={direction ?? undefined}
                mix={[
                  tooltip.popup({
                    placement: 'bottom',
                    offset: 8,
                  }),
                  css({
                    '--tooltip-bg': 'light-dark(#202027, #eeeef2)',
                    colorScheme: 'light dark',
                    padding: '4px 8px',
                    borderRadius: '6px',
                    background: 'var(--tooltip-bg)',
                    color: 'light-dark(#fff, #18181c)',
                    font: '500 12px/18px "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
                    opacity: 0,
                    transform: 'scale(0.96)',
                    transition: 'opacity 120ms ease, transform 120ms ease',
                    '&[data-state="open"]': {
                      opacity: 1,
                      transform: 'scale(1)',
                      '@starting-style': {
                        opacity: 0,
                        transform: 'scale(0.96)',
                      },
                    },
                    // Glide position and morph size only when handing off between triggers while
                    // already open, so reopening after scrolling never flies in from old coordinates.
                    '&[data-direction]': {
                      transition:
                        'left 200ms cubic-bezier(0.22, 1, 0.36, 1), top 200ms cubic-bezier(0.22, 1, 0.36, 1)',
                    },
                    '&[data-direction] [data-tooltip-viewport]': {
                      transition:
                        'width 200ms cubic-bezier(0.22, 1, 0.36, 1), height 200ms cubic-bezier(0.22, 1, 0.36, 1)',
                    },
                    '&[data-direction] [data-side]': {
                      transition:
                        'left 200ms cubic-bezier(0.22, 1, 0.36, 1), top 200ms cubic-bezier(0.22, 1, 0.36, 1)',
                    },
                    '@media (prefers-reduced-motion: reduce)': {
                      transition: 'none',
                      '& [data-tooltip-viewport], & [data-side]': {
                        transition: 'none',
                      },
                    },
                  }),
                ]}
              >
                <div
                  data-tooltip-viewport=""
                  mix={[
                    ref((node: HTMLElement, signal) => {
                      viewportNode = node
                      signal.addEventListener('abort', () => {
                        if (viewportNode === node) viewportNode = null
                      })
                    }),
                    css({
                      position: 'relative',
                      overflow: 'hidden',
                    }),
                  ]}
                >
                  {payload && (
                    <span
                      key={payload}
                      mix={[
                        ref((node: HTMLElement, signal) => {
                          measureContent(node)
                          let observer = new ResizeObserver(() => measureContent(node))
                          observer.observe(node)
                          signal.addEventListener('abort', () => observer.disconnect())
                        }),
                        css({
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          whiteSpace: 'nowrap',
                        }),
                        animateEntrance({
                          opacity: 0,
                          transform: `translateX(${offset}px)`,
                          duration,
                          easing,
                        }),
                        animateExit(() => {
                          if (prefersReducedMotion() || !latestDirection) return false
                          let exitOffset =
                            latestDirection === 'left' ? 10 : latestDirection === 'right' ? -10 : 0
                          return {
                            opacity: 0,
                            transform: `translateX(${exitOffset}px)`,
                            duration: 180,
                            easing,
                          }
                        }),
                      ]}
                    >
                      {payload}
                    </span>
                  )}
                </div>
                <span
                  mix={[
                    tooltip.arrow(),
                    css({
                      width: '12px',
                      height: '6px',
                      background: 'var(--tooltip-bg)',
                      clipPath: 'polygon(0 0, 100% 0, 50% 100%)',
                      '&[data-side="top"]': { top: 'calc(100% - 1px)' },
                      '&[data-side="bottom"]': { bottom: 'calc(100% - 1px)', rotate: '180deg' },
                      '&[data-side="left"]': { left: 'calc(100% - 4px)', rotate: '-90deg' },
                      '&[data-side="right"]': { right: 'calc(100% - 4px)', rotate: '90deg' },
                    }),
                  ]}
                />
              </div>
            </tooltip.Portal>
          )
        }}
      </tooltip.Context>
    </div>
  )
}
