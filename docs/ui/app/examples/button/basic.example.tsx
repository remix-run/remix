import { button } from '@remix-run/ui/button'
import { css, on } from 'remix/component'
import type { Handle } from 'remix/component'

export default function ExampleButton(handle: Handle) {
  let saving = false
  let timer: ReturnType<typeof setTimeout> | undefined

  handle.signal.addEventListener('abort', () => clearTimeout(timer))

  return () => (
    <div
      mix={css({
        colorScheme: 'light dark',
        '&, & *, &::before, &::after, & *::before, & *::after': {
          boxSizing: 'border-box',
        },
        font: '14px/1.5 "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
      })}
    >
      <button
        disabled={saving}
        aria-labelledby={`${handle.id}-label`}
        mix={[
          button({ focusableWhenDisabled: true }),
          on('click', () => {
            saving = true
            handle.update()
            clearTimeout(timer)
            timer = setTimeout(() => {
              saving = false
              handle.update()
            }, 1200)
          }),
          css({
            appearance: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            minWidth: '132px',
            height: '38px',
            padding: '0 16px',
            border: '1px solid light-dark(#c9c9d2, #494951)',
            borderRadius: '8px',
            background: 'light-dark(#fff, #1b1b20)',
            color: 'light-dark(#202027, #eeeef2)',
            font: '500 14px/1 inherit',
            cursor: 'pointer',
            userSelect: 'none',
            transition: 'background-color 120ms ease, border-color 120ms ease, opacity 120ms ease',
            '@media (hover: hover)': {
              '&:hover:not([data-disabled])': {
                background: 'light-dark(#f4f4f8, #24242b)',
                borderColor: 'light-dark(#bcbcc7, #5b5b68)',
              },
            },
            '&:active:not([data-disabled])': {
              background: 'light-dark(#eaeaf0, #303038)',
            },
            '&[data-disabled]': {
              opacity: 0.55,
              cursor: 'default',
            },
            '&:focus-visible': {
              outline: '2px solid light-dark(#70707c, #a0a0ac)',
              outlineOffset: '3px',
            },
            '@media (prefers-reduced-motion: reduce)': {
              transition: 'none',
            },
          }),
        ]}
      >
        <span id={`${handle.id}-label`}>{saving ? 'Saving…' : 'Save changes'}</span>
      </button>
    </div>
  )
}
