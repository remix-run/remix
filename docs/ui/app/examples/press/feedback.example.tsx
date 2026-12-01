import { press, onPressStart, onPressEnd } from '@remix-run/ui/press'
import { css, on, type Handle } from 'remix/component'

export default function ExamplePressFeedback() {
  return () => (
    <div
      mix={css({
        colorScheme: 'light dark',
        display: 'flex',
        flexWrap: 'wrap',
        gap: '24px',
        color: 'light-dark(#202027, #eeeef2)',
        font: '14px/1.6 "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
      })}
    >
      <PressButton early={false} />
      <PressButton early />
    </div>
  )
}

function PressButton(handle: Handle<{ early: boolean }>) {
  let holding = false
  let clicks = 0

  return () => (
    <div
      mix={css({
        display: 'grid',
        gap: '8px',
        justifyItems: 'center',
      })}
    >
      <button
        type="button"
        data-holding={holding ? '' : undefined}
        mix={[
          handle.props.early && press(),
          onPressStart(() => {
            holding = true
            handle.update()
          }),
          onPressEnd(() => {
            holding = false
            handle.update()
          }),
          on('click', () => {
            clicks++
            handle.update()
          }),
          css({
            boxSizing: 'border-box',
            minWidth: '144px',
            padding: '10px 16px',
            border: '1px solid light-dark(#d8d8df, #44444c)',
            borderRadius: '8px',
            background: 'light-dark(#fff, #25252b)',
            color: 'inherit',
            font: 'inherit',
            transition: 'transform 100ms ease-out',
            '&[data-holding]': {
              background: 'light-dark(#ececf1, #3b3b44)',
              transform: 'scale(0.96)',
            },
            '&:focus-visible': {
              outline: '2px solid currentColor',
              outlineOffset: '3px',
            },
            '@media (prefers-reduced-motion: reduce)': {
              transition: 'none',
            },
          }),
        ]}
      >
        {handle.props.early ? 'With press()' : 'Native click'}
      </button>
      <span aria-live="polite">
        {clicks} {clicks === 1 ? 'click' : 'clicks'}
      </span>
    </div>
  )
}
