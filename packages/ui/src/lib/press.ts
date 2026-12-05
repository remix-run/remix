import { createMixin, css, on } from '@remix-run/component'
import type { CSSMixinDescriptor, ElementProps, MixinHandle } from '@remix-run/component'

const LONG_PRESS_DURATION = 500

export const DISABLED = ':disabled, [aria-disabled="true"]'

const INTERACTIVE = 'a[href], button, input, select, textarea, summary, [contenteditable]'

const TEXT_ENTRY =
  'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"], [type="image"], [type="file"], [type="color"], [type="range"])'

/**
 * Where a press happened. Keyboard presses report the center of the host.
 */
export interface PressInfo {
  /** Horizontal viewport coordinate in CSS pixels. */
  clientX: number
  /** Vertical viewport coordinate in CSS pixels. */
  clientY: number
  /** `'mouse'`, `'pen'`, `'touch'`, or `'keyboard'`. */
  pointerType: string
}

/** Options for recognizing a long press. */
export interface LongPressOptions {
  /** Time in milliseconds before the handler runs. Defaults to `500`. */
  duration?: number
}

type LongPress = { handler: (press: PressInfo) => void; duration: number; isActive?(): boolean }
type PressCallbacks = {
  onPressStart?(press: PressInfo): void
  onPressEnd?(press: PressInfo & { cancelled: boolean }): void
  longPresses: LongPress[]
}

type PressState = { trailingClick?: AbortController; tracking?: boolean }

// A primary-button press without modifier keys, which is what both activation and the lifecycle
// respond to. Modifier presses belong to the browser (a Ctrl-click is a context menu on macOS).
export function isPlainPress(event: PointerEvent) {
  return (
    event.isPrimary !== false &&
    event.button === 0 &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    !event.metaKey
  )
}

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

// Whether Enter on `host` is a press that activates on release instead of the browser's own click
// at keydown (and again at every auto-repeat). Only a host with `onLongPress` defers it, since
// only a long press can't be taken back; only elements that the browser clicks on Enter have
// anything to defer (not checkboxes, radios or text fields, whose Enter submits the form
// implicitly); and Enter with a modifier key (Ctrl-Enter on a link) belongs to the browser.
function defersEnter(event: KeyboardEvent, host: HTMLElement, options: PressCallbacks) {
  return (
    event.key === 'Enter' &&
    event.target === host &&
    options.longPresses.length > 0 &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    !event.metaKey &&
    host.matches(
      'button, summary, a[href], input:is([type="button"], [type="submit"], [type="reset"], [type="image"], [type="color"], [type="file"])',
    ) &&
    !host.matches(DISABLED)
  )
}

// Interactive content inside a label keeps its own activation instead of activating the label.
function isOtherLabelContent(host: HTMLElement, target: EventTarget | null) {
  if (!(host instanceof HTMLLabelElement) || !(target instanceof Element)) return false
  let interactive = target.closest(INTERACTIVE)
  return !!interactive && host.contains(interactive) && interactive !== host.control
}

