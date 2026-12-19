import { clientEntry, css, on, type Handle } from 'remix/component'

const FADE_MS = 180
const HOLD_MS = 1200

// This component hydrates independently; the rest of the page stays static HTML.
export const PromptButton = clientEntry(
  import.meta.url,
  function PromptButton(handle: Handle<{ text: string }>) {
    let state: 'idle' | 'copied' | 'failed' | 'resetting' = 'idle'

    return () => {
      let promptLabel = `\u201C${handle.props.text}\u201D`
      let feedbackLabel = state === 'failed' ? 'Copy failed' : 'Copied to clipboard'
      let active = state !== 'idle'

      return (
        <button
          type="button"
          mix={[
            on('click', async (_event, signal) => {
              try {
                await navigator.clipboard.writeText(handle.props.text)
                if (signal.aborted) return
                state = 'copied'
              } catch {
                state = 'failed'
              }
              await handle.update()
              await wait(HOLD_MS)
              if (signal.aborted) return

              state = 'resetting'
              await handle.update()
              await wait(FADE_MS)
              if (signal.aborted) return

              state = 'idle'
              await handle.update()
            }),
            css({
              appearance: 'none',
              font: 'inherit',
              textAlign: 'left',
              cursor: 'pointer',
              width: '100%',
              display: 'flex',
              gap: '16px',
              alignItems: 'center',
              padding: '16px',
              border: 0,
              borderRadius: '12px',
              color: 'inherit',
              background: 'transparent',
              transition: 'background-color 150ms ease, color 150ms ease',
              '&:hover, &:focus-visible': {
                background: 'var(--surface-4)',
                color: 'var(--brand-blue)',
                outline: 'none',
              },
              '& svg': {
                flex: 'none',
                width: '20px',
                height: '20px',
                margin: '0 2px',
                transform: 'rotate(180deg)',
              },
            }),
          ]}
          style={
            active ? { background: 'var(--surface-4)', color: 'var(--brand-blue)' } : undefined
          }
        >
          <svg viewBox="0 0 14 16.5" aria-hidden="true">
            <use href="/welcome-icons.svg#copy" />
          </svg>
          <span
            mix={css({
              flex: 1,
              minWidth: 0,
              position: 'relative',
              transition: `opacity ${FADE_MS}ms ease`,
            })}
            style={{ opacity: state === 'resetting' ? 0 : 1 }}
          >
            <span
              aria-hidden={!active || undefined}
              mix={css({ display: 'flex', alignItems: 'center', inset: 0, position: 'absolute' })}
              style={{ visibility: active ? 'visible' : 'hidden' }}
            >
              {feedbackLabel}
            </span>
            <span
              aria-hidden={active || undefined}
              style={{ visibility: active ? 'hidden' : 'visible' }}
            >
              {promptLabel}
            </span>
          </span>
        </button>
      )
    }
  },
)

function wait(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}
