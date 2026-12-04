import { button } from '@remix-run/ui/button'
import { css, on } from 'remix/component'
import type { Handle } from 'remix/component'

const command = 'npm i remix'

export default function ExampleCustomHostButton(handle: Handle) {
  let copied = false
  let timer: ReturnType<typeof setTimeout> | undefined

  handle.signal.addEventListener('abort', () => clearTimeout(timer))

  return () => (
    <div mix={styles.root}>
      <div
        aria-label={`Copy ${command}`}
        mix={[
          button(),
          on('click', () => {
            if (window.getSelection()?.toString()) return
            void navigator.clipboard?.writeText(command).catch(() => {})
            copied = true
            handle.update()
            clearTimeout(timer)
            timer = setTimeout(() => {
              copied = false
              handle.update()
            }, 1500)
          }),
          styles.bar,
        ]}
      >
        <span mix={styles.code}>{command}</span>
        <span mix={styles.status}>{copied ? 'Copied' : 'Copy'}</span>
      </div>
    </div>
  )
}

const styles = {
  root: css({
    colorScheme: 'light dark',
    '&, & *, &::before, &::after, & *::before, & *::after': {
      boxSizing: 'border-box',
    },
    width: '320px',
    maxWidth: '100%',
    font: '14px/1.5 "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
  }),
  bar: css({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    padding: '10px 14px',
    border: '1px solid light-dark(#e0e0e6, #393940)',
    borderRadius: '10px',
    background: 'light-dark(#fff, #1b1b20)',
    color: 'light-dark(#202027, #eeeef2)',
    cursor: 'pointer',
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
  code: css({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    fontSize: '13px',
  }),
  status: css({
    fontSize: '12px',
    fontWeight: 500,
    color: 'light-dark(#62626c, #b0b0bb)',
    userSelect: 'none',
  }),
}
