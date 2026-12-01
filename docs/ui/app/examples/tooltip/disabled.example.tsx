import * as tooltip from '@remix-run/ui/tooltip'
import { css } from 'remix/component'
import type { Handle } from 'remix/component'

export default function ExampleTooltipDisabled(handle: Handle<{ disabled?: boolean }>) {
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
      <tooltip.Context disabled={handle.props.disabled ?? true}>
        <button
          type="button"
          aria-label="Copy link"
          mix={[
            tooltip.trigger(),
            css({
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '10px',
              border: '1px solid light-dark(#d8d8df, #44444c)',
              borderRadius: '8px',
              background: 'light-dark(#fff, #25252b)',
              color: 'inherit',
              cursor: 'pointer',
              '&:hover, &[data-state="open"]': {
                background: 'light-dark(#f0f0f5, #303038)',
              },
              '&:focus-visible': {
                outline: '2px solid light-dark(#70707c, #a0a0ac)',
                outlineOffset: '3px',
              },
            }),
          ]}
        >
          <svg
            aria-hidden="true"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
          >
            <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
            <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
          </svg>
        </button>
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
            Copy link
          </div>
        </tooltip.Portal>
      </tooltip.Context>
    </div>
  )
}
