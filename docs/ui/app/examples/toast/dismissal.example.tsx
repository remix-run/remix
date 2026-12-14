import * as toast from '@remix-run/ui/toast'
import {
  prefersReducedMotion,
  drag,
  onDragStart,
  onDrag,
  onDragEnd,
  animateLayout,
  animateEntrance,
  animateExit,
} from '@remix-run/ui/animation'
import { css, on, createMixin } from 'remix/component'
import type { ElementProps, Handle } from 'remix/component'

const toastManager = toast.createToastManager()

export default function ExampleToastDismissal(handle: Handle) {
  let count = 0

  handle.queueTask(() => {
    toastManager.addEventListener('change', () => void handle.update(), { signal: handle.signal })
  })

  return () => {
    let newest = toastManager.items[0]

    return (
      <div mix={styles.triggers}>
        <button
          type="button"
          mix={[
            on('click', () => {
              count += 1
              toastManager.add({
                title: `Toast ${count}`,
                description: 'This is a toast description.',
              })
            }),
            styles.triggerButton,
          ]}
        >
          Show toast
        </button>
        <button
          type="button"
          disabled={!newest}
          mix={[
            on('click', () => {
              if (newest) toastManager.close(newest.id)
            }),
            styles.triggerButton,
          ]}
        >
          Dismiss newest
        </button>
        <button
          type="button"
          disabled={!newest}
          mix={[on('click', () => toastManager.closeAll()), styles.triggerButton]}
        >
          Dismiss all
        </button>
      </div>
    )
  }
}

export function ToastRegion() {
  return () => (
    <toast.Context manager={toastManager} limit={3}>
      {(toastItems) => {
        let reducedMotion = prefersReducedMotion()
        return (
          <section mix={[toast.root({ label: 'Notifications' }), styles.region]}>
            {toastItems.map((toastItem, index) => (
              <toast.ItemContext key={toastItem.id} value={toastItem.id}>
                <article
                  key={toastItem.id}
                  data-toast-index={index}
                  style={{ '--toast-index': index }}
                  mix={[
                    toast.item(),
                    animateLayout(
                      reducedMotion
                        ? false
                        : {
                            duration: 160,
                            easing: 'ease-out',
                          },
                    ),
                    animateEntrance({
                      translate: '0 calc(100% + max(16px, env(safe-area-inset-bottom)))',
                      duration: reducedMotion ? 0 : 160,
                      easing: 'ease-out',
                    }),
                    animateExit({
                      position: index === 0 ? 'absolute' : 'var(--stack-position)',
                      zIndex: index === 0 ? 101 : 100 - index,
                      opacity: 0,
                      gridTemplateRows: '0fr',
                      marginBlockEnd: 0,
                      translate: 'calc(100% + 24px) 0',
                      duration: reducedMotion ? 0 : 140,
                      transition: {
                        position: { duration: 0 },
                        zIndex: { duration: 0 },
                      },
                    }),
                    styles.toastLayout,
                    swipeToDismiss(toastItem.id),
                  ]}
                >
                  <div mix={styles.collapseSlot}>
                    <div role="none" mix={[styles.surface]}>
                      <div mix={[styles.message, styles.hideWhenCovered]}>
                        <h2 mix={[toast.title(), styles.title]}>{toastItem.title}</h2>
                        <p mix={[toast.description(), styles.description]}>
                          {toastItem.description}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label="Dismiss notification"
                        mix={[styles.dismissButton, styles.hideWhenCovered, toast.close()]}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                </article>
              </toast.ItemContext>
            ))}
          </section>
        )
      }}
    </toast.Context>
  )
}

const swipeToDismiss = createMixin<HTMLElement, [id: string], ElementProps>(() => {
  let returning = false
  let turningPoint = 0

  function trackSwipe(offset: number) {
    if (returning) {
      turningPoint = Math.min(turningPoint, offset)
      if (offset - turningPoint > 40) {
        returning = false
        turningPoint = offset
      }
    } else {
      turningPoint = Math.max(turningPoint, offset)
      if (turningPoint - offset >= 10) {
        returning = true
        turningPoint = offset
      }
    }
  }

  return (id) => [
    drag({
      snapToOrigin: true,
      axis: 'x',
      constraints: { left: 0 },
      elasticity: 0.1,
    }),
    onDragStart(() => {
      returning = false
      turningPoint = 0
    }),
    onDrag((event) => trackSwipe(event.offset.x)),
    onDragEnd((event) => {
      if (event.cancelled) return
      trackSwipe(event.offset.x)
      if (returning || event.offset.x <= 40) return
      event.preventDefault()
      toastManager.close(id)
    }),
  ]
})

