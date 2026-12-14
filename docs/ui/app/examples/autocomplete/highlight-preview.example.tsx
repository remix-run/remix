import * as autocomplete from '@remix-run/ui/autocomplete'
import { css } from 'remix/component'
import type { Handle } from 'remix/component'

export default function HighlightPreviewAutocomplete(handle: Handle) {
  let value = 'cornflowerblue'
  let query = ''
  let highlighted: string | null = null

  return () => {
    let normalized = query.trim().toLowerCase()
    let matches = normalized ? colors.filter((color) => color.includes(normalized)) : colors
    let previewColor = highlighted ?? value.trim()
    let swatchColor =
      previewColor && (typeof CSS === 'undefined' || CSS.supports('color', previewColor))
        ? previewColor
        : undefined

    return (
      <div mix={[styles.theme, styles.root]}>
        <autocomplete.Context
          announcement={matches.length === 0 ? 'No named colors match.' : ''}
          defaultValue={value}
          inlinePreview
          openOnInputClick
          onHighlightChange={(nextHighlighted, reason) => {
            highlighted = reason === 'keyboard' ? nextHighlighted : null
            void handle.update()
          }}
          onQueryChange={(nextQuery) => {
            query = nextQuery
            void handle.update()
          }}
          onValueChange={(nextValue) => {
            value = nextValue
            void handle.update()
          }}
        >
          <label for={`${handle.id}-color`}>Accent color</label>
          <div mix={styles.control}>
            <span
              aria-hidden="true"
              data-preview-color={previewColor}
              mix={styles.swatch}
              style={{ backgroundColor: swatchColor }}
            />
            <input
              id={`${handle.id}-color`}
              name="color"
              placeholder="Named color or CSS value"
              mix={[autocomplete.input(), styles.input]}
            />
          </div>
          <autocomplete.Portal>
            <autocomplete.PopoverContext>
              <div mix={[autocomplete.popover(), styles.theme, styles.popover]}>
                {matches.length === 0 && <div mix={styles.empty}>No named colors match.</div>}
                <div aria-label="Named CSS colors" mix={[autocomplete.list(), styles.list]}>
                  {matches.map((color) => (
                    <div key={color} mix={[autocomplete.option({ value: color }), styles.option]}>
                      <span
                        aria-hidden="true"
                        mix={styles.optionSwatch}
                        style={{ backgroundColor: color }}
                      />
                      <span>
                        <HighlightMatch text={color} query={query} />
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </autocomplete.PopoverContext>
          </autocomplete.Portal>
        </autocomplete.Context>
      </div>
    )
  }
}

function HighlightMatch(handle: Handle<{ text: string; query: string }>) {
  return () => {
    let { text, query } = handle.props
    let trimmed = query.trim()
    if (!trimmed) return text
    let start = text.toLowerCase().indexOf(trimmed.toLowerCase())
    if (start === -1) return text
    let end = start + trimmed.length
    return (
      <>
        {text.slice(0, start)}
        <mark mix={styles.highlight}>{text.slice(start, end)}</mark>
        {text.slice(end)}
      </>
    )
  }
}

const colors = [
  'coral',
  'cornflowerblue',
  'crimson',
  'darkorange',
  'dodgerblue',
  'goldenrod',
  'indigo',
  'mediumseagreen',
  'orchid',
  'rebeccapurple',
  'royalblue',
  'seagreen',
  'slategray',
  'teal',
  'tomato',
]

const styles = {
  theme: css({
    '--text': 'light-dark(#202027, #eeeef2)',
    '--muted': 'light-dark(#5c5c66, #a4a4b0)',
    '--surface': 'light-dark(#fff, #1b1b20)',
    '--border': 'light-dark(#d8d8df, #44444c)',
    '--focus': 'light-dark(#70707c, #a0a0ac)',
    '--divider': 'light-dark(#ececf1, #2e2e36)',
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
  control: css({
    position: 'relative',
  }),
  swatch: css({
    position: 'absolute',
    left: '16px',
    top: '50%',
    transform: 'translateY(-50%)',
    width: '16px',
    height: '16px',
    borderRadius: '4px',
    backgroundColor: 'var(--divider)',
    boxShadow: 'inset 0 0 0 1px rgb(0 0 0 / 15%)',
    pointerEvents: 'none',
  }),
  input: css({
    width: '100%',
    padding: '10px 14px 10px 40px',
    border: '2px solid transparent',
    borderRadius: '10px',
    background: 'var(--surface)',
    boxShadow: 'inset 0 0 0 1px var(--border)',
    color: 'inherit',
    font: 'inherit',
    '&:focus-visible, &[aria-expanded="true"]': {
      outline: 'none',
      borderColor: 'var(--focus)',
      boxShadow: 'none',
    },
    '&[aria-expanded="true"][data-popover-side="bottom"]': {
      borderBottomColor: 'transparent',
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
    },
    '&[aria-expanded="true"][data-popover-side="top"]': {
      borderTopColor: 'transparent',
      borderTopLeftRadius: 0,
      borderTopRightRadius: 0,
    },
  }),
  popover: css({
    width: 'var(--autocomplete-input-width)',
    maxWidth: 'calc(100vw - 32px)',
    margin: '-2px 0 0',
    padding: '8px 6px',
    border: '2px solid transparent',
    borderTop: 0,
    borderRadius: '0 0 10px 10px',
    background: 'var(--surface)',
    boxShadow: 'inset 0 0 0 1px var(--border), 0 14px 28px -8px #00000024',
    opacity: 0,
    transition: 'opacity 140ms ease',
    '&[data-state="open"]': {
      borderColor: 'var(--focus)',
      boxShadow: 'inset 0 1px 0 0 var(--divider), 0 14px 28px -8px #00000024',
      opacity: 1,
      '@starting-style': {
        opacity: 0,
      },
    },
    '&[data-anchor-placement^="top"]': {
      margin: '2px 0 0',
      borderTop: '2px solid transparent',
      borderBottom: 0,
      borderRadius: '10px 10px 0 0',
      boxShadow: 'inset 0 0 0 1px var(--border), 0 -14px 28px -8px #00000024',
    },
    '&[data-anchor-placement^="top"][data-state="open"]': {
      borderColor: 'var(--focus)',
      boxShadow: 'inset 0 -1px 0 0 var(--divider), 0 -14px 28px -8px #00000024',
    },
    '@media (prefers-reduced-motion: reduce)': {
      transition: 'none',
    },
  }),
  empty: css({
    padding: '10px 8px',
    color: 'var(--muted)',
  }),
  list: css({
    display: 'grid',
    gap: '2px',
    maxHeight: '240px',
    overflow: 'auto',
    outline: 0,
    '&[data-empty]': {
      display: 'none',
    },
  }),
  option: css({
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '8px',
    borderRadius: '6px',
    cursor: 'default',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    '&[data-highlighted="true"]': {
      background: 'light-dark(#eeeef3, #303038)',
    },
  }),
  optionSwatch: css({
    flexShrink: 0,
    width: '16px',
    height: '16px',
    borderRadius: '4px',
    boxShadow: 'inset 0 0 0 1px rgb(0 0 0 / 15%)',
  }),
  highlight: css({
    background: 'none',
    color: 'inherit',
    fontWeight: 650,
  }),
}
