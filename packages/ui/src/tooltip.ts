import {
  attrs,
  createElement,
  createMixin,
  css,
  on,
  Portal as ComponentPortal,
  ref,
  type Dispatched,
  type ElementProps,
  type Handle,
  type MixinFactory,
  type RemixNode,
} from '@remix-run/component'
import { anchor, type AnchorOptions, type AnchorPoint } from './anchor.ts'
import { containsIncludingShadowRoots, registerDismissableLayer } from './lib/dismissable-layer.ts'
import { finishAnimations } from './lib/finish-animations.ts'
import { getActiveElement } from './lib/focus-boundary.tsx'
import { createHoverAim } from './lib/hover-aim.ts'

const TOOLTIP_OPEN_CHANGE_EVENT = 'rmx:tooltip-open-change' as const

const DEFAULT_DELAY = 600
const DEFAULT_CLOSE_DELAY = 0
const DEFAULT_GROUP_TIMEOUT = 400
const DEFAULT_ARROW_PADDING = 5

const flushExitByContext = new WeakMap<TooltipContextValue, () => void>()

type HandleBinding = {
  context: TooltipContextValue | null
  subscribers: Set<() => void>
  triggers: Set<HTMLElement>
}

const handleBindings = new WeakMap<object, HandleBinding>()

export type TooltipTrackCursorAxis = 'none' | 'x' | 'y' | 'both'

export type TooltipDirection = 'left' | 'right' | 'up' | 'down'

function getSwitchDirection(from: HTMLElement, to: HTMLElement): TooltipDirection | null {
  let prev = from.getBoundingClientRect()
  let next = to.getBoundingClientRect()
  let dx = next.left + next.width / 2 - (prev.left + prev.width / 2)
  let dy = next.top + next.height / 2 - (prev.top + prev.height / 2)
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx > 0) return 'right'
    if (dx < 0) return 'left'
    return null
  }
  if (dy > 0) return 'down'
  if (dy < 0) return 'up'
  return null
}

export interface TooltipHandle<payload = unknown> {
  readonly open: boolean
  readonly payload: payload | undefined
}

/**
 * Creates a handle that connects detached `tooltip.trigger({ handle, payload })` elements to a
 * single shared `tooltip.Context`.
 * @returns A handle for connecting detached triggers to a shared tooltip context.
 */
export function createHandle<payload = unknown>(): TooltipHandle<payload> {
  let binding: HandleBinding = { context: null, subscribers: new Set(), triggers: new Set() }
  let handle: TooltipHandle<payload> = {
    get open() {
      return binding.context?.open ?? false
    },
    get payload() {
      return binding.context?.payload as payload | undefined
    },
  }
  handleBindings.set(handle, binding)
  return handle
}

export type TooltipOpenChangeReason =
  | 'trigger-hover'
  | 'trigger-focus'
  | 'trigger-press'
  | 'escape-key'
  | 'outside-press'
  | 'disabled'
  | 'group'

type TooltipOpenChangeHandler<target extends HTMLElement> = (
  event: Dispatched<TooltipOpenChangeEvent, target>,
  signal: AbortSignal,
) => void | Promise<void>

export class TooltipOpenChangeEvent extends Event {
  readonly open: boolean
  readonly reason: TooltipOpenChangeReason

  constructor(open: boolean, reason: TooltipOpenChangeReason) {
    super(TOOLTIP_OPEN_CHANGE_EVENT, { bubbles: true })
    this.open = open
    this.reason = reason
  }
}

declare global {
  interface HTMLElementEventMap {
    [TOOLTIP_OPEN_CHANGE_EVENT]: TooltipOpenChangeEvent
  }
}

export interface TooltipGroupContextProps {
  children?: RemixNode
  closeDelay?: number
  delay?: number
  timeout?: number
}

export interface TooltipGroupMember {
  close(reason: TooltipOpenChangeReason): void
}

export interface TooltipGroupContextValue {
  readonly closeDelay: number | undefined
  readonly delay: number | undefined
  readonly warm: boolean
  closed(member: TooltipGroupMember): void
  opened(member: TooltipGroupMember): void
}

