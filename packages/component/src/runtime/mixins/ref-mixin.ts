import { createMixin, type MixinFactory, type MixinType } from './mixin.ts'
import { DIRECT_REF, type ElementProps } from '../vnode.ts'
import type { Scheduler } from '../vdom.ts'

/**
 * Callback invoked with the bound node and a lifetime signal.
 */
export type RefCallback<node extends EventTarget> = (node: node, signal: AbortSignal) => void

export type RefMixinDescriptor = {
  type: unknown
  args: [callback: RefCallback<Element>]
}

export type DirectRefSync = (
  prev: DirectRefState | undefined,
  descriptors: RefMixinDescriptor | RefMixinDescriptor[] | undefined,
) => DirectRefState | undefined

let abortError: DOMException | undefined
function getAbortError(): DOMException {
  return (abortError ??= new DOMException('', 'AbortError'))
}

export class DirectRefState {
  #callback?: RefCallback<Element>
  #controller?: AbortController
  #callbacks?: RefCallback<Element>[]
  #controllers?: Array<AbortController | undefined>
  #mounted = 0
  #dom?: Element
  #pendingDom?: Element
  #pendingStart = 0
  #pendingEnd = 0

  sync(descriptors: RefMixinDescriptor | RefMixinDescriptor[] | undefined): boolean {
    if (!descriptors) {
      this.teardown()
      return false
    }
    let list = Array.isArray(descriptors) ? descriptors : null
    let count = list ? list.length : 1
    if (count === 0) {
      this.teardown()
      return false
    }
    if (count === 1 && !this.#callbacks) {
      this.#callback = list ? list[0].args[0] : (descriptors as RefMixinDescriptor).args[0]
      return true
    }
    let callbacks = this.#callbacks
    let controllers = this.#controllers
    if (!callbacks) {
      if (this.#callback) {
        callbacks = this.#callbacks = [this.#callback]
        controllers = this.#controllers = [this.#controller]
      } else {
        callbacks = this.#callbacks = []
        controllers = this.#controllers = []
      }
      this.#callback = undefined
      this.#controller = undefined
    }
    for (let i = 0; i < count; i++) {
      callbacks[i] = list ? list[i].args[0] : (descriptors as RefMixinDescriptor).args[0]
      if (i >= controllers!.length) controllers![i] = undefined
    }
    for (let i = count; i < callbacks.length; i++) {
      let ctrl = controllers![i]
      if (ctrl) {
        ctrl.abort(getAbortError())
        controllers![i] = undefined
      }
    }
    callbacks.length = count
    controllers!.length = count
    if (this.#mounted > count) this.#mounted = count
    return true
  }

  bind(dom: Element, scheduler: Scheduler): void {
    let prevDom = this.#dom
    this.#dom = dom
    if (prevDom !== dom) this.#mounted = 0
    let count = this.#callbacks ? this.#callbacks.length : this.#callback ? 1 : 0
    let start = this.#mounted
    if (start >= count) return
    this.#mounted = count
    if (this.#pendingDom === dom) {
      this.#pendingEnd = count
      return
    }
    this.#pendingDom = dom
    this.#pendingStart = start
    this.#pendingEnd = count
    scheduler.enqueueCommitTarget(this)
  }

  flushBind(): void {
    let dom = this.#pendingDom
    this.#pendingDom = undefined
    if (!dom || this.#dom !== dom) return
    let start = this.#pendingStart
    let callbacks = this.#callbacks
    if (!callbacks) {
      let cb = this.#callback
      if (!cb || start > 0 || this.#pendingEnd < 1) return
      if (cb.length >= 2) {
        let ctrl = (this.#controller = new AbortController())
        cb(dom, ctrl.signal)
      } else {
        ;(cb as (node: Element) => void)(dom)
      }
      return
    }
    let end = Math.min(this.#pendingEnd, callbacks.length)
    let controllers = this.#controllers!
    for (let i = start; i < end; i++) {
      let cb = callbacks[i]
      if (cb.length >= 2) {
        let ctrl = (controllers[i] = new AbortController())
        cb(dom, ctrl.signal)
      } else {
        ;(cb as (node: Element) => void)(dom)
      }
    }
  }

  teardown(): void {
    this.#dom = undefined
    this.#pendingDom = undefined
    this.#mounted = 0
    let controllers = this.#controllers
    if (controllers) {
      for (let i = 0; i < controllers.length; i++) {
        let ctrl = controllers[i]
        if (ctrl) {
          ctrl.abort(getAbortError())
          controllers[i] = undefined
        }
      }
      this.#callbacks = undefined
      this.#controllers = undefined
    } else if (this.#controller) {
      this.#controller.abort(getAbortError())
      this.#controller = undefined
    }
    this.#callback = undefined
  }
}

function syncDirectRefs(
  prev: DirectRefState | undefined,
  descriptors: RefMixinDescriptor | RefMixinDescriptor[] | undefined,
): DirectRefState | undefined {
  if (!descriptors || (Array.isArray(descriptors) && descriptors.length === 0)) {
    prev?.teardown()
    return undefined
  }
  let state = prev ?? new DirectRefState()
  return state.sync(descriptors) ? state : undefined
}

const refMixinSetup: MixinType<Element, [callback: RefCallback<Element>], ElementProps> = (
  handle,
) => {
  let controller: AbortController | undefined

  handle.addEventListener('insert', (event) => {
    if (callback.length >= 2) {
      controller = new AbortController()
      callback(event.node, controller.signal)
    } else {
      ;(callback as (node: Element) => void)(event.node)
    }
  })

  handle.addEventListener('remove', () => {
    if (controller) {
      controller.abort(getAbortError())
      controller = undefined
    }
  })

  let callback: RefCallback<Element> = () => {}
  return (nextCallback: RefCallback<Element>) => {
    callback = nextCallback
    return handle.element
  }
}

/**
 * Calls a callback when an element is inserted and aborts it when removed.
 */
export const ref: MixinFactory<Element, [callback: RefCallback<Element>], ElementProps> =
  createMixin<Element, [callback: RefCallback<Element>], ElementProps>(refMixinSetup, {
    ssr: false,
  })

// Attach direct fast-path hook onto the underlying mixin type produced by createMixin.
Object.defineProperty(ref(() => {}).type, DIRECT_REF, { value: syncDirectRefs })
