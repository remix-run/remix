import { css, on } from '@remix-run/component'
import type { Handle } from '@remix-run/component'
import { button } from '@remix-run/ui/button'

/**
 * @name Button Primitive
 * @description Accessible button behavior for native buttons, focusable disabled states, and other elements.
 * @layout center
 */
export default function Example(handle: Handle) {
  let clicks = 0
  let pending = false
  let timer: ReturnType<typeof setTimeout> | undefined

  handle.signal.addEventListener('abort', () => clearTimeout(timer))

  return () => (
    <div
      mix={css({
        display: 'grid',
        gap: '12px',
        width: 'min(100%, 24rem)',
        color: 'light-dark(#151515, #ececec)',
        fontFamily: '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
        fontSize: '13px',
        lineHeight: '18px',
        fontWeight: 500,
      })}
    >
      <div mix={css({ display: 'flex', flexWrap: 'wrap', gap: '8px' })}>
        <button
          disabled={pending}
          mix={[
            button({ focusableWhenDisabled: true }),
            on('click', () => {
              clicks += 1
              pending = true
              handle.update()
              clearTimeout(timer)
              timer = setTimeout(() => {
                pending = false
                handle.update()
              }, 1200)
            }),
            buttonCss,
          ]}
        >
          {pending ? 'Saving…' : 'Save (focusable when disabled)'}
        </button>

        <button disabled mix={[button(), buttonCss]}>
          Disabled native
        </button>

        <span
          mix={[
            button(),
            on('click', () => {
              clicks += 1
              handle.update()
            }),
            buttonCss,
          ]}
        >
          Custom span button
        </span>
      </div>

      <p mix={css({ margin: 0, color: 'light-dark(#666666, #a3a3a3)' })}>Activations: {clicks}</p>
    </div>
  )
}

const buttonCss = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: '30px',
  border: '1px solid light-dark(#d1d1d1, #444444)',
  borderRadius: '6px',
  background: 'light-dark(#ffffff, #1a1a1a)',
  color: 'inherit',
  font: 'inherit',
  padding: '5px 10px',
  cursor: 'pointer',
  userSelect: 'none',
  '&[data-disabled]': {
    opacity: 0.45,
    cursor: 'not-allowed',
  },
  '&:focus-visible': {
    outline: '2px solid light-dark(#3573f6, #6eaaff)',
    outlineOffset: '2px',
  },
})
