import { createMixin, on } from '@remix-run/component'
import type { Dispatched, ElementProps } from '@remix-run/component'

import { DISABLED, isPlainPress, isOtherLabelContent } from './lib/interaction.ts'

const PRESS_START_EVENT = 'rmx:press-start' as const
const PRESS_END_EVENT = 'rmx:press-end' as const
const LONG_PRESS_EVENT = 'rmx:long-press' as const
const LONG_PRESS_DURATION = 500

declare global {
  interface HTMLElementEventMap {
    [PRESS_START_EVENT]: PressStartEvent
    [PRESS_END_EVENT]: PressEndEvent
    [LONG_PRESS_EVENT]: LongPressEvent
  }
}

interface PressInfo {
  clientX: number
  clientY: number
  pointerType: string
}

class PressEvent extends Event implements PressInfo {
  /** Horizontal viewport coordinate in CSS pixels. Keyboard presses use the host's center. */
  readonly clientX: number
  /** Vertical viewport coordinate in CSS pixels. Keyboard presses use the host's center. */
  readonly clientY: number
  /** `'mouse'`, `'pen'`, `'touch'`, or `'keyboard'`. */
  readonly pointerType: string

  constructor(type: string, info: PressInfo) {
    super(type, { bubbles: true })
    this.clientX = info.clientX
    this.clientY = info.clientY
    this.pointerType = info.pointerType
  }
}

/** A bubbling `rmx:press-start` event emitted when a press begins. */
export class PressStartEvent extends PressEvent {
  /**
   * Creates an `rmx:press-start` event.
   * @param info Pointer coordinates and input type.
   */
  constructor(info: PressInfo) {
    super(PRESS_START_EVENT, info)
  }
}

/** A bubbling `rmx:press-end` event emitted when a press is released or cancelled. */
export class PressEndEvent extends PressEvent {
  /** Whether the press was cancelled or a completed hold consumed its release click. */
  readonly cancelled: boolean

  /**
   * Creates an `rmx:press-end` event.
   * @param info Pointer coordinates, input type and cancellation state.
   */
  constructor(info: PressInfo & { cancelled: boolean }) {
    super(PRESS_END_EVENT, info)
    this.cancelled = info.cancelled
  }
}

/** A bubbling `rmx:long-press` event emitted when a hold reaches a configured duration. */
export class LongPressEvent extends PressEvent {
  /** The configured hold threshold in milliseconds. */
  readonly duration: number

  /**
   * Creates an `rmx:long-press` event.
   * @param info Pointer coordinates, input type and configured hold duration.
   */
  constructor(info: PressInfo & { duration: number }) {
    super(LONG_PRESS_EVENT, info)
    this.duration = info.duration
  }
}

