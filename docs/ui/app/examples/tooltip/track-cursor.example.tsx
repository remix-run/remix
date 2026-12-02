import * as tooltip from '@remix-run/ui/tooltip'
import { css } from 'remix/component'
import type { Handle } from 'remix/component'

export default function ExampleTooltipTrackCursor(
  handle: Handle<{ axis?: tooltip.TooltipTrackCursorAxis }>,
) {
  return () => (
    <div
      mix={css({
        colorScheme: 'light dark',
        display: 'flex',
        justifyContent: 'center',
        width: '100%',
        color: 'light-dark(#202027, #eeeef2)',
        font: '14px/1.6 "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
      })}
    >
      <tooltip.Context delay={0} trackCursorAxis={handle.props.axis ?? 'x'}>
        <button
          type="button"
          aria-label="Inspect timeline region"
          mix={[
            tooltip.trigger(),
            css({
              display: 'grid',
              placeItems: 'center',
              width: 'min(360px, 100%)',
              height: '96px',
              border: '1px dashed light-dark(#c8c8d2, #4c4c56)',
              borderRadius: '10px',
              background: 'light-dark(#fafafc, #202026)',
              color: 'light-dark(#5c5c68, #a4a4b0)',
              font: '500 13px/20px "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
              cursor: 'crosshair',
              '&:focus-visible': {
                outline: '2px solid light-dark(#70707c, #a0a0ac)',
                outlineOffset: '3px',
              },
            }),
          ]}
        >
          Move pointer across this area
        </button>
        <tooltip.Portal>
          <div
            mix={[
              tooltip.popup({
                placement: 'top',
                offset: 10,
              }),
              css({
                colorScheme: 'light dark',
                padding: '4px 8px',
                borderRadius: '6px',
                background: 'light-dark(#202027, #eeeef2)',
                color: 'light-dark(#fff, #18181c)',
                font: '500 12px/18px "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
                pointerEvents: 'none',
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
                '@media (prefers-reduced-motion: reduce)': {
                  transition: 'none',
                },
              }),
            ]}
          >
            Inspect timeline region
          </div>
        </tooltip.Portal>
      </tooltip.Context>
    </div>
  )
}
