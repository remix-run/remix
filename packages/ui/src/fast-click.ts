import { createMixin, on } from '@remix-run/component'
import type { ElementProps } from '@remix-run/component'
import { DISABLED, INTERACTIVE, isPlainPress, isOtherLabelContent } from './lib/interaction.ts'

type ClickState = { trailingClick?: AbortController }

const clickStates = new WeakMap<HTMLElement, ClickState>()

// Cancels the next click on `host`, capturing so that listeners on it and inside it never see it.
function blockClick(host: HTMLElement, signal: AbortSignal) {
  host.addEventListener(
    'click',
    (click) => {
      click.preventDefault()
      click.stopImmediatePropagation()
    },
    { capture: true, once: true, signal },
  )
}

// Dispatches a click on `host` the way the browser would for the release of `event`, with the
// pointer's position and button, so listeners see a real-looking click and the browser still runs
// its activation behavior (checkbox and radio state, label forwarding, submit and reset, links).
// It remains an untrusted event (`isTrusted` is `false`), which the browser doesn't allow to change.
function click(host: HTMLElement, event: PointerEvent) {
  host.dispatchEvent(
    new PointerEvent('click', {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: host.ownerDocument.defaultView,
      detail: 1,
      button: 0,
      clientX: event.clientX,
      clientY: event.clientY,
      screenX: event.screenX,
      screenY: event.screenY,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      isPrimary: true,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
    }),
  )
}

// Presses on `host`, which is the element that receives the press: the pressed control, or a label
// whose control is pressed.
function clickEarly(event: PointerEvent, host: HTMLElement) {
  if (
    event.pointerType !== 'mouse' ||
    !isPlainPress(event) ||
    host.matches(DISABLED) ||
    isOtherLabelContent(host, event.target)
  ) {
    return
  }

  let state = clickStates.get(host)
  if (!state) {
    state = {}
    clickStates.set(host, state)
  }

  // A press that never released must not swallow this press's own click.
  state.trailingClick?.abort()
  // A label activates its control the way a native label click does, so the browser's own
  // forwarding and focus rules apply (Safari doesn't focus a mouse-activated checkbox, radio
  // or button). That focus must outlive the press: the default focus change of the press
  // would take it back. Firefox drops the click a label forwards when its own control was the
  // pressed element, so that press clicks the control directly and keeps its native focus.
  let control = host instanceof HTMLLabelElement ? host.control : null
  let pressedControl =
    control && event.target instanceof Node && control.contains(event.target) ? control : null
  if (host instanceof HTMLLabelElement && !pressedControl) {
    event.preventDefault()
  }
  click(pressedControl ?? host, event)

  let doc = host.ownerDocument
  let release = new AbortController()
  let guard = (state.trailingClick = new AbortController())

  // Once an early click has fired, suppress its duplicate even if this mixin is removed.
  blockClick(host, guard.signal)

  function end(up: PointerEvent) {
    if (up.pointerId !== event.pointerId) return
    release.abort()
    // A click, when there is one, is dispatched in the same task as the pointerup.
    setTimeout(() => guard.abort())
  }

  let signal = release.signal
  doc.defaultView?.addEventListener(
    'blur',
    () => {
      release.abort()
      guard.abort()
    },
    { signal },
  )
  doc.addEventListener('pointerup', end, { capture: true, signal })
  doc.addEventListener('pointercancel', end, { capture: true, signal })
}

// Plain labels also click their fast-click controls early. Share one capture listener per
// document while any fast-click hosts are mounted.
const documentClicks = new Map<Document, { hosts: Set<Element>; release: AbortController }>()

function trackHost(host: Element, lifetime: AbortSignal) {
  let doc = host.ownerDocument
  let entry = documentClicks.get(doc)

  if (!entry) {
    let current = { hosts: new Set<Element>(), release: new AbortController() }
    entry = current
    documentClicks.set(doc, current)
    current.release.signal.addEventListener('abort', () => documentClicks.delete(doc))

    doc.addEventListener(
      'pointerdown',
      (event) => {
        let target = event.target instanceof Element ? event.target : null
        let label = target?.closest('label')
        let control = label?.control
        let enhanced = control && current.hosts.has(control)
        if (!target || !label || !control || !enhanced || current.hosts.has(label)) {
          return
        }

        // The control handles its own press, and other interactive content in the label is not
        // the label's to activate.
        let interactive = target.closest(INTERACTIVE)
        if ((interactive && label.contains(interactive)) || control.matches(DISABLED)) {
          return
        }

        clickEarly(event, label)
      },
      { capture: true, signal: current.release.signal },
    )
  }

  let { hosts, release } = entry
  hosts.add(host)
  lifetime.addEventListener('abort', () => {
    hosts.delete(host)
    if (hosts.size === 0) release.abort()
  })
}

/**
 * Runs the host's existing click behavior on primary mouse-down instead of release.
 * Touch, pen, keyboard and assistive technology keep their native clicks. The early click is
 * untrusted, and the trailing browser click is suppressed at the host. Ancestor capture listeners
 * can still see both. Moving away before release cannot cancel the early action.
 *
 * Works independently of the press mixins. Put press callbacks first for feedback before the
 * click. Combining with `onLongPress` can perform both the click and the hold action.
 *
 * @example
 * ```tsx
 * <button mix={[tabs.tab({ name: 'account' }), fastClick()]}>Account</button>
 * ```
 */
export const fastClick = createMixin<HTMLElement, [], ElementProps>((handle) => {
  let lifetime = handle.signal
  handle.addEventListener('insert', ({ node }) => {
    trackHost(node, lifetime)
  })
  return () => [
    on('pointerdown', (event) => {
      clickEarly(event, event.currentTarget)
    }),
  ]
})
