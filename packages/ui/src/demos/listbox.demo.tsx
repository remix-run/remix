import { css, type Handle } from '@remix-run/component'
import * as listbox from '@remix-run/ui/listbox'
import type { ListboxValue } from '@remix-run/ui/listbox'

/**
 * @name Listbox
 * @description Controlled selection and highlight state with the listbox primitives.
 * @layout center
 */
export default function Example(handle: Handle) {
  let value: ListboxValue = 'remix'
  let activeValue: ListboxValue = 'remix'

  return () => (
    <div
      mix={css({
        display: 'grid',
        gap: '8px',
        width: 'min(100%, 18rem)',
      })}
    >
      <p
        mix={css({
          margin: 0,
          fontFamily: '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
          fontSize: '12px',
          lineHeight: '16px',
          fontWeight: 650,
          letterSpacing: 0,
          color: 'light-dark(rgb(16 16 16 / 0.72), rgb(236 236 236 / 0.72))',
        })}
      >
        Framework
      </p>

      <listbox.Context
        value={value}
        activeValue={activeValue}
        onSelect={(nextValue) => {
          value = nextValue
          activeValue = nextValue
          void handle.update()
        }}
        onHighlight={(nextValue) => {
          activeValue = nextValue
          void handle.update()
        }}
      >
        <div
          aria-label="Framework"
          mix={[
            listbox.list(),
            css({
              display: 'grid',
              gap: '2px',
              margin: 0,
              border: '1px solid light-dark(#d1d1d1, #444444)',
              borderRadius: '8px',
              background: 'light-dark(#ffffff, #1a1a1a)',
              boxShadow: '0 10px 28px rgba(0, 0, 0, 0.08)',
              padding: '4px',
              outline: 0,
              '&:focus-visible': {
                boxShadow:
                  '0 10px 28px rgba(0, 0, 0, 0.08), 0 0 0 1px light-dark(#3573F6, #6eaaff), 0 0 0 4px rgba(53, 115, 246, 0.1)',
              },
            }),
          ]}
          tabIndex={0}
        >
          {frameworks.map((option) => (
            <div
              key={option.value}
              mix={[
                listbox.option(option),
                css({
                  cursor: 'default',
                  borderRadius: '6px',
                  color: 'light-dark(#151515, #ececec)',
                  fontFamily: '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
                  fontSize: '13px',
                  lineHeight: '18px',
                  fontWeight: 500,
                  letterSpacing: 0,
                  padding: '6px 8px',
                  '&[data-highlighted="true"]': {
                    background: 'light-dark(rgb(16 16 16 / 0.05), rgb(236 236 236 / 0.12))',
                  },
                  '&[aria-selected="true"]': {
                    background: 'light-dark(#101010, #ececec)',
                    color: 'light-dark(#ffffff, #151515)',
                  },
                  '&[aria-disabled="true"]': {
                    color: 'light-dark(rgb(16 16 16 / 0.36), rgb(236 236 236 / 0.36))',
                  },
                }),
              ]}
            >
              {option.label}
            </div>
          ))}
        </div>
      </listbox.Context>

      <p
        mix={css({
          margin: 0,
          fontFamily:
            'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
          fontSize: '12px',
          lineHeight: '16px',
          color: 'light-dark(#4f4f4f, #b3b3b3)',
        })}
      >{`value=${value ?? 'null'}`}</p>
    </div>
  )
}

const frameworks = [
  { label: 'Remix', value: 'remix' },
  { label: 'React Router', value: 'react-router' },
  { label: 'React', value: 'react' },
  { disabled: true, label: 'Archived', value: 'archived' },
] as const