// Reports the lifecycle of a press on `host` from `event`, the `pointerdown` or `keydown` that
// started it, to the callbacks in `options`. It observes activation rather than choosing it, which
// is `startPress` for the mouse and the browser's own click otherwise, so callbacks fire for touch,
// pen and keyboard presses without requiring `press()`. The one activation it takes over is Enter
// on a native host with `onLongPress` (see `defersEnter`), which it clicks on release.
function trackPress(
  event: PointerEvent | KeyboardEvent,
  host: HTMLElement,
  options: PressCallbacks,
  state: PressState,
  lifetime: AbortSignal,
) {
  if (isOtherLabelContent(host, event.target)) return
  let { onPressStart, onPressEnd, longPresses } = options
  let deferred = 'key' in event && defersEnter(event, host, options)
  // Auto-repeat would click the host again and again, and a press that ended early (Escape) must
  // still not activate natively while the key is held.
  if ('key' in event && deferred && event.repeat) event.preventDefault()
  if (state.tracking || (!onPressStart && !onPressEnd && !longPresses.length)) return
  if (host.matches(DISABLED)) return

  if ('key' in event) {
    if (
      (event.key !== 'Enter' && event.key !== ' ') ||
      event.repeat ||
      event.target !== host ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.metaKey
    ) {
      return
    }
    if (deferred) event.preventDefault()
    // Space scrolls the page unless the host activates on it natively.
    if (event.key === ' ' && !host.matches('button, input, select, summary')) {
      event.preventDefault()
    }
  } else {
    if (!isPlainPress(event)) return
    // Touch and pen get implicit pointer capture, which retargets every later event to the host.
    // Dropping it lets "released outside the host" mean the same thing for every pointer type.
    let target = event.target
    if (target instanceof Element && target.hasPointerCapture(event.pointerId)) {
      target.releasePointerCapture(event.pointerId)
    }
  }

  let rect = host.getBoundingClientRect()
  let press: PressInfo =
    'key' in event
      ? {
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
          pointerType: 'keyboard',
        }
      : { clientX: event.clientX, clientY: event.clientY, pointerType: event.pointerType }

  let doc = host.ownerDocument
  let session = new AbortController()
  let signal = AbortSignal.any([lifetime, session.signal])
  let ended = false
  let consumed = false
  let timers: number[] = []

  // A press ends once, but its release can still follow: the click that trails a consumed or
  // cancelled press is cancelled when it does.
  function finish(cancelled: boolean, at: { clientX: number; clientY: number } = press) {
    if (ended) return
    ended = true
    timers.forEach(clearTimeout)
    onPressEnd?.({ ...press, ...at, cancelled })
  }

  function release(inside: boolean, at?: { clientX: number; clientY: number }) {
    session.abort()
    state.tracking = false
    if (consumed) {
      let guard = new AbortController()
      blockClick(host, AbortSignal.any([lifetime, guard.signal]))
      // A click, when there is one, is dispatched in the same task as the release.
      setTimeout(() => guard.abort())
    }
    let activates = deferred && !consumed && inside
    finish(consumed || !inside, at && { clientX: at.clientX, clientY: at.clientY })
    // A click from keyup is untrusted, but the browser still runs the host's activation behavior
    // (submit, navigate) with the keyboard click's shape: `detail` 0 and no pointer position. It
    // relies on the transient user activation of the keydown, which browsers keep for about 5
    // seconds, so a hold duration beyond that can lose it on a release just before the
    // long press.
    if (activates && !host.matches(DISABLED)) host.click()
  }

  function cancel() {
    consumed = true
    finish(true)
  }

  state.tracking = true
  signal.addEventListener('abort', () => timers.forEach(clearTimeout))
  lifetime.addEventListener(
    'abort',
    () => {
      state.tracking = false
      finish(true)
    },
    { once: true, signal: session.signal },
  )
  onPressStart?.(press)
  if (signal.aborted) return

  for (let { handler, duration, isActive } of longPresses) {
    timers.push(
      window.setTimeout(() => {
        if (isActive && !isActive()) return
        consumed = true
        handler(press)
      }, duration),
    )
  }

  doc.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') cancel()
    },
    { capture: true, signal },
  )

  doc.defaultView?.addEventListener(
    'blur',
    () => {
      cancel()
      release(false)
    },
    { signal },
  )

  if ('key' in event) {
    let key = event.key
    doc.addEventListener(
      'keyup',
      (up) => {
        if (up.key === key) release(true)
      },
      { capture: true, signal },
    )
    host.addEventListener(
      'blur',
      () => {
        release(false)
      },
      { signal },
    )
  } else {
    let pointerId = event.pointerId
    host.addEventListener('blur', cancel, { signal })
    host.addEventListener(
      'pointerleave',
      (leave) => {
        if (leave.pointerId === pointerId) cancel()
      },
      { signal },
    )
    doc.addEventListener(
      'pointerup',
      (up) => {
        if (up.pointerId === pointerId)
          release(up.target instanceof Node && host.contains(up.target), up)
      },
      { capture: true, signal },
    )
    doc.addEventListener(
      'pointercancel',
      (cancel) => {
        if (cancel.pointerId === pointerId) release(false)
      },
      { capture: true, signal },
    )
  }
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
function startPress(
  event: PointerEvent,
  host: HTMLElement,
  state: PressState,
  lifetime: AbortSignal,
) {
  if (
    event.pointerType !== 'mouse' ||
    !isPlainPress(event) ||
    host.matches(DISABLED) ||
    isOtherLabelContent(host, event.target)
  ) {
    return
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

  blockClick(host, AbortSignal.any([lifetime, guard.signal]))

  function end(up: PointerEvent) {
    if (up.pointerId !== event.pointerId) return
    release.abort()
    // A click, when there is one, is dispatched in the same task as the pointerup.
    setTimeout(() => guard.abort())
  }

  let signal = AbortSignal.any([lifetime, release.signal])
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

// A press on a label of a press host activates that host, so a plain `<label>` that wraps or
// points at a pressed control behaves like the control. One capture listener per document handles
// every such label, and exists only while the document has press hosts.
const documentPresses = new Map<
  Document,
  { hosts: Map<Element, () => boolean>; release: AbortController }
>()
const labelPress: PressState = {}

function trackHost(host: Element, activates: () => boolean, lifetime: AbortSignal) {
  let doc = host.ownerDocument
  let entry = documentPresses.get(doc)

  if (!entry) {
    let current = { hosts: new Map<Element, () => boolean>(), release: new AbortController() }
    entry = current
    documentPresses.set(doc, current)
    current.release.signal.addEventListener('abort', () => documentPresses.delete(doc))

    doc.addEventListener(
      'pointerdown',
      (event) => {
        let target = event.target instanceof Element ? event.target : null
        let label = target?.closest('label')
        let control = label?.control
        let activates = control && current.hosts.get(control)
        if (!target || !label || !control || !activates || current.hosts.has(label)) {
          return
        }

        // The control handles its own press, and other interactive content in the label is not
        // the label's to activate.
        let interactive = target.closest(INTERACTIVE)
        if ((interactive && label.contains(interactive)) || control.matches(DISABLED)) {
          return
        }

        if (activates()) startPress(event, label, labelPress, current.release.signal)
      },
      { capture: true, signal: current.release.signal },
    )
  }

  let { hosts, release } = entry
  hosts.set(host, activates)
  lifetime.addEventListener('abort', () => {
    hosts.delete(host)
    if (hosts.size === 0) release.abort()
  })
}

/**
 * The style of something that is activated rather than read: a default cursor and no text
 * selection. Text-entry controls, the host itself or any inside it (such as the input of a
 * wrapping label), keep their native cursor and selection.
 *
 * @returns The `css()` mixin
 */
export function pressableCss(): CSSMixinDescriptor {
  return css({
    cursor: 'default',
    userSelect: 'none',
    webkitUserSelect: 'none',
    [`&:is(${TEXT_ENTRY}), & :is(${TEXT_ENTRY})`]: {
      cursor: 'auto',
      userSelect: 'text',
      webkitUserSelect: 'text',
    },
  })
}

type Registration = {
  early?: boolean
  start?: (press: PressInfo) => void
  end?: (press: PressInfo & { cancelled: boolean }) => void
  long?: LongPress
}

type PressRole = 'early' | 'start' | 'end' | 'long'

type Subscriber = {
  role: PressRole
  read(): Registration
}

type PressParticipant = {
  subscriber: Subscriber
  registration: Registration
  active: boolean
  info?: PressInfo
}

type PressHost = {
  subscribers: Set<Subscriber>
  current: Subscriber[]
  pending?: Subscriber[]
  participants?: PressParticipant[]
  node?: HTMLElement
  controller: AbortController
  state: PressState
  event?: Event
  activationEvent?: Event
}

const pressHosts = new WeakMap<HTMLElement, PressHost>()
// The host's element function is shared by its mixin slots, whose abort signals are independent.
const pressOwners = new WeakMap<MixinHandle<HTMLElement>['element'], PressHost>()

// Like separate DOM listeners, one handler throwing must not stop the remaining handlers.
function notify(callback: () => void) {
  try {
    callback()
  } catch (error) {
    reportError(error)
  }
}

function endParticipant(participant: PressParticipant, info: PressInfo & { cancelled: boolean }) {
  if (!participant.active) return
  participant.active = false
  notify(() => participant.registration.end?.(info))
}

function commitHost(host: PressHost) {
  if (!host.pending) return
  let previous = host.current
  host.current = host.pending.filter((subscriber) => host.subscribers.has(subscriber))
  host.pending = undefined
  let participants = host.participants
  if (!participants) return

  // Mixin slots can be recreated or reused for a different callback when earlier descriptors
  // disappear. Match each role by its own order rather than its absolute mixin slot. Captured
  // callbacks and deadlines survive; newly added handlers wait for the next press.
  for (let participant of participants) {
    if (!participant.active) continue
    let role = participant.subscriber.role
    let index = previous
      .filter((subscriber) => subscriber.role === role)
      .indexOf(participant.subscriber)
    let replacement = host.current.filter((subscriber) => subscriber.role === role)[index]
    if (replacement) {
      participant.subscriber = replacement
    } else if (participant.info) {
      endParticipant(participant, { ...participant.info, cancelled: true })
    }
  }
}

function callbacksFor(host: PressHost): PressCallbacks {
  let participants: PressParticipant[] = host.current
    .filter((subscriber) => host.subscribers.has(subscriber) && subscriber.role !== 'early')
    .map((subscriber) => ({ subscriber, registration: subscriber.read(), active: false }))
  if (!participants.length) return { longPresses: [] }
  return {
    onPressStart(info) {
      host.participants = participants
      // Capture all end handlers before a start handler can remove another mixin.
      for (let participant of participants) {
        participant.active = true
        participant.info = info
      }
      for (let participant of participants) {
        if (participant.active) notify(() => participant.registration.start?.(info))
      }
    },
    onPressEnd(info) {
      if (host.participants === participants) host.participants = undefined
      for (let participant of participants) endParticipant(participant, info)
    },
    longPresses: participants.flatMap((participant) => {
      let long = participant.registration.long
      return long
        ? [
            {
              duration: long.duration,
              isActive: () => participant.active,
              handler(info: PressInfo) {
                if (participant.active) notify(() => long.handler(info))
              },
            },
          ]
        : []
    }),
  }
}

function activates(host: PressHost) {
  let registrations = host.current
    .filter((subscriber) => host.subscribers.has(subscriber))
    .map((subscriber) => subscriber.read())
  return (
    registrations.some((registration) => registration.early) &&
    !registrations.some((registration) => registration.long)
  )
}

function begin(event: PointerEvent | KeyboardEvent, host: HTMLElement) {
  let entry = pressHosts.get(host)
  if (entry && entry.event !== event) {
    entry.event = event
    trackPress(event, host, callbacksFor(entry), entry.state, entry.controller.signal)
  }
  return entry
}

// Each role keeps its own DOM listener position relative to other mixins. Start all registered
// feedback together before an early click, even if press() is the first mixin in the array.
function subscription<args extends unknown[]>(
  role: PressRole,
  read: (...args: [...args, ElementProps]) => Registration,
) {
  return createMixin<HTMLElement, args, ElementProps>((handle) => {
    let latest: Registration = {}
    let owner = pressOwners.get(handle.element)
    if (!owner) {
      owner = {
        subscribers: new Set(),
        current: [],
        controller: new AbortController(),
        state: {},
      }
      pressOwners.set(handle.element, owner)
    }
    let entry = owner
    let subscriber: Subscriber = { role, read: () => latest }
    entry.subscribers.add(subscriber)
    handle.signal.addEventListener('abort', () => {
      entry.subscribers.delete(subscriber)
      if (!entry.subscribers.size) {
        entry.controller.abort()
        pressOwners.delete(handle.element)
        if (entry.node && pressHosts.get(entry.node) === entry) pressHosts.delete(entry.node)
      }
    })
    handle.addEventListener('insert', ({ node }) => {
      if (!entry.node) {
        entry.node = node
        pressHosts.set(node, entry)
        trackHost(node, () => activates(entry), entry.controller.signal)
      }
      commitHost(entry)
    })
    handle.addEventListener('commit', () => commitHost(entry))
    return (...args) => {
      latest = read(...args)
      // All roles render before commit, including slots that have not been inserted yet.
      if (!entry.pending || entry.pending.includes(subscriber)) entry.pending = []
      entry.pending.push(subscriber)
      return [
        pressableCss(),
        on('pointerdown', (event) => {
          let entry = begin(event, event.currentTarget)
          if (
            latest.early &&
            entry &&
            entry.activationEvent !== event &&
            activates(entry) &&
            !entry.controller.signal.aborted
          ) {
            entry.activationEvent = event
            startPress(event, event.currentTarget, entry.state, entry.controller.signal)
          }
        }),
        on('keydown', (event) => {
          begin(event, event.currentTarget)
        }),
      ]
    }
  })
}

export const press = subscription<[]>('early', () => ({ early: true }))
export const onPressStart = subscription<[handler: (press: PressInfo) => void]>(
  'start',
  (handler) => ({ start: handler }),
)
export const onPressEnd = subscription<
  [handler: (press: PressInfo & { cancelled: boolean }) => void]
>('end', (handler) => ({ end: handler }))
export const onLongPress = subscription<
  [handler: (press: PressInfo) => void, options?: LongPressOptions]
>('long', (handler, options = {}) => ({
  long: { handler, duration: options.duration ?? LONG_PRESS_DURATION },
}))
