import * as autocomplete from '@remix-run/ui/autocomplete'
import { css } from 'remix/component'
import type { Handle } from 'remix/component'

export default function ReadOnlyAutocomplete(handle: Handle) {
  return () => (
    <div mix={[styles.theme, styles.root]}>
      <autocomplete.Context defaultValue="Cache-Control" name="header" openOnInputClick readOnly>
        <label for={`${handle.id}-header`}>Locked response header</label>
        <input id={`${handle.id}-header`} mix={[autocomplete.input(), styles.input]} />
        <autocomplete.Portal>
          <autocomplete.PopoverContext>
            <div mix={[autocomplete.popover(), styles.theme]}>
              <div aria-label="HTTP headers" mix={autocomplete.list()}>
                <div mix={autocomplete.option({ value: 'Cache-Control' })}>Cache-Control</div>
                <div mix={autocomplete.option({ value: 'ETag' })}>ETag</div>
              </div>
            </div>
          </autocomplete.PopoverContext>
        </autocomplete.Portal>
      </autocomplete.Context>
    </div>
  )
}

const styles = {
  theme: css({
    '--text': 'light-dark(#202027, #eeeef2)',
    '--surface': 'light-dark(#f6f6f9, #222228)',
    '--border': 'light-dark(#d8d8df, #44444c)',
    '--focus': 'light-dark(#70707c, #a0a0ac)',
    colorScheme: 'light dark',
    '&, & *, &::before, &::after, & *::before, & *::after': {
      boxSizing: 'border-box',
    },
    color: 'var(--text)',
    font: '14px/1.6 "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
  }),
  root: css({
    width: '320px',
    maxWidth: '100%',
    display: 'grid',
    gap: '8px',
  }),
  input: css({
    width: '100%',
    padding: '10px 14px',
    border: '2px solid transparent',
    borderRadius: '10px',
    background: 'var(--surface)',
    boxShadow: 'inset 0 0 0 1px var(--border)',
    color: 'inherit',
    font: 'inherit',
    '&:focus-visible': {
      outline: 'none',
      borderColor: 'var(--focus)',
      boxShadow: 'none',
    },
  }),
}