function TooltipGroupProvider(
  handle: Handle<TooltipGroupContextProps, TooltipGroupContextValue>,
): () => RemixNode {
  let current: TooltipGroupMember | null = null
  let closing: TooltipGroupMember | null = null
  let cooling = false
  let coolingTimer: ReturnType<typeof setTimeout> | undefined
  handle.signal.addEventListener('abort', () => clearTimeout(coolingTimer))

  handle.context.set({
    get closeDelay() {
      return handle.props.closeDelay
    },
    get delay() {
      return handle.props.delay
    },
    get warm() {
      return current !== null || cooling
    },
    opened(member) {
      let previous = current
      let pendingClose = closing
      current = member
      closing = null
      if (previous && previous !== member) {
        previous.close('group')
      }
      if (pendingClose && pendingClose !== member && pendingClose !== previous) {
        pendingClose.close('group')
      }
    },
    closed(member) {
      if (current === member) {
        current = null
        closing = member
        cooling = true
        clearTimeout(coolingTimer)
        coolingTimer = setTimeout(() => {
          cooling = false
          closing = null
        }, handle.props.timeout ?? DEFAULT_GROUP_TIMEOUT)
      }
    },
  })

  return () => handle.props.children
}

export interface TooltipContextProps<payload = unknown> {
  children?:
    | RemixNode
    | ((state: { payload: payload | undefined; direction: TooltipDirection | null }) => RemixNode)
  closeDelay?: number
  defaultOpen?: boolean
  delay?: number
  disabled?: boolean
  handle?: TooltipHandle<payload>
  onOpenChange?: (open: boolean, reason: TooltipOpenChangeReason) => void
  open?: boolean
  trackCursorAxis?: TooltipTrackCursorAxis
}

export interface TooltipArrowRef {
  node: HTMLElement
  padding: number
}

export interface TooltipContextValue {
  readonly disabled: boolean
  readonly instant: boolean
  readonly open: boolean
  readonly payload: unknown
  readonly pointer: { x: number; y: number } | null
  readonly popup: HTMLElement | null
  readonly trackCursorAxis: TooltipTrackCursorAxis
  readonly trigger: HTMLElement | null
  readonly arrow: TooltipArrowRef | null
  dismiss(reason: TooltipOpenChangeReason, trigger?: HTMLElement): void
  focusEnd(related: EventTarget | null, trigger?: HTMLElement): void
  focusStart(trigger?: HTMLElement, payload?: unknown): void
  hide(reason: TooltipOpenChangeReason, trigger?: HTMLElement): void
  hoverEnd(event: PointerEvent, trigger?: HTMLElement): void
  hoverStart(point?: { x: number; y: number }, trigger?: HTMLElement, payload?: unknown): void
  popupHoverEnd(event: PointerEvent): void
  registerArrow(arrow: TooltipArrowRef | null): void
  registerPopup(node: HTMLElement | null): void
  registerTrigger(node: HTMLElement | null): void
  setPointerPosition(x: number, y: number): void
  show(reason: TooltipOpenChangeReason): void
}

