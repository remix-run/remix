import { css, type Handle } from '@remix-run/component'
import * as autocomplete from '@remix-run/ui/autocomplete'

/**
 * @name Autocomplete Primitives
 * @description Headless free-text autocomplete with consumer-owned filtering, clear, trigger, and empty state.
 * @layout center
 */
export default function Example(handle: Handle) {
  let value = ''
  let query = ''

  return () => {
    let normalized = query.trim().toLowerCase()
    let matches = normalized ? tags.filter((tag) => tag.toLowerCase().includes(normalized)) : tags

    return (
      <div mix={styles.root}>
        <label mix={styles.label} for={`${handle.id}-field`}>
          Tag
        </label>

        <autocomplete.Context
          announcement={matches.length === 0 ? 'No tags found.' : ''}
          name="tag"
          openOnInputClick
          onQueryChange={(nextQuery) => {
            query = nextQuery
            void handle.update()
          }}
          onValueChange={(nextValue) => {
            value = nextValue
            void handle.update()
          }}
        >
          <div mix={styles.control}>
            <input
              id={`${handle.id}-field`}
              mix={[autocomplete.input(), styles.input]}
              placeholder="e.g. component: popover"
            />
            <div mix={styles.actions}>
              <button aria-label="Clear tag" mix={[autocomplete.clear(), styles.iconButton]}>
                ×
              </button>
              <button
                aria-label="Toggle tag suggestions"
                mix={[autocomplete.trigger(), styles.iconButton]}
              >
                ▾
              </button>
            </div>
          </div>

          <autocomplete.Portal>
            <autocomplete.PopoverContext>
              <div mix={[autocomplete.popover(), styles.popover]}>
                {matches.length === 0 && <div mix={styles.empty}>No tags found.</div>}
                <div aria-label="Tags" mix={[autocomplete.list(), styles.list]}>
                  {matches.map((tag) => (
                    <div key={tag} mix={[autocomplete.option({ value: tag }), styles.option]}>
                      {tag}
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

const tags = [
  'feature',
  'fix',
  'bug',
  'docs',
  'component: accordion',
  'component: autocomplete',
  'component: combobox',
  'component: dialog',
  'component: listbox',
  'component: menu',
  'component: popover',
  'component: select',
  'component: tabs',
  'component: tooltip',
]

const styles = {
  root: css({
    display: 'grid',
    gap: '8px',
    width: 'min(100%, 18rem)',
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
    padding: '0 57px 0 9px',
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
    gap: '2px',
  }),
  iconButton: css({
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
  list: css({
    display: 'grid',
    gap: '2px',
    maxHeight: '12rem',
    overflow: 'auto',
    outline: 0,
    '&[data-empty]': {
      display: 'none',
    },
  }),
  empty: css({
    color: 'light-dark(#6d6d6d, #b3b3b3)',
    font: '500 13px/18px "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
    padding: '8px',
  }),
  option: css({
    borderRadius: '4px',
    color: 'light-dark(#151515, #ececec)',
    font: '500 13px/18px "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
    letterSpacing: 0,
    padding: '6px 8px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    '&[data-highlighted="true"]': {
      background: 'light-dark(#eeeeee, #2c2c2c)',
    },
    '&[aria-disabled="true"]': {
      color: 'light-dark(#9a9a9a, #666666)',
    },
  }),
  description: css({
    margin: 0,
    color: 'light-dark(#6d6d6d, #b3b3b3)',
    font: '500 12px/16px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  }),
}
