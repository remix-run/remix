import { anchor } from '@remix-run/ui/anchor'
import { css, on, Portal, ref } from 'remix/component'
import type { Handle } from 'remix/component'

export default function ExampleAnchorStablePlacement(
  handle: Handle<{ preferStablePlacement?: boolean }>,
) {
  let open = false
  let query = ''
  let input: HTMLInputElement | undefined

  function openList() {
    if (open) return
    open = true
    void handle.update()
  }

  function closeList() {
    if (!open) return
    open = false
    void handle.update()
  }

  function selectCity(city: string) {
    query = city
    open = false
    void handle.update()
  }

  return () => {
    let preferStablePlacement = handle.props.preferStablePlacement ?? true
    let normalized = query.trim().toLowerCase()
    let matches = normalized
      ? cities.filter((city) => city.toLowerCase().includes(normalized))
      : cities

    return (
      <div mix={[styles.theme, styles.root]}>
        <label for={`${handle.id}-city`} mix={styles.label}>
          City
        </label>
        <input
          id={`${handle.id}-city`}
          type="text"
          autocomplete="off"
          placeholder="Filter cities"
          value={query}
          mix={[
            ref((node: HTMLInputElement) => {
              input = node
            }),
            on('focus', openList),
            on('click', openList),
            on('input', (event) => {
              query = event.currentTarget.value
              open = true
              void handle.update()
            }),
            on('keydown', (event) => {
              if (event.key === 'Escape') {
                closeList()
              }
            }),
            on('blur', closeList),
            css({
              width: '100%',
              padding: '9px 12px',
              border: '1px solid light-dark(#d8d8df, #44444c)',
              borderRadius: '8px',
              background: 'var(--surface)',
              color: 'inherit',
              font: 'inherit',
              '&:focus-visible': {
                outline: '2px solid light-dark(#70707c, #a0a0ac)',
                outlineOffset: '2px',
              },
            }),
          ]}
        />
        {open ? (
          <Portal>
            <div
              data-suggestions
              mix={[
                on('pointerdown', (event) => {
                  event.preventDefault()
                }),
                ref((node, signal) => {
                  if (!input) return
                  node.style.minWidth = `${input.offsetWidth}px`
                  let cleanup = anchor(node, input, {
                    placement: 'bottom-start',
                    offset: 6,
                    preferStablePlacement,
                  })
                  signal.addEventListener('abort', cleanup, {
                    once: true,
                  })
                }),
                styles.theme,
                css({
                  position: 'fixed',
                  zIndex: 10,
                  margin: 0,
                  padding: '6px',
                  maxWidth: 'calc(100vw - 32px)',
                  overflow: 'auto',
                  border: '1px solid light-dark(#e0e0e6, #393940)',
                  borderRadius: '10px',
                  background: 'var(--surface)',
                  boxShadow: '0 12px 32px #00000024',
                  display: 'grid',
                  gap: '2px',
                }),
              ]}
            >
              {matches.length > 0 ? (
                matches.map((city) => (
                  <button
                    key={city}
                    type="button"
                    tabIndex={-1}
                    mix={[
                      on('click', () => selectCity(city)),
                      css({
                        display: 'block',
                        width: '100%',
                        padding: '6px 10px',
                        border: 0,
                        borderRadius: '6px',
                        background: 'transparent',
                        color: 'inherit',
                        font: 'inherit',
                        textAlign: 'left',
                        cursor: 'default',
                        '&:hover': {
                          background: 'light-dark(#eeeef3, #303038)',
                        },
                      }),
                    ]}
                  >
                    {city}
                  </button>
                ))
              ) : (
                <div
                  mix={css({
                    padding: '6px 10px',
                    color: 'light-dark(#62626c, #b0b0bb)',
                  })}
                >
                  No matching cities
                </div>
              )}
            </div>
          </Portal>
        ) : null}
      </div>
    )
  }
}

const styles = {
  theme: css({
    '--text': 'light-dark(#202027, #eeeef2)',
    '--surface': 'light-dark(#fff, #1b1b20)',
    colorScheme: 'light dark',
    '&, & *, &::before, &::after, & *::before, & *::after': {
      boxSizing: 'border-box',
    },
    color: 'var(--text)',
    font: '14px/1.5 "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
  }),
  root: css({
    width: '280px',
    maxWidth: '100%',
    display: 'grid',
    gap: '8px',
  }),
  label: css({
    fontWeight: 500,
  }),
}

const cities = [
  'Adelaide',
  'Auckland',
  'Austin',
  'Berlin',
  'Boston',
  'Chicago',
  'Dublin',
  'Kyoto',
  'Lisbon',
  'London',
  'Melbourne',
  'Montreal',
]