function TooltipProvider<payload = unknown>(
  handle: Handle<TooltipContextProps<payload>, TooltipContextValue>,
): () => RemixNode {
  let group = handle.context.get(TooltipGroupProvider)
  let hoverAim = createHoverAim()
  let uncontrolledOpen = false
  let hasInitialized = false
  let instant = false
  // Set when the user dismisses the tooltip while still on the trigger (press or Escape). Hover and
  // focus do not reopen it until the pointer leaves or focus moves away.
  let suppressed = false
  let hovering = false
  // Whether the owner last saw the tooltip open, so disabling reports a close only when one happens.
  let reportedOpen = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let handleCooling = false
  let handleCoolingTimer: ReturnType<typeof setTimeout> | undefined
  let stopAimTracking = () => {}
  let triggerNode: HTMLElement | null = null
  let popupNode: HTMLElement | null = null
  let arrowRef: TooltipArrowRef | null = null
  let currentPayload: payload | undefined = undefined
  let currentDirection: TooltipDirection | null = null
  let pointerPoint: { x: number; y: number } | null = null
  let boundHandle: TooltipHandle<payload> | undefined = handle.props.handle
  let member: TooltipGroupMember = {
    close(reason) {
      if (isOpen()) {
        setOpen(false, reason, true)
      } else {
        // If this tooltip already started closing (e.g. pointerleave right before a neighbor's
        // pointerenter), skip or finish its exit animation so two group tooltips don't overlap.
        instant = true
        flushExitByContext.get(contextValue)?.()
      }
    },
  }
  let inGroup = false

  function notifyHandleSubscribers() {
    if (!boundHandle) return
    let binding = handleBindings.get(boundHandle)
    if (!binding) return
    for (let notify of binding.subscribers) notify()
  }

  handle.signal.addEventListener('abort', () => {
    clearTimeout(timer)
    clearTimeout(handleCoolingTimer)
    stopAimTracking()
    if (inGroup) group?.closed(member)
    inGroup = false
    if (boundHandle) {
      let binding = handleBindings.get(boundHandle)
      if (binding && binding.context === contextValue) binding.context = null
      notifyHandleSubscribers()
    }
  })

  function requestedOpen() {
    if (!hasInitialized) {
      uncontrolledOpen = handle.props.defaultOpen === true
      hasInitialized = true
    }
    return handle.props.open ?? uncontrolledOpen
  }

  function isOpen() {
    return requestedOpen() && handle.props.disabled !== true
  }

  function cancelPending() {
    clearTimeout(timer)
    stopAimTracking()
  }

  // `instantChange` marks opens and closes that skip delays because of a warm group, so CSS can
  // skip transitions with `[data-instant]`.
  function setOpen(open: boolean, reason: TooltipOpenChangeReason, instantChange = false) {
    cancelPending()
    if (open && handle.props.disabled) return
    if (isOpen() === open) return
    commit(open, reason, instantChange)
  }

  function commit(open: boolean, reason: TooltipOpenChangeReason, instantChange = false) {
    instant = instantChange
    if (!open) currentDirection = null
    if (handle.props.open === undefined) {
      uncontrolledOpen = open
    }
    reportedOpen = open
    if (boundHandle) {
      clearTimeout(handleCoolingTimer)
      if (open) {
        handleCooling = false
      } else {
        handleCooling = true
        handleCoolingTimer = setTimeout(() => (handleCooling = false), DEFAULT_GROUP_TIMEOUT)
      }
    }
    void handle.update()
    notifyHandleSubscribers()
    syncGroup()

    handle.props.onOpenChange?.(open, reason)
    triggerNode?.dispatchEvent(new TooltipOpenChangeEvent(open, reason))
  }

  // Group membership follows the rendered state, not open requests, so a controlled owner that
  // declines a request or changes `open` itself never leaves the group stuck warm.
  function syncGroup() {
    // Renders queue this, so it can run after an unmount that would otherwise leave the group warm.
    if (handle.signal.aborted) return
    let open = isOpen()
    if (!group || open === inGroup) return
    inGroup = open
    if (open) group.opened(member)
    else group.closed(member)
  }

  function schedule(open: boolean, reason: TooltipOpenChangeReason, delay: number) {
    cancelPending()
    if (delay <= 0) {
      setOpen(open, reason)
      return
    }
    timer = setTimeout(() => setOpen(open, reason), delay)
  }

  function getCloseDelay() {
    return handle.props.closeDelay ?? group?.closeDelay ?? DEFAULT_CLOSE_DELAY
  }

  let contextValue: TooltipContextValue = {
    get arrow() {
      return arrowRef
    },
    get disabled() {
      return handle.props.disabled === true
    },
    get instant() {
      return instant
    },
    get open() {
      return isOpen()
    },
    get payload() {
      return currentPayload
    },
    get pointer() {
      return pointerPoint
    },
    get popup() {
      return popupNode
    },
    get trackCursorAxis() {
      return handle.props.trackCursorAxis ?? 'none'
    },
    get trigger() {
      return triggerNode
    },
    show(reason) {
      setOpen(true, reason)
    },
    hide(reason, trigger) {
      if (trigger && triggerNode && trigger !== triggerNode) return
      setOpen(false, reason)
    },
    dismiss(reason, trigger) {
      if (trigger && triggerNode && trigger !== triggerNode) return
      // Only suppress while the user is still on the trigger; otherwise nothing would clear it.
      if (
        hovering ||
        (triggerNode &&
          containsIncludingShadowRoots(triggerNode, getActiveElement(triggerNode.ownerDocument)))
      ) {
        suppressed = true
      }
      setOpen(false, reason)
    },
    focusStart(trigger, nextPayload) {
      pointerPoint = null
      if (trigger) {
        let previousTrigger = triggerNode
        let switched = trigger !== previousTrigger
        if (switched) suppressed = false
        triggerNode = trigger
        currentPayload = nextPayload as payload | undefined
        if (switched && isOpen()) {
          currentDirection = previousTrigger ? getSwitchDirection(previousTrigger, trigger) : null
          cancelPending()
          instant = true
          void handle.update()
          notifyHandleSubscribers()
          return
        }
        if (switched) currentDirection = null
      }
      if (!suppressed) setOpen(true, 'trigger-focus')
    },
    focusEnd(related, trigger) {
      if (trigger && triggerNode && trigger !== triggerNode) return
      // Focus may move into the popup (it is focusable with tabIndex -1), which keeps it open.
      if (related instanceof Node && popupNode && containsIncludingShadowRoots(popupNode, related))
        return
      if (
        related instanceof Node &&
        triggerNode &&
        containsIncludingShadowRoots(triggerNode, related)
      )
        return
      // Focus moving directly to another trigger on the same handle hands off without closing.
      if (related instanceof Node && boundHandle) {
        let binding = handleBindings.get(boundHandle)
        if (binding) {
          for (let candidate of binding.triggers) {
            if (containsIncludingShadowRoots(candidate, related)) return
          }
        }
      }
      suppressed = false
      setOpen(false, 'trigger-focus')
    },
    hoverStart(point, trigger, nextPayload) {
      if (point) pointerPoint = point
      let previousTrigger = triggerNode
      let switched = false
      if (trigger) {
        switched = trigger !== previousTrigger
        if (switched) suppressed = false
        triggerNode = trigger
        currentPayload = nextPayload as payload | undefined
      }
      hovering = true
      if (suppressed || handle.props.disabled) return
      if (isOpen()) {
        cancelPending()
        if (switched) {
          currentDirection =
            previousTrigger && trigger ? getSwitchDirection(previousTrigger, trigger) : null
          instant = true
          void handle.update()
          notifyHandleSubscribers()
        }
        return
      }
      if (group?.warm || handleCooling) {
        currentDirection = null
        setOpen(true, 'trigger-hover', true)
        return
      }
      currentDirection = null
      schedule(true, 'trigger-hover', handle.props.delay ?? group?.delay ?? DEFAULT_DELAY)
    },
    hoverEnd(event, trigger) {
      if (trigger && triggerNode && trigger !== triggerNode) return
      hovering = false
      suppressed = false
      if (!isOpen()) {
        cancelPending()
        return
      }

      // Keep the tooltip open while the pointer travels toward it so its content stays hoverable.
      // The aim session can expire after the pointer has already returned, so expiry only closes
      // the tooltip while this tracking is still current.
      let controller = new AbortController()
      let closeAfterAim = () => {
        if (!controller.signal.aborted) schedule(false, 'trigger-hover', getCloseDelay())
      }
      if (
        (handle.props.trackCursorAxis ?? 'none') === 'none' &&
        triggerNode &&
        popupNode &&
        hoverAim.start(triggerNode, popupNode, event, closeAfterAim)
      ) {
        let popup = popupNode
        let trigger = triggerNode
        stopAimTracking = () => controller.abort()
        document.addEventListener(
          'pointermove',
          (moveEvent) => {
            if (!hoverAim.accepts(moveEvent)) return
            controller.abort()
            let target = (moveEvent.composedPath()[0] ?? moveEvent.target) as Node | null
            if (
              !target ||
              (!containsIncludingShadowRoots(popup, target) &&
                !containsIncludingShadowRoots(trigger, target))
            ) {
              schedule(false, 'trigger-hover', getCloseDelay())
            }
          },
          { capture: true, signal: controller.signal },
        )
        return
      }

      schedule(false, 'trigger-hover', getCloseDelay())
    },
    popupHoverEnd(event) {
      let related = event.relatedTarget
      if (
        related instanceof Node &&
        triggerNode &&
        containsIncludingShadowRoots(triggerNode, related)
      )
        return
      suppressed = false
      schedule(false, 'trigger-hover', getCloseDelay())
    },
    registerArrow(arrow) {
      arrowRef = arrow
    },
    registerPopup(node) {
      popupNode = node
    },
    registerTrigger(node) {
      triggerNode = node
    },
    setPointerPosition(x, y) {
      pointerPoint = { x, y }
    },
  }
  handle.context.set(contextValue)
  if (boundHandle) {
    let binding = handleBindings.get(boundHandle)
    if (binding) binding.context = contextValue
  }

  // Disabling an open tooltip hides it on this render and reports the close once rendering is done.
  // The report happens once per disable, even if a controlled owner keeps `open` true.
  return () => {
    if (handle.props.handle !== boundHandle) {
      if (boundHandle) {
        let prevBinding = handleBindings.get(boundHandle)
        if (prevBinding && prevBinding.context === contextValue) prevBinding.context = null
        notifyHandleSubscribers()
      }
      boundHandle = handle.props.handle
      if (boundHandle) {
        let nextBinding = handleBindings.get(boundHandle)
        if (nextBinding) {
          nextBinding.context = contextValue
          notifyHandleSubscribers()
        }
      }
    }
    if (handle.props.disabled) {
      cancelPending()
      if (reportedOpen && requestedOpen()) {
        queueMicrotask(() => {
          if (handle.props.disabled && requestedOpen()) commit(false, 'disabled')
        })
      }
    }
    reportedOpen = isOpen()
    if (group) queueMicrotask(syncGroup)
    let children = handle.props.children
    return typeof children === 'function'
      ? children({ payload: currentPayload, direction: currentDirection })
      : children
  }
}

