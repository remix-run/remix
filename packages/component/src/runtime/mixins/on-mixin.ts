import type { MixinDescriptor, MixinType } from './mixin.ts'
import {
  DIRECT_EVENT,
  ignoreAbortedRejection,
  sharedAbortError,
  type ElementProps,
} from '../vnode.ts'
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

export type DirectEventSync = (
  dom: Element,
  bindings: DirectEventState | undefined,
  descriptors: OnMixinDescriptor | OnMixinDescriptor[] | undefined,
) => DirectEventState | undefined

// Initialized at module scope so its stack never retains an event handler's target or vnode.
const reentryError = new DOMException('', 'EventReentry')

// EventTarget retains the object identity across renders and calls handleEvent on dispatch.
export class OnBinding {
  type: string
  capture: boolean
  handler: OnArguments[1]
  controller?: AbortController

  constructor(args: OnArguments) {
    this.type = args[0]
    this.handler = args[1]
    this.capture = !!args[2]
  }

  handleEvent(event: Event) {
    if (this.controller) {
      this.controller.abort(reentryError)
    }
    let controller = (this.controller = new AbortController())
    ignoreAbortedRejection(this.handler(event, controller.signal), controller.signal)
  }

  attach(node: Element) {
    node.addEventListener(this.type, this, this.capture)
  }

  detach(node?: Element) {
    node?.removeEventListener(this.type, this, this.capture)
  }

  abort() {
    if (this.controller) {
      this.controller.abort(sharedAbortError)
      this.controller = undefined
    }
  }

  update(node: Element | undefined, args: OnArguments) {
    this.handler = args[1]
    if (this.type !== args[0] || this.capture !== !!args[2]) {
      this.detach(node)
      this.abort()
      this.type = args[0]
      this.capture = !!args[2]
      if (node) this.attach(node)
    }
  }
}

function bindOrUpdate(binding: OnBinding | undefined, dom: Element, args: OnArguments): OnBinding {
  if (binding) {
    binding.update(dom, args)
    return binding
  }
  let next = new OnBinding(args)
  next.attach(dom)
  return next
}

function syncDirectEvents(
  dom: Element,
  state: DirectEventState | undefined,
  descriptors: OnMixinDescriptor | OnMixinDescriptor[] | undefined,
): DirectEventState | undefined {
  let list = Array.isArray(descriptors) ? descriptors : null
  let count = !descriptors ? 0 : list ? list.length : 1
  if (count === 0) {
    if (!state) return undefined
    if (Array.isArray(state)) {
      for (let i = 0; i < state.length; i++) {
        state[i].detach(dom)
        state[i].abort()
      }
    } else {
      state.detach(dom)
      state.abort()
    }
    return undefined
  }

  // Fast path: single on() with inline OnBinding storage (0 array allocations).
  if (count === 1 && !Array.isArray(state)) {
    return bindOrUpdate(state, dom, list ? list[0].args : (descriptors as OnMixinDescriptor).args)
  }

  let bindings = state ? (Array.isArray(state) ? state : [state]) : new Array<OnBinding>(count)
  for (let i = 0; i < count; i++) {
    bindings[i] = bindOrUpdate(
      bindings[i],
      dom,
      list ? list[i].args : (descriptors as OnMixinDescriptor).args,
    )
  }
  for (let i = count; i < bindings.length; i++) {
    bindings[i].detach(dom)
    bindings[i].abort()
  }
  bindings.length = count
  return bindings
}

const onMixinSetup = (
  handle: Parameters<MixinType<Element, OnArguments, ElementProps>>[0],
  _hostType: string,
  adoptedNode?: Element,
  adoptedBinding?: OnBinding,
) => {
  let node = adoptedNode
  let binding = adoptedBinding ?? new OnBinding(['', () => {}])
  handle.addEventListener('insert', (event) => {
    if (node === event.node) return
    node = event.node
    binding.attach(node)
  })
  handle.addEventListener('remove', () => {
    binding.detach(node)
    binding.abort()
    node = undefined
  })
  return (type: string, handler: SignaledListener<Event>, capture = false) => {
    binding.update(node, [type, handler, capture])
    return handle.element
  }
}

// Keep the browser's direct event path tied to the setup identity without pulling in MixinRuntime.
const onMixinType = Object.assign(onMixinSetup, {
  __rmxMixinSsr: false,
  [DIRECT_EVENT]: syncDirectEvents,
})

/**
 * Attaches a typed DOM event handler through the mixin system. Async rejections
 * are ignored if the handler's signal has aborted by the time the rejection is
 * observed. Other returned rejections are reported through a new unhandled
 * promise rejection. Catch failures inside the handler or return a handled
 * promise chain.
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
