import { createMixin, css, on } from '@remix-run/component'
import type { ElementProps, MixinDescriptor } from '@remix-run/component'
import { DragStartEvent, DragEvent, DragEndEvent } from './drag-events.ts'
import type { DragPoint } from './drag-events.ts'
import { retainAnimationHost } from './animation-host.ts'
import {
  onLayoutRebase,
  measureTransformSpace,
  measureUntransformed,
} from './layout-measurement.ts'

function measureCoordinateSpace(node: HTMLElement, includeSelf = false) {
  let space = measureTransformSpace(node, includeSelf)
  let [a, b, c, d] = space.basis
  let box = includeSelf ? node.getBoundingClientRect() : measureUntransformed(node, space.ancestor)
  // Bounding rects report an axis-aligned envelope. Recover the transformed
  // top-left corner before converting points back into local coordinates.
  return {
    ...space,
    origin: {
      x: box.left - Math.min(0, a * node.offsetWidth) - Math.min(0, c * node.offsetHeight),
      y: box.top - Math.min(0, b * node.offsetWidth) - Math.min(0, d * node.offsetHeight),
    },
  }
}

function sameCoordinateSpace(
  left: ReturnType<typeof measureCoordinateSpace>,
  right: ReturnType<typeof measureCoordinateSpace>,
) {
  return (
    Math.abs(left.origin.x - right.origin.x) < 0.01 &&
    Math.abs(left.origin.y - right.origin.y) < 0.01 &&
    left.basis.every((value, index) => Math.abs(value - right.basis[index]) < 0.00001)
  )
}

/** Allowed drag offsets in the element's local coordinate space. Omitted edges are unbounded. */
interface DragBounds {
  /** Minimum horizontal offset in pixels. */
  left?: number
  /** Maximum horizontal offset in pixels. */
  right?: number
  /** Minimum vertical offset in pixels. */
  top?: number
  /** Maximum vertical offset in pixels. */
  bottom?: number
}

/** Linear overshoot factor per edge, from 0 to 1. */
interface DragElasticity {
  /** Overshoot factor past the left edge, from 0 to 1 (default: 0.2). */
  left?: number
  /** Overshoot factor past the right edge, from 0 to 1 (default: 0.2). */
  right?: number
  /** Overshoot factor past the top edge, from 0 to 1 (default: 0.2). */
  top?: number
  /** Overshoot factor past the bottom edge, from 0 to 1 (default: 0.2). */
  bottom?: number
}

/** Pointer dragging, constraints and release behavior for one element. */
export interface DragOptions {
  /** Restrict movement to one axis. Both axes are enabled when omitted. */
  axis?: 'x' | 'y'
  /** Let the initial gesture choose an axis (default: false). */
  directionLock?: boolean
  /**
   * Translation bounds in local pixels, or a resolver returning a containing HTMLElement or bounds.
   * Element bounds track resizing. Larger content can pan within the containing element.
   * Omitted edges or an undefined resolver result leave movement unbounded.
   */
  constraints?: DragBounds | (() => HTMLElement | DragBounds | undefined)
  /** Linear overshoot factor from 0 to 1, optionally per edge (default: 0.2). Zero prevents boundary bounce on release too. */
  elasticity?: number | DragElasticity
  /** Continue with release velocity (default: true). */
  momentum?: boolean
  /** Spring back to the origin, within the constraints (default: false). */
  snapToOrigin?: boolean
  /** Stiffness of the origin-return and boundary-return spring (default: 158). */
  stiffness?: number
  /**
   * Damping ratio of the return spring. Below 1 allows oscillation, 1 is critical damping,
   * and above 1 is overdamped. Zero removes damping (default: 1).
   */
  dampingRatio?: number
  /**
   * Exponential momentum decay rate per second. Higher values slow movement faster and shorten travel.
   * Must be finite and positive. Invalid values use the default (default: 2).
   */
  friction?: number
  /** Adjust the projected destination in local pixels, before applying constraints. */
  modifyTarget?: (target: number, axis: 'x' | 'y') => number
}

