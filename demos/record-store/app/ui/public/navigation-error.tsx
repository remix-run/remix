import type { Handle, NavigationEvent } from 'remix/component'
import { clientEntry, css, on } from 'remix/component'

// A failed navigation leaves the old page on screen at the new URL, so the layout renders this on
// every page to say so.
export const NavigationError = clientEntry(
  import.meta.url,
  function NavigationError(handle: Handle) {
    let failed = false
    let latest: Event | null = null

    handle.queueTask(() => {
      if (handle.signal.aborted) return
      window.addEventListener(
        'rmx:navigation',
        async (event) => {
          let navigation = event as NavigationEvent
          // Navigations into a named frame, such as a cart button, show their own failures.
          if (navigation.frameTarget !== undefined) return
          latest = event
          if (failed) {
            failed = false
            handle.update()
          }
          try {
            // Cancelled and replaced navigations resolve with an aborted signal.
            await navigation.finished
          } catch {
            if (latest !== event || handle.signal.aborted) return
            failed = true
            handle.update()
          }
        },
        { capture: true, signal: handle.signal },
      )
    })

    return () =>
      failed ? (
        <div
          role="alert"
          data-navigation-error
          mix={css({
            position: 'sticky',
            top: 0,
            zIndex: 200,
            display: 'flex',
            alignItems: 'center',
            gap: '1rem',
            padding: '0.6rem 1rem',
            background: '#b91c1c',
            color: 'white',
            boxShadow: '0 2px 4px rgba(0, 0, 0, 0.25)',
            '& :focus-visible': { outline: '2px solid white', outlineOffset: '2px' },
          })}
        >
          <p mix={css({ flex: 1, textAlign: 'center' })}>
            This page couldn’t be loaded.{' '}
            {/* The URL already points at the page that failed. `data-rmx-document` leaves this to the
                browser as a full document load rather than another client navigation. */}
            <a
              href={location.href}
              data-rmx-document
              mix={css({ color: 'inherit', textDecoration: 'underline' })}
            >
              Try again
            </a>
            .
          </p>
          <button
            type="button"
            aria-label="Dismiss"
            mix={[
              css({
                padding: '0.1rem 0.5rem',
                borderRadius: '4px',
                color: 'white',
                '&:hover': { background: 'rgba(255, 255, 255, 0.16)' },
              }),
              on('click', () => {
                failed = false
                handle.update()
              }),
            ]}
          >
            ✕
          </button>
        </div>
      ) : null
  },
)
