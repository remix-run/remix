import * as autocomplete from '@remix-run/ui/autocomplete'
import { css } from 'remix/component'
import type { Handle } from 'remix/component'

interface City {
  id: string
  name: string
  country: string
}

type SearchState =
  | { status: 'idle' }
  | { status: 'loading'; query: string; results: City[] }
  | { status: 'ready'; query: string; results: City[] }
  | { status: 'error'; message: string }

export default function AsyncAutocomplete(handle: Handle) {
  let state: SearchState = { status: 'idle' }

  return () => {
    let isLoading = state.status === 'loading'
    let results = 'results' in state ? state.results : []
    let matchedQuery = 'query' in state ? state.query : ''
    let popupMessage =
      state.status === 'error'
        ? state.message
        : state.status === 'ready' && state.results.length === 0
          ? `No cities matching "${state.query}".`
          : ''

    return (
      <div
        mix={[
          styles.theme,
          styles.root,
          autocomplete.onAutocompleteChange(async (event, signal) => {
            if (event.reason === 'option-select') {
              if (state.status === 'loading') {
                state = { status: 'idle' }
                void handle.update()
              }
              return
            }

            let query = event.value.trim()
            if (event.reason === 'clear' || query === '') {
              state = { status: 'idle' }
              void handle.update()
              return
            }

            state = {
              status: 'loading',
              query: 'query' in state ? state.query : '',
              results: 'results' in state ? state.results : [],
            }
            void handle.update()

            try {
              // Debounce before issuing the request so rapid typing avoids wasteful calls.
              await wait(200, signal)
              let nextResults = await searchCities(query, signal)
              if (signal.aborted) return
              state = { status: 'ready', query, results: nextResults }
            } catch (caught) {
              if (signal.aborted) return
              state = {
                status: 'error',
                message: caught instanceof Error ? caught.message : 'Search failed.',
              }
            }
            void handle.update()
          }),
        ]}
      >
        <autocomplete.Context announcement={getAnnouncement(state)}>
          <label for={`${handle.id}-city`}>City</label>
          <div mix={styles.control}>
            <input
              id={`${handle.id}-city`}
              name="city"
              placeholder="Search cities or countries"
              mix={[autocomplete.input(), styles.input]}
            />
            <div mix={styles.actions}>
              {isLoading && <span aria-hidden="true" data-testid="spinner" mix={styles.spinner} />}
              <button aria-label="Clear city" mix={[autocomplete.clear(), styles.clearButton]}>
                <ClearIcon />
              </button>
            </div>
          </div>
          <autocomplete.Portal>
            <autocomplete.PopoverContext>
              <div
                aria-busy={isLoading ? 'true' : undefined}
                mix={[autocomplete.popover(), styles.theme, styles.popover]}
              >
                {popupMessage && <div mix={styles.message}>{popupMessage}</div>}
                <div
                  aria-label="Cities"
                  data-stale={isLoading && results.length > 0 ? 'true' : undefined}
                  mix={[autocomplete.list(), styles.list]}
                >
                  {results.map((city) => (
                    <div
                      key={city.id}
                      mix={[
                        autocomplete.option({
                          disabled: isLoading,
                          value: `${city.name}, ${city.country}`,
                        }),
                        styles.option,
                      ]}
                    >
                      <span mix={styles.name}>
                        <HighlightMatch text={city.name} query={matchedQuery} />
                      </span>
                      <span mix={styles.country}>
                        <HighlightMatch text={city.country} query={matchedQuery} />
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

function getAnnouncement(state: SearchState) {
  switch (state.status) {
    case 'idle':
      return ''
    case 'loading':
      return 'Searching…'
    case 'error':
      return state.message
    case 'ready':
      if (state.results.length === 0) return `No cities matching "${state.query}".`
      return `${state.results.length} ${state.results.length === 1 ? 'city' : 'cities'} found`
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

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    let timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })
}

async function searchCities(query: string, signal: AbortSignal): Promise<City[]> {
  // Simulate a network request.
  await wait(600, signal)
  let normalized = query.toLowerCase()
  return cities.filter(
    (city) =>
      city.name.toLowerCase().includes(normalized) ||
      city.country.toLowerCase().includes(normalized),
  )
}

const cities: City[] = [
  { id: 'mel', name: 'Melbourne', country: 'Australia' },
  { id: 'syd', name: 'Sydney', country: 'Australia' },
  { id: 'akl', name: 'Auckland', country: 'New Zealand' },
  { id: 'pdx', name: 'Portland', country: 'United States' },
  { id: 'sea', name: 'Seattle', country: 'United States' },
  { id: 'yyz', name: 'Toronto', country: 'Canada' },
  { id: 'yvr', name: 'Vancouver', country: 'Canada' },
  { id: 'lon', name: 'London', country: 'United Kingdom' },
  { id: 'edi', name: 'Edinburgh', country: 'United Kingdom' },
  { id: 'par', name: 'Paris', country: 'France' },
  { id: 'ber', name: 'Berlin', country: 'Germany' },
  { id: 'rek', name: 'Reykjavik', country: 'Iceland' },
  { id: 'tyo', name: 'Tokyo', country: 'Japan' },
  { id: 'kyo', name: 'Kyoto', country: 'Japan' },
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
    padding: '10px 66px 10px 14px',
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
  actions: css({
    position: 'absolute',
    insetBlock: 0,
    right: '6px',
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
  }),
  spinner: css({
    width: '14px',
    height: '14px',
    flexShrink: 0,
    borderRadius: '50%',
    borderWidth: '1.5px',
    borderStyle: 'solid',
    borderColor: 'var(--muted) transparent var(--muted) var(--muted)',
    animation: 'autocomplete-spin 700ms linear infinite',
    '@keyframes autocomplete-spin': {
      to: {
        transform: 'rotate(360deg)',
      },
    },
    '@media (prefers-reduced-motion: reduce)': {
      animation: 'none',
    },
  }),
  clearButton: css({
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
  message: css({
    padding: '10px 8px',
    color: 'var(--muted)',
  }),
  list: css({
    display: 'grid',
    gap: '2px',
    maxHeight: '240px',
    overflow: 'auto',
    outline: 0,
    transition: 'opacity 120ms ease',
    '&[data-stale="true"]': {
      opacity: 0.55,
    },
    '&[data-empty]': {
      display: 'none',
    },
  }),
  option: css({
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: '12px',
    padding: '8px',
    borderRadius: '6px',
    cursor: 'default',
    '&[data-highlighted="true"]': {
      background: 'light-dark(#eeeef3, #303038)',
    },
  }),
  name: css({
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  country: css({
    flexShrink: 0,
    color: 'var(--muted)',
    fontSize: '13px',
  }),
  highlight: css({
    background: 'none',
    color: 'inherit',
    fontWeight: 650,
  }),
}