const activePointers = new WeakMap<Window, Map<number, symbol>>()
const VELOCITY_WINDOW = 80
const INTERACTIVE_DESCENDANT =
  'button, a, input, textarea, select, label, summary, [contenteditable]:not([contenteditable="false"]), [data-drag-ignore]'

function isIgnoredDescendant(host: HTMLElement | undefined, target: EventTarget | null) {
  if (!(target instanceof Element) || !host) return false
  let control = target.closest(INTERACTIVE_DESCENDANT)
  return Boolean(control && control !== host && host.contains(control))
}

function suppressNextClick(node: HTMLElement, window: Window, trusted: boolean) {
  let abort = new AbortController()
  let timer = window.setTimeout(() => abort.abort(), 0)
  function cleanup() {
    window.clearTimeout(timer)
    abort.abort()
  }
  window.addEventListener(
    'click',
    (clickEvent) => {
      if (clickEvent.isTrusted !== trusted) return
      if (!(clickEvent.target instanceof Node) || !node.contains(clickEvent.target)) return
      if (isIgnoredDescendant(node, clickEvent.target)) return
      clickEvent.preventDefault()
      clickEvent.stopImmediatePropagation()
      cleanup()
    },
    { capture: true, signal: abort.signal },
  )
}

type AnimationRegistration = ReturnType<typeof retainAnimationHost>
type PositionClaim = NonNullable<ReturnType<AnimationRegistration['claim']>>
interface SpringSettings {
  stiffness?: number
  dampingRatio?: number
}

export function springStep(
  position: number,
  velocity: number,
  target: number,
  dt: number,
  settings: SpringSettings,
): { position: number; velocity: number } {
  let stiffness = settings.stiffness ?? 158
  if (!Number.isFinite(stiffness) || stiffness <= 0) stiffness = 158
  let dampingRatio = settings.dampingRatio ?? 1
  if (!Number.isFinite(dampingRatio) || dampingRatio < 0) dampingRatio = 1
  let damping = 2 * dampingRatio * Math.sqrt(stiffness)
  velocity += (-stiffness * (position - target) - damping * velocity) * dt
  return { position: position + velocity * dt, velocity }
}

// Integrate in small steps so a dropped frame does not destabilize the spring.
function frames(update: (dt: number) => boolean) {
  let previous = performance.now()
  let frame = requestAnimationFrame(tick)
  function tick(now: number) {
    let remaining = Math.min((now - previous) / 1000, 0.064)
    previous = now
    let active = true
    while (remaining > 0 && active) {
      let dt = Math.min(remaining, 1 / 240)
      active = update(dt)
      remaining -= dt
    }
    if (active) frame = requestAnimationFrame(tick)
  }
  return {
    stop() {
      cancelAnimationFrame(frame)
    },
    pause() {
      cancelAnimationFrame(frame)
    },
    resume() {
      previous = performance.now()
      frame = requestAnimationFrame(tick)
    },
  }
}

