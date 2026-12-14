import { on } from '@remix-run/component'
import type { Dispatched } from '@remix-run/component'

/** A two-dimensional position, offset or velocity. */
export interface DragPoint {
  /** Horizontal component, in pixels or pixels per second for velocity. */
  x: number
  /** Vertical component, in pixels or pixels per second for velocity. */
  y: number
}

const DRAG_START_EVENT = 'rmx:drag-start' as const
const DRAG_EVENT = 'rmx:drag' as const
const DRAG_END_EVENT = 'rmx:drag-end' as const

declare global {
  interface HTMLElementEventMap {
    [DRAG_START_EVENT]: DragStartEvent
    [DRAG_EVENT]: DragEvent
    [DRAG_END_EVENT]: DragEndEvent
  }
  interface DocumentEventMap {
    [DRAG_START_EVENT]: DragStartEvent
    [DRAG_EVENT]: DragEvent
    [DRAG_END_EVENT]: DragEndEvent
  }
  interface WindowEventMap {
    [DRAG_START_EVENT]: DragStartEvent
    [DRAG_EVENT]: DragEvent
    [DRAG_END_EVENT]: DragEndEvent
  }
}

/** Pointer measurements for one recognized drag, independent of the element's visual movement. */
interface DragInfo {
  /** Pointer position in client pixels. */
  readonly point: Readonly<DragPoint>
  /** Pointer displacement since pointer-down, in client pixels, before constraints or elasticity. */
  readonly offset: Readonly<DragPoint>
  /** Movement since the previous pointer sample, in client pixels. */
  readonly delta: Readonly<DragPoint>
  /** Pointer velocity in client pixels per second. */
  readonly velocity: Readonly<DragPoint>
  /** The configured or direction-locked axis, or undefined when both axes are active. */
  readonly axis: 'x' | 'y' | undefined
}

class DragGestureEvent<source extends Event | undefined> extends Event implements DragInfo {
  readonly point: Readonly<DragPoint>
  readonly delta: Readonly<DragPoint>
  readonly offset: Readonly<DragPoint>
  readonly velocity: Readonly<DragPoint>
  readonly axis: 'x' | 'y' | undefined
  readonly sourceEvent: source

  constructor(type: string, info: DragInfo, sourceEvent: source, cancelable = false) {
    super(type, { bubbles: true, cancelable })
    this.point = { ...info.point }
    this.delta = { ...info.delta }
    this.offset = { ...info.offset }
    this.velocity = { ...info.velocity }
    this.axis = info.axis
    this.sourceEvent = sourceEvent
  }
}

/** The first recognized drag movement. Measurements include movement since pointer-down. */
export class DragStartEvent extends DragGestureEvent<PointerEvent> {
  /**
   * Creates a bubbling drag-start notification.
   * @param info Pointer measurements when the gesture is recognized.
   * @param sourceEvent The pointer movement that started dragging.
   */
  constructor(info: DragInfo, sourceEvent: PointerEvent) {
    super(DRAG_START_EVENT, info, sourceEvent)
  }
}

/** Pointer movement during a recognized drag. */
export class DragEvent extends DragGestureEvent<PointerEvent> {
  /**
   * Creates a bubbling drag-movement notification.
   * @param info Pointer measurements for this movement.
   * @param sourceEvent The original pointer movement.
   */
  constructor(info: DragInfo, sourceEvent: PointerEvent) {
    super(DRAG_EVENT, info, sourceEvent)
  }
}

/** Drag completion, before settling. Prevent default on a normal end to retain position. */
export class DragEndEvent extends DragGestureEvent<Event | undefined> {
  /** Whether the gesture ended without a normal release. Cancellation cannot be prevented. */
  readonly cancelled: boolean

  /**
   * Creates a bubbling drag-end event with an independent default action.
   * @param info Final pointer measurements.
   * @param options Cancellation state and the original input event, when available.
   */
  constructor(info: DragInfo, options: { cancelled?: boolean; sourceEvent?: Event } = {}) {
    super(DRAG_END_EVENT, info, options.sourceEvent, !options.cancelled)
    this.cancelled = options.cancelled ?? false
  }
}

type DragEventHandler<event extends Event, target extends HTMLElement> = (
  event: Dispatched<event, target>,
  signal: AbortSignal,
) => void | Promise<void>

/**
 * Listens for recognized drags starting on this element or a descendant.
 * @param handler Handles the bubbling drag-start event and handler cancellation signal.
 * @param captureBoolean Whether to listen during capture (default: false).
 * @returns An event-listener mixin.
 */
export function onDragStart<target extends HTMLElement>(
  handler: DragEventHandler<DragStartEvent, target>,
  captureBoolean?: boolean,
): ReturnType<typeof on<target, typeof DRAG_START_EVENT>> {
  return on(DRAG_START_EVENT, handler, captureBoolean)
}

/**
 * Listens for pointer movement during drags on this element or a descendant.
 * @param handler Handles the bubbling drag event and handler cancellation signal.
 * @param captureBoolean Whether to listen during capture (default: false).
 * @returns An event-listener mixin.
 */
export function onDrag<target extends HTMLElement>(
  handler: DragEventHandler<DragEvent, target>,
  captureBoolean?: boolean,
): ReturnType<typeof on<target, typeof DRAG_EVENT>> {
  return on(DRAG_EVENT, handler, captureBoolean)
}

/**
 * Listens for drags ending before settling. Prevent default synchronously to retain position.
 * @param handler Handles the bubbling drag-end event and handler cancellation signal.
 * @param captureBoolean Whether to listen during capture (default: false).
 * @returns An event-listener mixin.
 */
export function onDragEnd<target extends HTMLElement>(
  handler: DragEventHandler<DragEndEvent, target>,
  captureBoolean?: boolean,
): ReturnType<typeof on<target, typeof DRAG_END_EVENT>> {
  return on(DRAG_END_EVENT, handler, captureBoolean)
}