export interface TooltipTriggerOptions<payload = unknown> {
  handle?: TooltipHandle<payload>
  payload?: payload
}

const triggerMixin = createMixin<
  HTMLElement,
  [options?: TooltipTriggerOptions<unknown>],
  ElementProps
>((handle) => {
  let ancestorContext = handle.context.get(TooltipProvider)
  let returningToWindow = false
  let hostNode: HTMLElement | null = null
  let subscribedHandle: TooltipHandle<unknown> | undefined
  let notify = () => {
    if (hostNode) void handle.update()
  }

  return (options = {}, props = options as ElementProps) => {
    let triggerOptions: TooltipTriggerOptions<unknown> = options === props ? {} : options
    let nextHandle = triggerOptions.handle
    if (hostNode && nextHandle !== subscribedHandle) {
      if (subscribedHandle) {
        let prev = handleBindings.get(subscribedHandle)
        prev?.subscribers.delete(notify)
        prev?.triggers.delete(hostNode)
      }
      subscribedHandle = nextHandle
      if (subscribedHandle) {
        let next = handleBindings.get(subscribedHandle)
        next?.subscribers.add(notify)
        next?.triggers.add(hostNode)
      }
    }

    let activeHandle = hostNode ? subscribedHandle : nextHandle
    let getContext = () =>
      activeHandle ? (handleBindings.get(activeHandle)?.context ?? null) : ancestorContext
    let context = getContext()
    let hasPayload = 'payload' in triggerOptions
    let payload = triggerOptions.payload
    let open = Boolean(
      context?.open && (!activeHandle || (hostNode !== null && context.trigger === hostNode)),
    )

    return [
      attrs({ 'data-state': open ? 'open' : 'closed' }),
      ref((node: HTMLElement, signal) => {
        hostNode = node
        if (nextHandle) {
          subscribedHandle = nextHandle
          let binding = handleBindings.get(subscribedHandle)
          binding?.subscribers.add(notify)
          binding?.triggers.add(node)
        } else {
          getContext()?.registerTrigger(node)
        }
        // Returning to the window refocuses the trigger, which should not pop the tooltip back up.
        node.ownerDocument.defaultView?.addEventListener(
          'blur',
          () => {
            let ctx = getContext()
            if (getActiveElement(node.ownerDocument) === node && !ctx?.open)
              returningToWindow = true
          },
          { signal },
        )
        signal.addEventListener('abort', () => {
          if (subscribedHandle) {
            let binding = handleBindings.get(subscribedHandle)
            binding?.subscribers.delete(notify)
            binding?.triggers.delete(node)
            subscribedHandle = undefined
          }
          if (hostNode === node) hostNode = null
          let ctx = getContext()
          if (ctx?.trigger === node) {
            if (activeHandle && ctx.open) ctx.hide('trigger-hover', node)
            ctx.registerTrigger(null)
          }
        })
      }),
      on('pointerenter', (event) => {
        if (event.pointerType === 'touch') return
        let ctx = getContext()
        if (!ctx) return
        ctx.hoverStart(
          { x: event.clientX, y: event.clientY },
          subscribedHandle || hasPayload ? event.currentTarget : undefined,
          payload,
        )
      }),
      on('pointermove', (event) => {
        if (event.pointerType === 'touch') return
        getContext()?.setPointerPosition(event.clientX, event.clientY)
      }),
      on('pointerleave', (event) => {
        if (event.pointerType === 'touch') return
        getContext()?.hoverEnd(event, subscribedHandle ? event.currentTarget : undefined)
      }),
      on('focus', (event) => {
        if (returningToWindow) {
          returningToWindow = false
          return
        }
        // Pointer focus is covered by hover; only keyboard focus should reveal the tooltip.
        if (event.currentTarget.matches(':focus-visible')) {
          getContext()?.focusStart(
            subscribedHandle || hasPayload ? event.currentTarget : undefined,
            payload,
          )
        }
      }),
      on('blur', (event) => {
        getContext()?.focusEnd(
          event.relatedTarget,
          subscribedHandle ? event.currentTarget : undefined,
        )
      }),
      on('pointerdown', (event) => {
        let ctx = getContext()
        if (!ctx) return
        let trigger = subscribedHandle ? event.currentTarget : undefined
        // Touch never hovers, so a tap must not leave hover suppressed for a later mouse.
        if (event.pointerType === 'touch') ctx.hide('trigger-press', trigger)
        else ctx.dismiss('trigger-press', trigger)
      }),
    ]
  }
})