const dragMixin = createMixin<HTMLElement, [options: DragOptions], ElementProps>((handle) => {
  let options: DragOptions = {}
  let host: HTMLElement | undefined
  let session: AbortController | undefined
  let cancelSession: (() => void) | undefined
  let registration: AnimationRegistration | undefined
  let xClaim: PositionClaim | undefined
  let yClaim: PositionClaim | undefined
  let x = 0
  let y = 0

  function write() {
    xClaim?.set(x)
    yClaim?.set(y)
  }

  function interrupt() {
    registration?.stop()
    xClaim = undefined
    yClaim = undefined
    x = registration?.read('x') ?? 0
    y = registration?.read('y') ?? 0
  }
  function bounds(space?: ReturnType<typeof measureCoordinateSpace>): DragBounds {
    if (typeof options.constraints !== 'function') return { ...options.constraints }
    let container = options.constraints()
    if (!container || !host) return {}
    if (!(container instanceof HTMLElement)) return { ...container }
    space ??= measureCoordinateSpace(host)
    let outer = measureCoordinateSpace(container, true)
    let minimum = space.toLocal({
      x: outer.origin.x - space.origin.x,
      y: outer.origin.y - space.origin.y,
    })
    let inset = space.toLocal(outer.toClient({ x: container.clientLeft, y: container.clientTop }))
    let size = space.toLocal(
      outer.toClient({ x: container.clientWidth, y: container.clientHeight }),
    )
    let left = minimum.x + inset.x
    let top = minimum.y + inset.y
    let right = left + size.x - host.offsetWidth
    let bottom = top + size.y - host.offsetHeight
    return {
      left: Math.min(left, right),
      right: Math.max(left, right),
      top: Math.min(top, bottom),
      bottom: Math.max(top, bottom),
    }
  }

  let resizeObserver: ResizeObserver | undefined
  let observedContainer: HTMLElement | undefined
  let measuredLimits: DragBounds | undefined

  function observeConstraints() {
    let container = typeof options.constraints === 'function' ? options.constraints() : undefined
    if (!(container instanceof HTMLElement)) container = undefined
    if (container === observedContainer) return
    resizeObserver?.disconnect()
    observedContainer = container
    measuredLimits = container ? bounds() : undefined
    if (!container || !host) return
    resizeObserver = new ResizeObserver(() => {
      let previous = measuredLimits
      let next = bounds()
      measuredLimits = next
      if (!previous || session || !registration || options.snapToOrigin) return
      if (
        (['left', 'right', 'top', 'bottom'] as const).every((edge) => previous[edge] === next[edge])
      )
        return
      for (let axis of ['x', 'y'] as const) {
        if (options.axis && options.axis !== axis) continue
        let min: keyof DragBounds = axis === 'x' ? 'left' : 'top'
        let max: keyof DragBounds = axis === 'x' ? 'right' : 'bottom'
        let oldMin = previous[min]
        let oldMax = previous[max]
        let newMin = next[min]
        let newMax = next[max]
        if (
          oldMin === undefined ||
          oldMax === undefined ||
          newMin === undefined ||
          newMax === undefined
        )
          continue
        if (registration.isOwnedByOther(axis)) continue
        let current = registration.read(axis)
        if (current === 0 && newMin <= 0 && newMax >= 0) continue
        let claim = registration.claim(axis, 'animation')
        if (!claim) continue
        let progress =
          oldMax === oldMin ? 0.5 : Math.max(0, Math.min(1, (current - oldMin) / (oldMax - oldMin)))
        claim.set(newMin + progress * (newMax - newMin))
        claim.release()
      }
      x = registration.read('x')
      y = registration.read('y')
    })
    resizeObserver.observe(container)
    resizeObserver.observe(host)
  }
  function elasticity(edge: keyof DragBounds) {
    let value = options.elasticity ?? 0.2
    return typeof value === 'number' ? value : (value[edge] ?? 0.2)
  }

  function settle(velocity: DragPoint, cancelled: boolean, limits: DragBounds, axis?: 'x' | 'y') {
    interrupt()
    if (!registration) return
    let settings = options
    function destination(value: number, min?: number, max?: number) {
      return Math.max(min ?? -Infinity, Math.min(max ?? Infinity, value))
    }
    function releaseAxis(name: 'x' | 'y', min?: number, max?: number) {
      if (!registration) return
      let claim = registration.claim(name, 'animation')
      if (!claim) return
      let position = claim.read()
      let speed = options.momentum === false || cancelled ? 0 : velocity[name]
      let hardMin = elasticity(name === 'x' ? 'left' : 'top') === 0
      let hardMax = elasticity(name === 'x' ? 'right' : 'bottom') === 0
      let friction = settings.friction ?? 2
      if (!Number.isFinite(friction) || friction <= 0) friction = 2
      let decayTime = 1 / friction
      let projected = position + speed * decayTime
      let inertiaTarget =
        options.snapToOrigin || cancelled
          ? projected
          : (settings.modifyTarget?.(projected, name) ?? projected)
      // Adjust the inertia curve itself, rather than springing to a snap point.
      if (!options.snapToOrigin && !cancelled && destination(position, min, max) === position)
        speed = (inertiaTarget - position) / decayTime
      let target = options.snapToOrigin
        ? destination(0, min, max)
        : cancelled || destination(position, min, max) !== position
          ? destination(position, min, max)
          : undefined
      // Keep this query local so drag doesn't load the standalone preference helper.
      if (
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        claim.set(target ?? destination(settings.modifyTarget ? inertiaTarget : position, min, max))
        claim.release()
        return
      }
      let complete: (() => void) | undefined
      let finished = new Promise<void>((resolve) => {
        complete = resolve
      })
      let playback = frames((dt) => {
        if (target === undefined && destination(position, min, max) !== position)
          target = destination(position, min, max)
        let decay = Math.exp(-dt / decayTime)
        let next =
          target === undefined
            ? {
                position: inertiaTarget - (inertiaTarget - position) * decay,
                velocity: speed * decay,
              }
            : springStep(position, speed, target, dt, options)
        if (hardMin && min !== undefined && next.position < min) {
          next.position = min
          next.velocity = Math.max(0, next.velocity)
          target = min
        }
        if (hardMax && max !== undefined && next.position > max) {
          next.position = max
          next.velocity = Math.min(0, next.velocity)
          target = max
        }
        let active =
          Math.abs(next.velocity) + Math.abs(next.position - (target ?? inertiaTarget)) > 0.1
        position = active ? next.position : destination(target ?? inertiaTarget, min, max)
        speed = active ? next.velocity : 0
        claim.set(position)
        if (!active) complete?.()
        return active
      })
      claim.start({
        sample() {
          return position
        },
        stop() {
          playback.stop()
          complete?.()
        },
        pause: playback.pause,
        resume: playback.resume,
        finished,
      })
    }
    if (axis !== 'y') releaseAxis('x', limits.left, limits.right)
    if (axis !== 'x') releaseAxis('y', limits.top, limits.bottom)
  }

  function start(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0 || session || !host) return
    let node = host
    registration?.pause()
    function takePosition(allowed?: 'x' | 'y') {
      for (let name of ['x', 'y'] as const) {
        if (allowed === (name === 'x' ? 'y' : 'x')) continue
        let projection = registration?.claim(name === 'x' ? 'layoutX' : 'layoutY', 'animation')
        let shift = projection?.read() ?? 0
        projection?.set(0)
        projection?.release()
        if (shift) {
          let claim = registration?.claim(name, 'animation')
          claim?.set(claim.read() + shift)
          claim?.release()
        }
      }
      xClaim =
        allowed === 'y' ? undefined : registration?.claim('x', 'gesture', () => cancelSession?.())
      yClaim =
        allowed === 'x' ? undefined : registration?.claim('y', 'gesture', () => cancelSession?.())
      x = registration?.read('x') ?? 0
      y = registration?.read('y') ?? 0
    }
    x = registration?.read('x') ?? 0
    y = registration?.read('y') ?? 0
    let initial = { x: event.clientX, y: event.clientY, offset: { x: x, y: y } }
    let axis = options.axis
    let offset = { ...initial.offset }
    let velocity = { x: 0, y: 0 }
    let visualVelocity = { x: 0, y: 0 }
    let previous = { x: event.clientX, y: event.clientY, time: event.timeStamp }
    let initialSample = { ...previous, position: { x: x, y: y } }
    let history = [initialSample]
    function velocitySample(time: number) {
      while (history.length > 1 && history[1].time < time - VELOCITY_WINDOW) history.shift()
      let sample = history[0]
      // A hold before movement must not dilute a flick once recent movement samples exist.
      if (
        sample === initialSample &&
        history.length > 1 &&
        time - sample.time > VELOCITY_WINDOW * 2
      )
        sample = history[1]
      return sample
    }
    let space = measureCoordinateSpace(node)
    let pointer = { x: event.clientX, y: event.clientY }
    let grabbed = space.toLocal({ x: pointer.x - space.origin.x, y: pointer.y - space.origin.y })
    grabbed.x -= x
    grabbed.y -= y
    let limits = bounds(space)
    let dragging = false
    let controller = new AbortController()
    let window = node.ownerDocument.defaultView
    if (!window) return
    let owners = activePointers.get(window)
    if (!owners) activePointers.set(window, (owners = new Map()))
    let pointerOwners = owners
    let owner = Symbol('drag gesture')
    let stream = beginPointerSession(event, window)
    session = controller

    function rebase(dx: number, dy: number) {
      if (axis !== 'y' && xClaim) {
        initial.offset.x += dx
        offset.x += dx
        x += dx
        xClaim.set(x)
        for (let sample of history) sample.position.x += dx
      }
      if (axis !== 'x' && yClaim) {
        initial.offset.y += dy
        offset.y += dy
        y += dy
        yClaim.set(y)
        for (let sample of history) sample.position.y += dy
      }
      return { x: axis === 'y' ? dx : 0, y: axis === 'x' ? dy : 0 }
    }
    let removeRebase =
      registration &&
      onLayoutRebase(registration.host, (dx, dy) => {
        let remaining = rebase(dx, dy)
        if (axis !== 'y' && xClaim) {
          if (limits.left !== undefined) limits.left += dx
          if (limits.right !== undefined) limits.right += dx
        }
        if (axis !== 'x' && yClaim) {
          if (limits.top !== undefined) limits.top += dy
          if (limits.bottom !== undefined) limits.bottom += dy
        }
        return remaining
      })
    function rawPosition() {
      let point = space.toLocal({ x: pointer.x - space.origin.x, y: pointer.y - space.origin.y })
      return { x: point.x - grabbed.x, y: point.y - grabbed.y }
    }
    function refreshSpace() {
      let next = measureCoordinateSpace(node)
      if (typeof options.constraints === 'function') limits = bounds(next)
      if (sameCoordinateSpace(space, next)) return
      space = next
      let nextOffset = rawPosition()
      rebase(nextOffset.x - offset.x, nextOffset.y - offset.y)
    }
    let geometryFrame = 0
    function watchGeometry() {
      if (controller.signal.aborted) return
      if (dragging && node.isConnected) refreshSpace()
      geometryFrame = requestAnimationFrame(watchGeometry)
    }
    function release(cancelled: boolean, sourceEvent?: Event, settling = true) {
      let time = sourceEvent?.timeStamp ?? performance.now()
      if (dragging && node.isConnected) refreshSpace()
      if (pointerOwners.get(event.pointerId) === owner) pointerOwners.delete(event.pointerId)
      cancelAnimationFrame(geometryFrame)
      removeRebase?.()
      controller.abort()
      stream.dispose()
      session = undefined
      cancelSession = undefined
      node.removeAttribute('data-dragging')
      node.removeAttribute('data-drag-axis')
      xClaim?.release()
      yClaim?.release()
      xClaim = undefined
      yClaim = undefined
      if (!dragging) {
        if (settling) registration?.resume()
        return
      }
      if (!cancelled && window) suppressNextClick(node, window, sourceEvent?.isTrusted ?? false)
      if (time - previous.time > 100) {
        velocity = { x: 0, y: 0 }
        visualVelocity = { x: 0, y: 0 }
      }
      let point =
        !cancelled && sourceEvent instanceof PointerEvent && sourceEvent.type === 'pointerup'
          ? { x: sourceEvent.clientX, y: sourceEvent.clientY }
          : pointer
      let delta = { x: point.x - previous.x, y: point.y - previous.y }
      if (delta.x || delta.y) {
        let sample = velocitySample(time)
        let seconds = Math.max((time - sample.time) / 1000, 0.001)
        velocity = { x: (point.x - sample.x) / seconds, y: (point.y - sample.y) / seconds }
      }
      let endEvent = new DragEndEvent(
        {
          point,
          delta,
          offset: { x: point.x - initial.x, y: point.y - initial.y },
          velocity,
          axis,
        },
        { cancelled, sourceEvent },
      )
      node.dispatchEvent(endEvent)
      if (settling && (cancelled || !endEvent.defaultPrevented))
        settle(visualVelocity, cancelled, limits, axis)
    }
    cancelSession = () => release(true, undefined, false)
    function movePointer(move: PointerEvent) {
      if (move.pointerId !== event.pointerId) return
      let clientDx = move.clientX - initial.x
      let clientDy = move.clientY - initial.y
      let justStarted = false
      if (!dragging) {
        if (Math.abs(clientDx) < 4 && Math.abs(clientDy) < 4) return
        refreshSpace()
        pointer = { x: move.clientX, y: move.clientY }
        let delta = space.toLocal({ x: clientDx, y: clientDy })
        let dx = delta.x
        let dy = delta.y
        if (
          (axis === 'x' && Math.abs(dy) > Math.abs(dx)) ||
          (axis === 'y' && Math.abs(dx) > Math.abs(dy))
        ) {
          release(true)
          return
        }
        if (pointerOwners.has(event.pointerId)) {
          release(true)
          return
        }
        pointerOwners.set(event.pointerId, owner)
        if (options.directionLock && !axis) axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y'
        let before = { x, y }
        interrupt()
        takePosition(axis)
        grabbed.x -= x - before.x
        grabbed.y -= y - before.y
        initial.offset = { x, y }
        offset = { x, y }
        dragging = true
        justStarted = true
        stream.capture(node)
        node.setAttribute('data-dragging', '')
        if (axis) node.setAttribute('data-drag-axis', axis)
        geometryFrame = requestAnimationFrame(watchGeometry)
      } else {
        refreshSpace()
        pointer = { x: move.clientX, y: move.clientY }
      }
      move.preventDefault()
      let raw = rawPosition()
      offset = {
        x: axis === 'y' ? initial.offset.x : raw.x,
        y: axis === 'x' ? initial.offset.y : raw.y,
      }
      let sample = velocitySample(move.timeStamp)
      let seconds = Math.max((move.timeStamp - sample.time) / 1000, 0.001)
      velocity = {
        x: (move.clientX - sample.x) / seconds,
        y: (move.clientY - sample.y) / seconds,
      }
      function resist(
        value: number,
        min: number | undefined,
        max: number | undefined,
        lower: keyof DragBounds,
        upper: keyof DragBounds,
      ) {
        let edge =
          min !== undefined && value < min
            ? min
            : max !== undefined && value > max
              ? max
              : undefined
        if (edge === undefined) return value
        let distance = value - edge
        return edge + distance * elasticity(distance < 0 ? lower : upper)
      }
      x = resist(offset.x, limits.left, limits.right, 'left', 'right')
      y = resist(offset.y, limits.top, limits.bottom, 'top', 'bottom')
      write()
      visualVelocity = {
        x: (x - sample.position.x) / seconds,
        y: (y - sample.position.y) / seconds,
      }
      history.push({
        x: move.clientX,
        y: move.clientY,
        time: move.timeStamp,
        position: { x: x, y: y },
      })
      let info = {
        point: { x: move.clientX, y: move.clientY },
        offset: { x: move.clientX - initial.x, y: move.clientY - initial.y },
        delta: { x: move.clientX - previous.x, y: move.clientY - previous.y },
        velocity,
        axis,
      }
      previous = { x: move.clientX, y: move.clientY, time: move.timeStamp }
      if (justStarted) node.dispatchEvent(new DragStartEvent(info, move))
      if (!controller.signal.aborted) node.dispatchEvent(new DragEvent(info, move))
    }
    stream.attach({
      move: movePointer,
      end(up, cancelled) {
        release(cancelled, up)
      },
    })
  }

  handle.addEventListener('insert', ({ node }) => {
    host = node
    registration ??= retainAnimationHost(node)
    x = registration.read('x')
    y = registration.read('y')
    handle.queueTask(observeConstraints)
  })
  handle.addEventListener('commit', () => {
    handle.queueTask(observeConstraints)
  })
  handle.addEventListener('beforeRemove', () => {
    cancelSession?.()
    interrupt()
  })
  handle.addEventListener('reclaimed', () => {
    interrupt()
    for (let axis of ['x', 'y'] as const) {
      if (registration?.isOwnedByOther(axis)) continue
      let claim = registration?.claim(axis, 'animation')
      claim?.set(0)
      claim?.release()
    }
  })
  handle.addEventListener('remove', () => {
    resizeObserver?.disconnect()
    cancelSession?.()
    interrupt()
    registration?.dispose()
    registration = undefined
    host = undefined
  })
  return (nextOptions) => {
    options = nextOptions ?? {}
    return [
      css({
        touchAction: options.axis === 'x' ? 'pan-y' : options.axis === 'y' ? 'pan-x' : 'none',
        userSelect: 'none',
      }),
      on('dragstart', (event) => event.preventDefault()),
      on('pointerdown', (event) => {
        if (isIgnoredDescendant(host, event.target)) return
        start(event)
      }),
    ]
  }
})

