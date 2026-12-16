import { fastClick } from '@remix-run/ui/fast-click'
import { css } from 'remix/component'

export default function ExampleFastClick() {
  return () => (
    <div
      mix={css({
        colorScheme: 'light dark',
        display: 'grid',
        gap: '16px',
        color: 'light-dark(#202027, #eeeef2)',
        font: '14px/1.6 "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
      })}
    >
      <label mix={[fastClick(), rowStyle]}>
        <input type="checkbox" />
        Fast click
      </label>
      <label mix={rowStyle}>
        <input type="checkbox" />
        Native click
      </label>
    </div>
  )
}

const rowStyle = css({
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  cursor: 'pointer',
  userSelect: 'none',
  webkitUserSelect: 'none',
  '& input': {
    margin: 0,
    width: '18px',
    height: '18px',
    accentColor: 'light-dark(#40404a, #d8d8df)',
  },
  '& input:focus-visible': {
    outline: '2px solid currentColor',
    outlineOffset: '3px',
  },
})
