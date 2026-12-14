import * as autocomplete from '@remix-run/ui/autocomplete'
import { css } from 'remix/component'
import type { Handle } from 'remix/component'

export default function InlineAutocomplete(handle: Handle) {
  let query = ''

  return () => {
    let normalized = query.trim().toLowerCase()
    let matches = normalized
      ? mimeTypes.filter((mime) => mime.toLowerCase().includes(normalized))
      : mimeTypes

    return (
      <div mix={[styles.theme, styles.root]}>
        <autocomplete.Context
          inlinePreview
          openOnInputClick
          onQueryChange={(nextQuery) => {
            query = nextQuery
            void handle.update()
          }}
        >
          <label for={`${handle.id}-mime`}>MIME type</label>
          <input
            id={`${handle.id}-mime`}
            placeholder="e.g. text/html or image/webp"
            mix={[autocomplete.input(), styles.input]}
          />
          <autocomplete.Portal>
            <autocomplete.PopoverContext>
              <div mix={[autocomplete.popover(), styles.theme, styles.popover]}>
                <div aria-label="MIME types" mix={[autocomplete.list(), styles.list]}>
                  {matches.map((mime) => (
                    <div key={mime} mix={[autocomplete.option({ value: mime }), styles.option]}>
                      <span>
                        <HighlightMatch text={mime} query={query} />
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

const mimeTypes = [
  'application/json',
  'application/octet-stream',
  'application/pdf',
  'image/avif',
  'image/jpeg',
  'image/png',
  'image/svg+xml',
  'image/webp',
  'text/css',
  'text/event-stream',
  'text/html',
  'text/plain',
]

const styles = {
  theme: css({
    '--text': 'light-dark(#202027, #eeeef2)',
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
  input: css({
    width: '100%',
    padding: '10px 14px',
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
  list: css({
    display: 'grid',
    gap: '2px',
    maxHeight: '240px',
    overflow: 'auto',
    outline: 0,
  }),
  option: css({
    padding: '8px',
    borderRadius: '6px',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    fontSize: '13px',
    cursor: 'default',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    '&[data-highlighted="true"]': {
      background: 'light-dark(#eeeef3, #303038)',
    },
  }),
  highlight: css({
    background: 'none',
    color: 'inherit',
    fontWeight: 650,
  }),
}
