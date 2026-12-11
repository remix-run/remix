import { css, type Handle } from '@remix-run/component'
import * as autocomplete from '@remix-run/ui/autocomplete'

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

/**
 * @name Autocomplete Async Search
 * @description Server-owned async suggestions with automatic re-entry cancellation, inline spinner, and polite announcements.
 * @layout center
 */
export default function Example(handle: Handle) {
  let state: SearchState = { status: 'idle' }
  let value = ''

  return () => {
    let isLoading = state.status === 'loading'
    let results = 'results' in state ? state.results : []
    let popupMessage =
      state.status === 'error'
        ? state.message
        : state.status === 'ready' && state.results.length === 0
          ? `No cities matching "${state.query}".`
          : ''

    return (
      <div
        mix={[
          styles.root,
          autocomplete.onAutocompleteChange(async (event, signal) => {
            value = event.value
            if (event.reason === 'option-select') {
              if (state.status === 'loading') {
                state = { status: 'idle' }
              }
              void handle.update()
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
              await wait(200, signal)
              let nextResults = await searchCities(query, signal)
              if (signal.aborted) return
              state = { status: 'ready', query, results: nextResults }
            } catch (caught) {
              if (signal.aborted) return
              state = {
                status: 'error',
                message: caught instanceof Error ? caught.message : 'Search failed',
              }
            }
            void handle.update()
          }),
        ]}
      >
        <label mix={styles.label} for={`${handle.id}-city`}>
          City
        </label>

        <autocomplete.Context announcement={getAnnouncement(state)}>
          <div mix={styles.control}>
            <input
              id={`${handle.id}-city`}
              mix={[autocomplete.input(), styles.input]}
              name="city"
              placeholder="Search cities or countries"
            />
            <div mix={styles.actions}>
              {isLoading && <span aria-hidden="true" mix={styles.spinner} />}
              <button aria-label="Clear search" mix={[autocomplete.clear(), styles.clearButton]}>
                ×
              </button>
            </div>
          </div>

          <autocomplete.Portal>
            <autocomplete.PopoverContext>
              <div
                aria-busy={isLoading ? 'true' : undefined}
                mix={[autocomplete.popover(), styles.popover]}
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
                      <span mix={styles.name}>{city.name}</span>
                      <span mix={styles.country}>{city.country}</span>
                    </div>
                  ))}
                </div>
              </div>
            </autocomplete.PopoverContext>
          </autocomplete.Portal>
        </autocomplete.Context>

        <p mix={styles.description}>{`value=${JSON.stringify(value)}`}</p>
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
  if (query.toLowerCase() === 'error') {
    throw new Error('Failed to fetch cities. Try another query.')
  }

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
  root: css({
    display: 'grid',
    gap: '8px',
    width: 'min(100%, 20rem)',
  }),
  label: css({
    color: 'light-dark(#151515, #ececec)',
    font: '600 12px/16px "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
    letterSpacing: 0,
  }),
  control: css({
    position: 'relative',
  }),
  input: css({
    boxSizing: 'border-box',
    width: '100%',
    height: '34px',
    border: '2px solid transparent',
    borderRadius: '8px',
    background: 'light-dark(#ffffff, #1a1a1a)',
    boxShadow: 'inset 0 0 0 1px light-dark(#d1d1d1, #444444)',
    color: 'light-dark(#151515, #ececec)',
    font: '500 13px/18px "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
    letterSpacing: 0,
    padding: '0 54px 0 9px',
    '&:focus-visible, &[aria-expanded="true"]': {
      outline: 'none',
      borderColor: 'light-dark(#1A72FF, #6eaaff)',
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
    right: '4px',
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
  }),
  spinner: css({
    width: '13px',
    height: '13px',
    flexShrink: 0,
    borderRadius: '50%',
    borderWidth: '1.5px',
    borderStyle: 'solid',
    borderColor:
      'light-dark(#6d6d6d, #b3b3b3) transparent light-dark(#6d6d6d, #b3b3b3) light-dark(#6d6d6d, #b3b3b3)',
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
    width: '24px',
    height: '24px',
    border: 0,
    borderRadius: '4px',
    background: 'transparent',
    color: 'light-dark(#6d6d6d, #b3b3b3)',
    fontSize: '14px',
    cursor: 'pointer',
    '&:hover': {
      background: 'light-dark(#f0f0f0, #2c2c2c)',
      color: 'light-dark(#151515, #ececec)',
    },
    '&[hidden]': {
      display: 'none',
    },
  }),
  popover: css({
    boxSizing: 'border-box',
    width: 'var(--anchor-width)',
    margin: '-2px 0 0',
    border: '2px solid light-dark(#1A72FF, #6eaaff)',
    borderTop: '1px solid light-dark(#e8e8e8, #2d2d2d)',
    borderRadius: '0 0 8px 8px',
    background: 'light-dark(#ffffff, #1a1a1a)',
    boxShadow: '0 10px 24px -6px rgba(0, 0, 0, 0.14)',
    padding: '4px',
    '&[data-open]': {
      display: 'block',
    },
    '&[data-anchor-placement^="top"]': {
      margin: '2px 0 0',
      borderTop: '2px solid light-dark(#1A72FF, #6eaaff)',
      borderBottom: '1px solid light-dark(#e8e8e8, #2d2d2d)',
      borderRadius: '8px 8px 0 0',
      boxShadow: '0 -10px 24px -6px rgba(0, 0, 0, 0.14)',
    },
  }),
  message: css({
    color: 'light-dark(#6d6d6d, #b3b3b3)',
    font: '500 12px/16px "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
    padding: '6px 8px',
  }),
  list: css({
    display: 'grid',
    gap: '2px',
    maxHeight: '14rem',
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
    gap: '8px',
    borderRadius: '4px',
    color: 'light-dark(#151515, #ececec)',
    font: '500 13px/18px "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
    letterSpacing: 0,
    padding: '6px 8px',
    '&[data-highlighted="true"]': {
      background: 'light-dark(#eeeeee, #2c2c2c)',
    },
  }),
  name: css({
    fontWeight: 600,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  country: css({
    flexShrink: 0,
    color: 'light-dark(#6d6d6d, #b3b3b3)',
    fontSize: '12px',
    lineHeight: '16px',
  }),
  description: css({
    margin: 0,
    color: 'light-dark(#6d6d6d, #b3b3b3)',
    font: '500 12px/16px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  }),
}