export type TooltipPopupOptions = AnchorOptions

// Like Base UI, the arrow only receives its cross-axis offset. Its main-axis placement on the popup
// edge and its orientation belong to the consumer's CSS, keyed off `data-side`, so the shape can
// overlap the popup and avoid a subpixel seam.
function positionArrow(
  popup: HTMLElement,
  arrow: TooltipArrowRef,
  triggerRect: DOMRect,
  floatingRect: DOMRect,
  placement: string,
) {
  let node = arrow.node
  let side = placement.split('-')[0]
  let vertical = side === 'top' || side === 'bottom'

  // Use anchor()'s target viewport coordinates so CSS transitions on the popup's left/top or
  // scale do not skew or outrun the arrow.
  let center: number
  let popupSize: number
  let arrowSize: number
  if (vertical) {
    center = triggerRect.left + triggerRect.width / 2 - floatingRect.left - popup.clientLeft
    popupSize = popup.clientWidth
    arrowSize = node.offsetWidth
  } else {
    center = triggerRect.top + triggerRect.height / 2 - floatingRect.top - popup.clientTop
    popupSize = popup.clientHeight
    arrowSize = node.offsetHeight
  }

  let ideal = center - arrowSize / 2
  let max = Math.max(arrow.padding, popupSize - arrowSize - arrow.padding)
  let offset = Math.min(Math.max(ideal, arrow.padding), max)

  node.style.setProperty(vertical ? 'left' : 'top', `${offset}px`)
  node.style.removeProperty(vertical ? 'top' : 'left')
  node.setAttribute('data-side', side)
  node.toggleAttribute('data-uncentered', Math.abs(offset - ideal) > 0.5)
}

