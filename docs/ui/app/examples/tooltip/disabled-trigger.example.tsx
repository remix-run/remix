import { button } from '@remix-run/ui/button'
import * as tooltip from '@remix-run/ui/tooltip'
import { css } from 'remix/component'
import type { Handle } from 'remix/component'

export default function ExampleTooltipDisabledTrigger(handle: Handle) {
  let reasonId = `${handle.id}-reason`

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
      <tooltip.Context>
        <button
          type="button"
          disabled
          aria-describedby={reasonId}
          mix={[
            button({ focusableWhenDisabled: true }),
            tooltip.trigger(),
            css({
              padding: '8px 14px',
              border: '1px solid light-dark(#d8d8df, #44444c)',
              borderRadius: '8px',
              background: 'light-dark(#202027, #eeeef2)',
              color: 'light-dark(#fff, #18181c)',
              font: '500 14px/20px "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
              cursor: 'pointer',
              '&[data-disabled]': {
                background: 'light-dark(#f0f0f5, #25252b)',
                color: 'light-dark(#888894, #70707c)',
                cursor: 'not-allowed',
              },
              '&:focus-visible': {
                outline: '2px solid light-dark(#70707c, #a0a0ac)',
                outlineOffset: '3px',
              },
            }),
          ]}
        >
          Publish
        </button>
        <span
          id={reasonId}
          mix={css({
            position: 'absolute',
            width: '1px',
            height: '1px',
            padding: 0,
            margin: '-1px',
            overflow: 'hidden',
            clipPath: 'inset(50%)',
            whiteSpace: 'nowrap',
          })}
        >
          Add a title before publishing
        </span>
        <tooltip.Portal>
          <div
            mix={[
              tooltip.popup({
                placement: 'top',
                offset: 8,
              }),
              css({
                colorScheme: 'light dark',
                padding: '4px 8px',
                borderRadius: '6px',
                background: 'light-dark(#202027, #eeeef2)',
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
                '@media (prefers-reduced-motion: reduce)': {
                  transition: 'none',
                },
              }),
            ]}
          >
            Add a title before publishing
          </div>
        </tooltip.Portal>
      </tooltip.Context>
    </div>
  )
}
