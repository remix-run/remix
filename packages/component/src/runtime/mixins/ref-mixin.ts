import { createMixin, type MixinFactory, type MixinType } from './mixin.ts'
import { sharedAbortError, type ElementProps } from '../vnode.ts'

/**
 * Callback invoked with the bound node and a lifetime signal.
 */
export type RefCallback<node extends EventTarget> = (node: node, signal: AbortSignal) => void

const refMixinSetup: MixinType<Element, [callback: RefCallback<Element>], ElementProps> = (
  handle,
) => {
  let controller: AbortController | undefined

  handle.addEventListener('insert', (event) => {
    controller = new AbortController()
    callback(event.node, controller.signal)
  })

  handle.addEventListener('remove', () => {
    if (controller) {
      controller.abort(sharedAbortError)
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