const popupMixin: MixinFactory<HTMLElement, [options?: TooltipPopupOptions], ElementProps> =
  createMixin<HTMLElement, [options?: TooltipPopupOptions], ElementProps>((handle) => {
    let context = handle.context.get(TooltipProvider)
    let wasOpen = false
    let lastTrigger: HTMLElement | null = null
    let lastTrackAxis: TooltipTrackCursorAxis = 'none'
    // Each open or close bumps this so an exit animation that finishes late can't hide a reopened
    // popup.
    let transition = 0
    let cleanupOpen = () => {}
    let finishExit: (() => void) | null = null

    let flushExit = () => finishExit?.()
    flushExitByContext.set(context, flushExit)
    handle.signal.addEventListener('abort', () => {
      if (flushExitByContext.get(context) === flushExit) flushExitByContext.delete(context)
    })

    function show(popup: HTMLElement, trigger: HTMLElement, anchorOptions: AnchorOptions) {
      popup.setAttribute('data-open', '')
      let controller = new AbortController()
      let axis = context.trackCursorAxis
      let initialPointer = context.pointer
      let anchorTarget: HTMLElement | AnchorPoint = trigger

      if (axis !== 'none' && initialPointer) {
        let cursorPoint: AnchorPoint = { x: 0, y: 0, width: 0, height: 0 }
        let syncCursorPoint = (clientX: number, clientY: number) => {
          let rect = trigger.getBoundingClientRect()
          if (axis === 'x') {
            cursorPoint.x = clientX
            cursorPoint.y = rect.top
            cursorPoint.width = 0
            cursorPoint.height = rect.height
          } else if (axis === 'y') {
            cursorPoint.x = rect.left
            cursorPoint.y = clientY
            cursorPoint.width = rect.width
            cursorPoint.height = 0
          } else {
            cursorPoint.x = clientX
            cursorPoint.y = clientY
            cursorPoint.width = 0
            cursorPoint.height = 0
          }
        }
        syncCursorPoint(initialPointer.x, initialPointer.y)
        anchorTarget = cursorPoint
        trigger.addEventListener(
          'pointermove',
          (event) => {
            if (event.pointerType === 'touch') return
            syncCursorPoint(event.clientX, event.clientY)
          },
          { signal: controller.signal },
        )
      }

      let lastPosition: { placement: string; anchorRect: DOMRect; floatingRect: DOMRect } | null =
        null
      let syncArrow = () => {
        if (context.arrow && lastPosition && popup.hasAttribute('data-open')) {
          positionArrow(
            popup,
            context.arrow,
            lastPosition.anchorRect,
            lastPosition.floatingRect,
            lastPosition.placement,
          )
        }
      }
      let cleanupAnchor = anchor(popup, anchorTarget, {
        ...anchorOptions,
        placement: anchorOptions.placement ?? 'top',
        onPosition(pos) {
          lastPosition = pos
          syncArrow()
          anchorOptions.onPosition?.(pos)
        },
      })
      let resizeObserver = new ResizeObserver(syncArrow)
      resizeObserver.observe(popup)

      // The tooltip joins the shared overlay stack so it paints above its trigger's dialog or
      // popover, stays inside that dialog's focus boundary when portaled, and takes the first
      // Escape. Outside clicks pass through to the owner; the tooltip closes on pointerdown itself.
      let layer = registerDismissableLayer(popup, {
        getParent: () => trigger,
        dismissOnEscape: () => context.open,
        onDismiss: () => context.dismiss('escape-key'),
        onParentClose() {
          teardown()
          if (context.open) {
            context.hide(
              containsIncludingShadowRoots(trigger, getActiveElement(trigger.ownerDocument))
                ? 'trigger-focus'
                : 'trigger-hover',
            )
          }
        },
        passThroughClicks: true,
      })

      popup.ownerDocument.addEventListener(
        'pointerdown',
        (event) => {
          let target = event.composedPath()[0] ?? event.target
          if (
            target instanceof Node &&
            (containsIncludingShadowRoots(popup, target) ||
              containsIncludingShadowRoots(trigger, target))
          ) {
            return
          }
          context.hide('outside-press')
        },
        { capture: true, signal: controller.signal },
      )

      function clearPosition() {
        popup.style.removeProperty('left')
        popup.style.removeProperty('top')
        if (context.arrow) {
          context.arrow.node.style.removeProperty('left')
          context.arrow.node.style.removeProperty('top')
        }
      }

      function teardown() {
        transition++
        popup.removeAttribute('data-open')
        clearPosition()
        cleanupOpen()
      }

      return () => {
        cleanupOpen = () => {}
        cleanupAnchor()
        resizeObserver.disconnect()
        controller.abort()
        layer.dispose()
      }
    }

    return (options = {}, props = options as ElementProps) => {
      let open = context.open
      let anchorOptions: AnchorOptions = options === props ? {} : options
      let changed = open !== wasOpen
      let triggerChanged = open && context.trigger !== lastTrigger
      let trackAxisChanged = open && context.trackCursorAxis !== lastTrackAxis
      wasOpen = open
      lastTrigger = open ? context.trigger : null
      lastTrackAxis = context.trackCursorAxis

      if (changed || triggerChanged || trackAxisChanged) {
        handle.queueTask((node, signal) => {
          let current = ++transition
          if (open) {
            if (!context.trigger) return
            if (node.hasAttribute('data-open')) {
              if (!triggerChanged && !trackAxisChanged) return
              cleanupOpen()
            }
            cleanupOpen = show(node, context.trigger, anchorOptions)
            return
          }
          let finishClose = () => {
            if (signal.aborted || current !== transition) return
            finishExit = null
            node.removeAttribute('data-open')
            // Clear inline coordinates after hiding so CSS transitions on left/top never fly in
            // from stale pre-scroll coordinates on the next open.
            node.style.removeProperty('left')
            node.style.removeProperty('top')
            if (context.arrow) {
              context.arrow.node.style.removeProperty('left')
              context.arrow.node.style.removeProperty('top')
            }
            cleanupOpen()
          }
          let finished = context.instant ? undefined : finishAnimations([node])
          if (finished) {
            finishExit = finishClose
            void finished.then(finishClose)
          } else {
            finishClose()
          }
        })
      }

      return [
        attrs({
          'data-instant': context.instant ? '' : undefined,
          'data-state': open ? 'open' : 'closed',
          tabIndex: -1,
        }),
        css({
          position: 'fixed',
          width: 'max-content',
          zIndex: 'calc(var(--rmx-layer-base, 0) + var(--rmx-layer-order, 0))',
          '&:not([data-open])': { display: 'none' },
        }),
        ref((node: HTMLElement, signal) => {
          context.registerPopup(node)
          signal.addEventListener('abort', () => {
            transition++
            node.removeAttribute('data-open')
            cleanupOpen()
            if (context.popup === node) context.registerPopup(null)
          })
        }),
        on('pointerenter', (event) => {
          if (event.pointerType !== 'touch') context.hoverStart()
        }),
        on('pointerleave', (event) => {
          if (event.pointerType !== 'touch') context.popupHoverEnd(event)
        }),
        on('focusout', (event) => {
          let related = event.relatedTarget
          if (related instanceof Node && containsIncludingShadowRoots(event.currentTarget, related))
            return
          context.focusEnd(related)
        }),
      ]
    }
  })