const styles = {
  triggers: css({
    colorScheme: 'light dark',
    font: '14px/1.5 ui-sans-serif, system-ui, sans-serif',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
  }),
  triggerButton: css({
    appearance: 'none',
    font: 'inherit',
    color: 'light-dark(#202027, #eeeef2)',
    background: 'light-dark(#fff, #222228)',
    border: '1px solid light-dark(#dedee5, #41414a)',
    borderRadius: '6px',
    padding: '7px 12px',
    cursor: 'pointer',
    '&:hover:not(:disabled)': {
      background: 'light-dark(#f0f0f5, #34343d)',
    },
    '&:disabled': {
      opacity: 0.45,
      cursor: 'not-allowed',
    },
    '&:focus-visible': {
      outline: '2px solid currentColor',
      outlineOffset: '3px',
    },
  }),
  region: css({
    position: 'fixed',
    insetInlineEnd: '16px',
    bottom: 'max(16px, env(safe-area-inset-bottom))',
    width: 'min(380px, calc(100vw - 32px))',
    display: 'flex',
    flexDirection: 'column-reverse',
    colorScheme: 'light dark',
    color: 'light-dark(#202027, #eeeef2)',
    font: '14px/1.5 "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
    pointerEvents: 'auto',
    '--stack-expanded': 1,
    '--stack-gap': '12px',
    '--stack-position': 'relative',
    '--stack-height': 'auto',
    '--stack-overflow': 'visible',
    '--stack-content-visibility': 'visible',
    '&:not([data-expanded])': {
      '--stack-expanded': 0,
      '--stack-gap': '0px',
      '--stack-position': 'absolute',
      '--stack-height': '100%',
      '--stack-overflow': 'hidden',
      '--stack-content-visibility': 'hidden',
    },
    '&, & *': {
      boxSizing: 'border-box',
    },
  }),
  toastLayout: css({
    position: 'var(--stack-position)',
    height: 'var(--stack-height)',
    bottom: 'calc(var(--toast-index) * 14px * (1 - var(--stack-expanded)))',
    insetInline: 0,
    alignSelf: 'end',
    zIndex: 'calc(100 - var(--toast-index))',
    display: 'grid',
    gridTemplateRows: '1fr',
    alignContent: 'end',
    marginBlockEnd: 'var(--stack-gap)',
    flexShrink: 0,
    width: '100%',
    transition:
      'grid-template-rows 140ms ease-out, margin-block-end 140ms ease-out, opacity 120ms ease-out',
    '&[data-toast-index="0"]': {
      marginBlockEnd: 0,
      position: 'relative',
      '--stack-height': 'auto',
      '--stack-overflow': 'visible',
      '--stack-content-visibility': 'visible',
    },
    '&[data-limited]': {
      gridTemplateRows: '0fr',
      marginBlockEnd: 0,
      opacity: 0,
      pointerEvents: 'none',
    },
    '&:focus-visible': {
      outline: '2px solid currentColor',
      outlineOffset: '3px',
    },
    '@media (prefers-reduced-motion: reduce)': {
      transition: 'none',
    },
  }),
  collapseSlot: css({
    // Keep the surface full-sized while its grid row collapses.
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'flex-end',
  }),
  surface: css({
    position: 'relative',
    height: 'var(--stack-height)',
    overflow: 'var(--stack-overflow)',
    scale: 'max(0.82, calc(1 - var(--toast-index) * 0.055 * (1 - var(--stack-expanded))))',
    opacity: 'max(0.5, calc(1 - var(--toast-index) * 0.12 * (1 - var(--stack-expanded))))',
    flexShrink: 0,
    transformOrigin: 'bottom center',
    transition: 'scale 160ms ease-out, opacity 120ms ease-out',
    '@media (prefers-reduced-motion: reduce)': {
      transition: 'none',
    },
    display: 'flex',
    alignItems: 'center',
    gap: '14px',
    padding: '17px',
    border: '1px solid light-dark(#dedee5, #41414a)',
    borderRadius: '12px',
    background: 'light-dark(#fff, #222228)',
    boxShadow: '0 8px 28px #00000012, 0 2px 6px #00000008',
    '&::after': {
      content: '""',
      position: 'absolute',
      insetInline: 0,
      top: '100%',
      height: '13px',
    },
  }),
  hideWhenCovered: css({
    opacity: 'clamp(0, max(var(--stack-expanded), calc(1 - var(--toast-index))), 1)',
    visibility: 'var(--stack-content-visibility)',
    transition: 'opacity 90ms ease-out',
    '@media (prefers-reduced-motion: reduce)': {
      transition: 'none',
    },
  }),
  message: css({
    flex: 1,
    minWidth: 0,
  }),
  title: css({
    margin: 0,
    display: 'block',
    fontSize: '13px',
  }),
  description: css({
    margin: '4px 0 0',
    fontSize: '12px',
    color: 'light-dark(#62626c, #b0b0bb)',
  }),
  dismissButton: css({
    appearance: 'none',
    flexShrink: 0,
    display: 'grid',
    placeItems: 'center',
    width: '28px',
    height: '28px',
    margin: '0 -5px 0 0',
    border: 0,
    borderRadius: '5px',
    background: 'none',
    color: 'light-dark(#777780, #a2a2ad)',
    font: '20px/1 ui-sans-serif, system-ui, sans-serif',
    cursor: 'pointer',
    '&:hover': {
      background: 'light-dark(#f0f0f5, #34343d)',
    },
    '&:focus-visible': {
      outline: '2px solid currentColor',
      outlineOffset: '2px',
    },
  }),
}
