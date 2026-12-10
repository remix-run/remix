import * as autocomplete from '@remix-run/ui/autocomplete'
import { css } from 'remix/component'
import type { Handle } from 'remix/component'

export default function GroupedAutocomplete(handle: Handle) {
  let query = ''

  return () => {
    let normalized = query.trim().toLowerCase()
    let visibleGroups = groups
      .map((group) => ({
        ...group,
        options: normalized
          ? group.options.filter((header) => header.toLowerCase().includes(normalized))
          : group.options,
      }))
      .filter((group) => group.options.length > 0)

    return (
      <div mix={[styles.theme, styles.root]}>
        <autocomplete.Context
          announcement={visibleGroups.length === 0 ? 'No standard headers match.' : ''}
          name="header"
          openOnInputClick
          value={query}
          onValueChange={(nextValue) => {
            query = nextValue
            void handle.update()
          }}
        >
          <label for={`${handle.id}-header`}>HTTP header</label>
          <input
            id={`${handle.id}-header`}
            placeholder="Search headers"
            mix={[autocomplete.input(), styles.input]}
          />
          <autocomplete.Portal>
            <autocomplete.PopoverContext>
              <div mix={[autocomplete.popover(), styles.theme, styles.popover]}>
                {visibleGroups.length === 0 && (
                  <div mix={styles.empty}>No standard headers match.</div>
                )}
                <div aria-label="HTTP headers" mix={[autocomplete.list(), styles.list]}>
                  {visibleGroups.map((group) => (
                    <div
                      key={group.id}
                      role="group"
                      aria-labelledby={`${handle.id}-${group.id}`}
                      mix={styles.group}
                    >
                      <div id={`${handle.id}-${group.id}`} mix={styles.groupLabel}>
                        {group.label}
                      </div>
                      {group.options.map((header) => (
                        <div
                          key={header}
                          mix={[autocomplete.option({ value: header }), styles.option]}
                        >
                          <span>
                            <HighlightMatch text={header} query={query} />
                          </span>
                        </div>
                      ))}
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

const groups = [
  {
    id: 'request',
    label: 'Request',
    options: ['Accept', 'Accept-Encoding', 'Accept-Language', 'Authorization', 'If-None-Match'],
  },
  {
    id: 'content',
    label: 'Content',
    options: ['Content-Disposition', 'Content-Encoding', 'Content-Length', 'Content-Type'],
  },
  {
    id: 'caching-security',
    label: 'Caching & security',
    options: [
      'Access-Control-Allow-Origin',
      'Cache-Control',
      'Content-Security-Policy',
      'ETag',
      'Set-Cookie',
      'Strict-Transport-Security',
      'Vary',
    ],
  },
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
    gap: '8px',
    maxHeight: '240px',
    overflow: 'auto',
    outline: 0,
    '&[data-empty]': {
      display: 'none',
    },
  }),
  group: css({
    display: 'grid',
    gap: '2px',
  }),
  groupLabel: css({
    padding: '8px 8px 4px',
    color: 'var(--muted)',
    fontSize: '12px',
    fontWeight: 600,
    letterSpacing: '0.02em',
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
  }),
  highlight: css({
    background: 'none',
    color: 'inherit',
    fontWeight: 650,
  }),
}