/**
 * Adds pointer dragging, optional constraints and release animation to an element.
 * Active axes take over position playback; layout changes preserve the held position.
 *
 * @param options Gesture constraints and release settings.
 * @returns A mixin for the draggable element.
 */
export function drag(
  options: DragOptions = {},
): MixinDescriptor<HTMLElement, [DragOptions], ElementProps> {
  return dragMixin(options)
}

interface Listener {
  move(event: PointerEvent): void
  end(event: Event | undefined, cancelled: boolean): void
}

function beginPointerSession(origin: PointerEvent, window: Window) {
  let controller = new AbortController()
  let listener: Listener | undefined
  let captureTarget: HTMLElement | undefined
  let latest = origin
  let ended: { event: Event | undefined; cancelled: boolean } | undefined
  function end(event: Event | undefined, cancelled: boolean) {
    if (ended) return
    ended = { event, cancelled }
    controller.abort()
    listener?.end(event, cancelled)
    listener = undefined
  }
  window.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerId !== origin.pointerId) return
      latest = event
      listener?.move(event)
    },
    { signal: controller.signal, passive: false, capture: true },
  )
  window.addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerId === origin.pointerId) end(event, false)
    },
    { signal: controller.signal, capture: true },
  )
  window.addEventListener(
    'pointercancel',
    (event) => {
      if (event.pointerId === origin.pointerId) end(event, true)
    },
    { signal: controller.signal, capture: true },
  )
  window.addEventListener(
    'gotpointercapture',
    (event) => {
      if (event.pointerId !== origin.pointerId || !captureTarget) return
      if (event.target !== captureTarget) end(event, true)
    },
    { signal: controller.signal, capture: true },
  )
  window.addEventListener(
    'lostpointercapture',
    (event) => {
      if (event.pointerId !== origin.pointerId || event.target !== captureTarget) return
      if (event.buttons === 0) {
        // Defer one microtask so a paired pointerup or pointercancel classifies the end first.
        queueMicrotask(() => end(event, false))
        return
      }
      // Native keyed moves can release capture without ending the pointer stream.
      // Wait for a deliberate transfer's gotpointercapture before considering repair.
      queueMicrotask(() => {
        if (
          !ended &&
          captureTarget?.isConnected &&
          event.buttons !== 0 &&
          !captureTarget.hasPointerCapture(origin.pointerId)
        ) {
          try {
            captureTarget.setPointerCapture(origin.pointerId)
          } catch {}
        }
      })
    },
    { signal: controller.signal, capture: true },
  )
  window.addEventListener('blur', (event) => end(event, true), { signal: controller.signal })
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') end(event, true)
    },
    { signal: controller.signal, capture: true },
  )
  return {
    capture(node: HTMLElement) {
      captureTarget = node
      if (!ended && node.isConnected && !node.hasPointerCapture(origin.pointerId)) {
        try {
          node.setPointerCapture(origin.pointerId)
        } catch {}
      }
    },
    attach(receiver: Listener) {
      if (listener) throw new Error('Pointer session already has a receiver')
      listener = receiver
      if (ended) {
        listener = undefined
        receiver.end(ended.event, ended.cancelled)
      } else if (latest !== origin) receiver.move(latest)
    },
    dispose() {
      ended ??= { event: undefined, cancelled: true }
      controller.abort()
      listener = undefined
      if (captureTarget?.hasPointerCapture(origin.pointerId))
        captureTarget.releasePointerCapture(origin.pointerId)
      captureTarget = undefined
    },
  }
}
