import { button } from '@remix-run/ui/button'
import { css, on } from 'remix/component'
import type { Handle } from 'remix/component'

export default function ExampleCustomHostButton(handle: Handle) {
  let created = false
  let timer: ReturnType<typeof setTimeout> | undefined

  handle.signal.addEventListener('abort', () => clearTimeout(timer))

  return () => (
    <div
      mix={css({
        colorScheme: 'light dark',
        '&, & *, &::before, &::after, & *::before, & *::after': {
          boxSizing: 'border-box',
        },
        width: '320px',
        maxWidth: '100%',
        font: '14px/1.5 "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
      })}
    >
      <div
        mix={[
          button(),
          on('click', () => {
            created = true
            handle.update()
            clearTimeout(timer)
            timer = setTimeout(() => {
              created = false
              handle.update()
            }, 1500)
          }),
          css({
            padding: '16px 20px',
            border: '1px solid light-dark(#e0e0e6, #393940)',
            borderRadius: '12px',
            background: 'light-dark(#fff, #1b1b20)',
            color: 'light-dark(#202027, #eeeef2)',
            cursor: 'pointer',
            userSelect: 'none',
            transition: 'background-color 120ms ease, border-color 120ms ease',
            '@media (hover: hover)': {
              '&:hover': {
                background: 'light-dark(#f7f7fa, #24242b)',
                borderColor: 'light-dark(#bcbcc7, #5b5b68)',
              },
            },
            '&:active': {
              background: 'light-dark(#eeeef3, #303038)',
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
        <h3 mix={css({ margin: 0, fontSize: '14px', fontWeight: 600 })}>
          {created ? 'Draft created' : 'Create release draft'}
        </h3>
        <p
          mix={css({ margin: '4px 0 0', fontSize: '12px', color: 'light-dark(#62626c, #b0b0bb)' })}
        >
          Start a new draft from the latest tag
        </p>
      </div>
    </div>
  )
}
