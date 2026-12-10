import * as autocomplete from '@remix-run/ui/autocomplete'
import { css } from 'remix/component'
import type { Handle } from 'remix/component'

export default function TriggerAutocomplete(handle: Handle) {
  let query = ''

  return () => {
    let normalized = query.trim().toLowerCase()
    let matches = normalized
      ? headers.filter((header) => header.toLowerCase().includes(normalized))
      : headers

    return (
      <div mix={[styles.theme, styles.root]}>
        <autocomplete.Context
          announcement={matches.length === 0 ? 'No standard headers match.' : ''}
          name="header"
          value={query}
          onValueChange={(nextValue) => {
            query = nextValue
            void handle.update()
          }}
        >
          <label for={`${handle.id}-header`}>HTTP header</label>
          <div mix={styles.control}>
            <input
              id={`${handle.id}-header`}
              placeholder="Search or browse headers"
              mix={[autocomplete.input(), styles.input]}
            />
            <div mix={styles.actions}>
              <button aria-label="Clear header" mix={[autocomplete.clear(), styles.iconButton]}>
                <ClearIcon />
              </button>
              <button
                aria-label="Toggle header suggestions"
                mix={[autocomplete.trigger(), styles.iconButton]}
              >
                <ChevronDownIcon />
              </button>
            </div>
          </div>
          <autocomplete.Portal>
            <autocomplete.PopoverContext>
              <div mix={[autocomplete.popover(), styles.theme, styles.popover]}>
                {matches.length === 0 && <div mix={styles.empty}>No standard headers match.</div>}
                <div aria-label="HTTP headers" mix={[autocomplete.list(), styles.list]}>
                  {matches.map((header) => (
                    <div key={header} mix={[autocomplete.option({ value: header }), styles.option]}>
                      <span>
                        <HighlightMatch text={header} query={query} />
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

function ClearIcon() {
  return () => (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24">
      <path
        d="M18 6 6 18M6 6l12 12"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
      />
    </svg>
  )
}

function ChevronDownIcon() {
  return () => (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24">
      <path
        d="m6 9 6 6 6-6"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  )
}

const headers = [
  'Accept',
  'Accept-Encoding',
  'Accept-Language',
  'Access-Control-Allow-Origin',
  'Authorization',
  'Cache-Control',
  'Content-Disposition',
  'Content-Encoding',
  'Content-Length',
  'Content-Security-Policy',
  'Content-Type',
  'ETag',
  'If-None-Match',
  'Set-Cookie',
  'Strict-Transport-Security',
  'Vary',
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
  input: css({
    width: '100%',
    padding: '10px 70px 10px 14px',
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
    '&:disabled': {
      opacity: 0.45,
      cursor: 'not-allowed',
    },
  }),
  actions: css({
    position: 'absolute',
    insetBlock: 0,
    right: '6px',
    display: 'flex',
    alignItems: 'center',
    gap: '2px',
  }),
  iconButton: css({
    display: 'inline-grid',
    placeItems: 'center',
    width: '28px',
    height: '28px',
    border: 0,
    borderRadius: '6px',
    background: 'transparent',
    color: 'var(--muted)',
    cursor: 'pointer',
    '&:hover': {
      background: 'light-dark(#eeeef3, #303038)',
      color: 'var(--text)',
    },
    '&[hidden]': {
      display: 'none',
    },
    '& svg': {
      display: 'block',
      transition: 'transform 140ms ease',
    },
    '&[aria-expanded="true"] svg': {
      transform: 'rotate(180deg)',
    },
    '@media (prefers-reduced-motion: reduce)': {
      '& svg': {
        transition: 'none',
      },
    },
  }),
  popover: css({
    width: 'var(--anchor-width)',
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
    padding: '8px',
    borderRadius: '6px',
    cursor: 'default',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    '&[data-highlighted="true"]': {
      background: 'light-dark(#eeeef3, #303038)',
    },
    '&[aria-disabled="true"]': {
      opacity: 0.4,
      cursor: 'not-allowed',
    },
  }),
  highlight: css({
    background: 'none',
    color: 'inherit',
    fontWeight: 650,
  }),
}