type LongPress = { duration: number; isActive(): boolean }
type PressState = { tracking?: boolean; cancel?(): void }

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
// at keydown (and again at every auto-repeat). Only a host with `longPress()` defers it, since
// only a long press can't be taken back; only elements that the browser clicks on Enter have
// anything to defer (not checkboxes, radios or text fields, whose Enter submits the form
// implicitly); and Enter with a modifier key (Ctrl-Enter on a link) belongs to the browser.
function defersEnter(event: KeyboardEvent, host: HTMLElement, longPresses: LongPress[]) {
  return (
    event.key === 'Enter' &&
    event.target === host &&
    longPresses.length > 0 &&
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

// Emits `rmx:press-start` and `rmx:press-end` without changing mouse click timing.
// Long press defers Enter activation on native controls until release so a hold can consume it.
function trackPress(
  event: PointerEvent | KeyboardEvent,
  host: HTMLElement,
  longPresses: LongPress[],
  state: PressState,
  lifetime: AbortSignal,
) {
  if (isOtherLabelContent(host, event.target)) return
  let deferred = 'key' in event && defersEnter(event, host, longPresses)
  // Auto-repeat would click the host again and again, and a press that ended early (Escape) must
  // still not activate natively while the key is held.
  if ('key' in event && deferred && event.repeat) event.preventDefault()
  if (state.tracking) return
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

  let info: PressInfo
  if ('key' in event) {
    let rect = host.getBoundingClientRect()
    info = {
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      pointerType: 'keyboard',
    }
  } else {
    info = { clientX: event.clientX, clientY: event.clientY, pointerType: event.pointerType }
  }

  let doc = host.ownerDocument
  let session = new AbortController()
  let signal = AbortSignal.any([lifetime, session.signal])
  let ended = false
  let consumed = false
  let timers: number[] = []

  // A press ends once, but its release can still follow: the click that trails a consumed or
  // cancelled press is cancelled when it does.
  function finish(cancelled: boolean, at: { clientX: number; clientY: number } = info) {
    if (ended) return
    ended = true
    timers.forEach(clearTimeout)
    host.dispatchEvent(new PressEndEvent({ ...info, ...at, cancelled }))
  }

  function release(inside: boolean, at?: { clientX: number; clientY: number }) {
    session.abort()
    state.tracking = false
    state.cancel = undefined
    if (consumed && !lifetime.aborted) {
      let guard = new AbortController()
      // WebKit can collect a temporary combined signal and leave its click listener attached.
      blockClick(host, guard.signal)
      lifetime.addEventListener('abort', () => guard.abort(), {
        once: true,
        signal: guard.signal,
      })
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
  state.cancel = () => {
    cancel()
    release(false)
  }
  signal.addEventListener('abort', () => timers.forEach(clearTimeout))
  lifetime.addEventListener(
    'abort',
    () => {
      state.tracking = false
      state.cancel = undefined
      finish(true)
    },
    { once: true, signal: session.signal },
  )
  host.dispatchEvent(new PressStartEvent(info))
  if (signal.aborted) return

  for (let { duration, isActive } of longPresses) {
    timers.push(
      window.setTimeout(() => {
        if (!isActive()) return
        consumed = true
        host.dispatchEvent(new LongPressEvent({ ...info, duration }))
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

type Registration = { duration?: number }
type PressHost = {
  registrations: Set<Registration>
  pending?: Registration[]
  durations: Map<number, LongPress>
  controller: AbortController
  state: PressState
  node?: HTMLElement
}

const pressHosts = new WeakMap<HTMLElement, PressHost>()
const pressOwners = new Map<string, PressHost>()
const pressInputs = new WeakSet<Event>()

function commitHost(host: PressHost) {
  if (!host.pending) return
  let current = host.pending.filter((registration) => host.registrations.has(registration))
  host.pending = undefined
  let durations = new Set(
    current.flatMap(({ duration }) => (duration === undefined ? [] : [duration])),
  )
  for (let duration of host.durations.keys()) {
    if (!durations.has(duration)) host.durations.delete(duration)
  }
  for (let duration of durations) {
    if (host.durations.has(duration)) continue
    // A removed and re-added threshold must wait for the next press.
    let hold: LongPress = { duration, isActive: () => host.durations.get(duration) === hold }
    host.durations.set(duration, hold)
  }
}

function begin(event: PointerEvent | KeyboardEvent, node: HTMLElement) {
  if (pressInputs.has(event)) return
  let owner = event
    .composedPath()
    .find((target) => target instanceof HTMLElement && pressHosts.has(target))
  if (owner !== node) return
  let host = pressHosts.get(node)
  if (!host) return
  pressInputs.add(event)
  trackPress(event, node, [...host.durations.values()], host.state, host.controller.signal)
}

function detection<args extends unknown[]>(
  read: (...args: [...args, ElementProps]) => Registration,
) {
  return createMixin<HTMLElement, args, ElementProps>(
    (handle) => {
      let owner = pressOwners.get(handle.id)
      if (!owner) {
        owner = {
          registrations: new Set(),
          durations: new Map(),
          controller: new AbortController(),
          state: {},
        }
        pressOwners.set(handle.id, owner)
      }
      let host = owner
      let registration: Registration = {}
      host.registrations.add(registration)
      handle.signal.addEventListener('abort', () => {
        host.registrations.delete(registration)
        if (!host.registrations.size) {
          host.controller.abort()
          pressOwners.delete(handle.id)
          if (host.node && pressHosts.get(host.node) === host) pressHosts.delete(host.node)
        }
      })
      handle.addEventListener('insert', ({ node }) => {
        if (!host.node) {
          host.node = node
          pressHosts.set(node, host)
        }
        commitHost(host)
      })
      handle.addEventListener('commit', () => commitHost(host))
      // End the press while the host's DOM event listeners are still attached.
      handle.addEventListener('beforeRemove', () => host.state.cancel?.())
      return (...args) => {
        registration.duration = read(...args).duration
        if (!host.pending || host.pending.includes(registration)) host.pending = []
        host.pending.push(registration)
        return [
          on('pointerdown', (event) => begin(event, event.currentTarget)),
          on('keydown', (event) => begin(event, event.currentTarget)),
        ]
      }
    },
    { ssr: false },
  )
}

/**
 * Emits `rmx:press-start` and `rmx:press-end` for pointer and Enter/Space presses.
 * Disabled hosts and modified presses are ignored. Click timing is unchanged.
 */
export const press = detection<[]>(() => ({}))

/**
 * Emits `rmx:press-start` and `rmx:press-end` for pointer and Enter/Space presses.
 * Also emits `rmx:long-press` when a hold reaches the configured duration.
 * Completed holds consume the release click. Native Enter clicks are deferred to release.
 * Removing a duration cancels its pending hold. New durations apply to the next press.
 *
 * @param duration Milliseconds to hold before emitting `rmx:long-press` (500 by default).
 */
export const longPress = detection<[duration?: number]>((duration) => ({
  duration: typeof duration === 'number' ? duration : LONG_PRESS_DURATION,
}))

/**
 * Listens for bubbling `rmx:press-start` events on the host or its descendants.
 * @param handler The event listener.
 * @param captureBoolean Whether to listen during capture.
 * @returns An event-listener mixin. Add `press()` or `longPress()` to enable detection.
 */
export function onPressStart<target extends HTMLElement>(
  handler: (
    event: Dispatched<PressStartEvent, target>,
    signal: AbortSignal,
  ) => void | Promise<void>,
  captureBoolean?: boolean,
): ReturnType<typeof on<target, typeof PRESS_START_EVENT>> {
  return on(PRESS_START_EVENT, handler, captureBoolean)
}

/**
 * Listens for bubbling `rmx:press-end` events on the host or its descendants.
 * @param handler The event listener.
 * @param captureBoolean Whether to listen during capture.
 * @returns An event-listener mixin. Add `press()` or `longPress()` to enable detection.
 */
export function onPressEnd<target extends HTMLElement>(
  handler: (event: Dispatched<PressEndEvent, target>, signal: AbortSignal) => void | Promise<void>,
  captureBoolean?: boolean,
): ReturnType<typeof on<target, typeof PRESS_END_EVENT>> {
  return on(PRESS_END_EVENT, handler, captureBoolean)
}

/**
 * Listens for bubbling `rmx:long-press` events on the host or its descendants.
 * @param handler The event listener. Inspect `event.duration` to distinguish hold thresholds.
 * @param captureBoolean Whether to listen during capture.
 * @returns An event-listener mixin. Add `longPress()` to enable hold detection.
 */
export function onLongPress<target extends HTMLElement>(
  handler: (event: Dispatched<LongPressEvent, target>, signal: AbortSignal) => void | Promise<void>,
  captureBoolean?: boolean,
): ReturnType<typeof on<target, typeof LONG_PRESS_EVENT>> {
  return on(LONG_PRESS_EVENT, handler, captureBoolean)
}