export interface TooltipArrowOptions {
  /** Minimum distance between the arrow and the popup's edges, in pixels (defaults to `5`). */
  padding?: number
}

const arrowMixin: MixinFactory<HTMLElement, [options?: TooltipArrowOptions], ElementProps> =
  createMixin<HTMLElement, [options?: TooltipArrowOptions], ElementProps>((handle) => {
    let context = handle.context.get(TooltipProvider)
    let arrowRef: TooltipArrowRef | null = null

    return (options = {}, props = options as ElementProps) => {
      let padding =
        options === props ? DEFAULT_ARROW_PADDING : (options.padding ?? DEFAULT_ARROW_PADDING)
      if (arrowRef) arrowRef.padding = padding

      return [
        attrs({ 'aria-hidden': 'true' }),
        css({ position: 'absolute', pointerEvents: 'none' }),
        ref((node: HTMLElement, signal) => {
          arrowRef = { node, padding }
          context.registerArrow(arrowRef)
          signal.addEventListener('abort', () => {
            if (context.arrow?.node === node) context.registerArrow(null)
            arrowRef = null
          })
        }),
      ]
    }
  })

export const GroupContext = TooltipGroupProvider
export const Context = TooltipProvider
export function trigger<payload = unknown>(
  options?: TooltipTriggerOptions<payload>,
): ReturnType<typeof triggerMixin> {
  return options === undefined ? triggerMixin() : triggerMixin(options)
}
export const popup = popupMixin
export const arrow = arrowMixin

/** Options for rendering the tooltip popup outside its authored DOM ancestors. */
export interface TooltipPortalProps {
  /** Popup content rendered at the destination. */
  children?: RemixNode
  /** Destination in the same document. Defaults to its body. Changing it remounts the content. */
  container?: HTMLElement | null
}

/**
 * Portals a tooltip popup outside its authored DOM ancestors so clipping containers cannot crop it.
 * @param handle Popup content, destination, and the owning tooltip context.
 * @returns The transported popup content.
 */
export function Portal(handle: Handle<TooltipPortalProps>): () => RemixNode {
  let owner = handle.context.get(TooltipProvider)
  if (!owner) throw new Error('tooltip.Portal requires a tooltip.Context ancestor')
  return () =>
    createElement(
      ComponentPortal,
      { container: handle.props.container ?? undefined },
      handle.props.children,
    )
}

export function onTooltipOpenChange<target extends HTMLElement>(
  handler: TooltipOpenChangeHandler<target>,
  captureBoolean?: boolean,
): ReturnType<typeof on<target, typeof TOOLTIP_OPEN_CHANGE_EVENT>> {
  return on(TOOLTIP_OPEN_CHANGE_EVENT, handler, captureBoolean)
}
