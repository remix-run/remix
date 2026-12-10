import type { MixinDescriptor, MixinType } from './mixin.ts'
import { DIRECT_EVENT, type ElementProps } from '../vnode.ts'
import type { EnsureEvent, EventMap } from '../event-types.ts'

type SignaledListener<event extends Event> = (
  event: event,
  signal: AbortSignal,
) => void | Promise<void>

type EventType<target extends Element> = string & keyof EventMap<target>

type ListenerFor<target extends Element, type extends EventType<target>> = SignaledListener<
  EnsureEvent<EventMap<target>[type], target>
>

export type OnMixinDescriptor = {
  type: typeof onMixinType
  args: [type: string, handler: SignaledListener<Event>, captureBoolean?: boolean]
}

type OnArguments = OnMixinDescriptor['args']

export type DirectEventState = OnBinding | OnBinding[]

export type CleanupChainNode = {
  kind: string
  _cleanup?: number
  _parent?: CleanupChainNode
}

export type DirectEventSync = (
  dom: Element,
  bindings: DirectEventState | undefined,
  descriptors: OnMixinDescriptor | OnMixinDescriptor[] | undefined,
  detach: boolean,
  owner?: CleanupChainNode,
) => DirectEventState | undefined

let abortError: DOMException | undefined
let reentryError: DOMException | undefined

// EventTarget retains the object identity across renders and calls handleEvent on dispatch.
export class OnBinding {
  type: string
  capture: boolean
  handler: OnArguments[1]
  controller?: AbortController
  owner?: CleanupChainNode

  constructor(args: OnArguments, owner?: CleanupChainNode) {
    this.type = args[0]
    this.handler = args[1]
    this.capture = !!args[2]
    this.owner = owner
  }

  handleEvent(event: Event) {
    if (this.controller) {
      this.controller.abort((reentryError ??= new DOMException('', 'EventReentry')))
    }
    let controller = (this.controller = new AbortController())
    for (let cur = this.owner; cur && cur.kind !== 'root'; cur = cur._parent) {
      let prev = cur._cleanup ?? 0
      if ((prev & 1) !== 0) break
      cur._cleanup = prev | 1
    }
    void this.handler(event, controller.signal)
  }

  attach(node: Element) {
    node.addEventListener(this.type, this, this.capture)
  }

  detach(node?: Element) {
    node?.removeEventListener(this.type, this, this.capture)
  }

  abort() {
    if (this.controller) {
      this.controller.abort((abortError ??= new DOMException('', 'AbortError')))
      this.controller = undefined
    }
  }

  update(node: Element | undefined, args: OnArguments, abortOnRebind = false) {
    this.handler = args[1]
    if (this.type !== args[0] || this.capture !== !!args[2]) {
      this.detach(node)
      if (abortOnRebind) this.abort()
      this.type = args[0]
      this.capture = !!args[2]
      if (node) this.attach(node)
    }
  }
}

function syncDirectEvents(
  dom: Element,
  state: DirectEventState | undefined,
  descriptors: OnMixinDescriptor | OnMixinDescriptor[] | undefined,
  detach: boolean,
  owner?: CleanupChainNode,
): DirectEventState | undefined {
  if (!descriptors) {
    if (!state) return undefined
    if (Array.isArray(state)) {
      for (let i = 0; i < state.length; i++) {
        if (detach) state[i].detach(dom)
        state[i].abort()
      }
    } else {
      if (detach) state.detach(dom)
      state.abort()
    }
    return undefined
  }

  let list = Array.isArray(descriptors) ? descriptors : null
  let count = list ? list.length : 1
  if (count === 0) {
    if (!state) return undefined
    if (Array.isArray(state)) {
      for (let i = 0; i < state.length; i++) {
        if (detach) state[i].detach(dom)
        state[i].abort()
      }
    } else {
      if (detach) state.detach(dom)
      state.abort()
    }
    return undefined
  }

  // Fast path: single on() with inline OnBinding storage (0 array allocations).
  if (count === 1 && !Array.isArray(state)) {
    let args = list ? list[0].args : (descriptors as OnMixinDescriptor).args
    if (state) {
      state.owner = owner
      state.update(dom, args, true)
      return state
    }
    let binding = new OnBinding(args, owner)
    binding.attach(dom)
    return binding
  }

  let bindings = state ? (Array.isArray(state) ? state : [state]) : new Array<OnBinding>(count)
  for (let i = 0; i < count; i++) {
    let args = list ? list[i].args : (descriptors as OnMixinDescriptor).args
    let binding = bindings[i]
    if (binding) {
      binding.owner = owner
      binding.update(dom, args, true)
    } else {
      binding = bindings[i] = new OnBinding(args, owner)
      binding.attach(dom)
    }
  }
  for (let i = count; i < bindings.length; i++) {
    if (detach) bindings[i].detach(dom)
    bindings[i].abort()
  }
  bindings.length = count
  return bindings
}

const onMixinSetup: MixinType<Element, OnArguments, ElementProps> = (handle) => {
  let node: Element | undefined
  let binding = new OnBinding(['', () => {}])
  handle.addEventListener('insert', (event) => {
    node = event.node
    binding.attach(node)
  })
  handle.addEventListener('remove', () => {
    binding.detach(node)
    binding.abort()
    node = undefined
  })
  return (type, handler, capture = false) => {
    binding.update(node, [type, handler, capture])
    return handle.element
  }
}

// Keep the browser's direct event path tied to the setup identity without pulling in MixinRuntime.
const onMixinType = /* @__PURE__ */ Object.assign(onMixinSetup, {
  __rmxMixinSsr: false,
  [DIRECT_EVENT]: syncDirectEvents,
})

/**
 * Attaches a typed DOM event handler through the mixin system.
 *
 * @param type Event type to listen for.
 * @param handler Event handler.
 * @param captureBoolean Whether to listen during capture.
 * @returns A mixin descriptor for the target element.
 */
export function on<
  target extends Element = Element,
  type extends EventType<target> = EventType<target>,
>(
  type: type,
  handler: ListenerFor<target, type>,
  captureBoolean?: boolean,
): MixinDescriptor<target, [type, ListenerFor<target, type>, boolean?], ElementProps> {
  // Keep this typed wrapper so JSX host context can infer event/currentTarget
  // from `type`, rather than exposing the raw `string` + `Event` runtime signature.
  return {
    type: onMixinType,
    args: [type as string, handler as unknown as SignaledListener<Event>, captureBoolean],
  } as unknown as MixinDescriptor<target, [type, ListenerFor<target, type>, boolean?], ElementProps>
}
