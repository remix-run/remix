import { createMixin, renderMixinElement } from '../runtime/mixins/mixin.ts'
import type { MixinDescriptor, MixinFactory, MixinType } from '../runtime/mixins/mixin.ts'
import { DIRECT_CSS, type ElementProps } from '../runtime/vnode.ts'
import type { FrameHandle } from '../runtime/component.ts'
import {
  clientStyleCache,
  DirectCssState,
  getFrameStyleRuntime,
  processStyleClass,
  type CssMixinRuntimeDescriptor,
  type CSSProps,
  type DirectCssSync,
} from './stylesheet.ts'

export {
  DirectCssState,
  processStyleClass,
  type CssMixinRuntimeDescriptor,
  type CSSProps,
  type DirectCssSync,
}

/**
 * Descriptor produced by `css(...)` for composing generated styles with other host mixins.
 */
export type CSSMixinDescriptor = MixinDescriptor<Element, [styles: CSSProps], ElementProps>

function syncDirectCss(
  frame: FrameHandle,
  prev: DirectCssState | undefined,
  descriptors: CssMixinRuntimeDescriptor | CssMixinRuntimeDescriptor[] | undefined,
): DirectCssState | undefined {
  if (!descriptors || (Array.isArray(descriptors) && descriptors.length === 0)) {
    prev?.teardown()
    return undefined
  }
  let state = prev ?? new DirectCssState()
  return state.sync(frame, descriptors) ? state : undefined
}

export const cssMixinType: MixinType<Element, [styles: CSSProps], ElementProps> = (handle) => {
  let activeSelector = ''
  let activeGeneration = -1

  handle.addEventListener('remove', () => {
    if (!activeSelector) return
    getFrameStyleRuntime(handle.frame).styleManager?.remove(activeSelector)
    activeSelector = ''
    activeGeneration = -1
  })

  return (styles, props) => {
    let { styleManager, styleCache = clientStyleCache } = getFrameStyleRuntime(handle.frame)
    let { selector, css: cssText } = processStyleClass(styles, styleCache)
    let styleGeneration = styleManager?.getGeneration?.() ?? 0

    if (styleManager) {
      if (activeSelector && activeSelector !== selector) {
        styleManager.remove(activeSelector)
      }
      if (selector && (activeSelector !== selector || activeGeneration !== styleGeneration)) {
        styleManager.insert(selector, cssText)
      }
      activeSelector = selector
      activeGeneration = selector ? styleGeneration : -1
    }

    if (!selector) {
      return handle.element
    }

    return renderMixinElement(handle.element, {
      ...props,
      className: props?.className ? `${props.className} ${selector}` : selector,
    })
  }
}

Object.defineProperty(cssMixinType, DIRECT_CSS, { value: syncDirectCss })

/**
 * Applies generated class names for CSS object styles.
 */
export const css: MixinFactory<Element, [styles: CSSProps], ElementProps> = createMixin<
  Element,
  [styles: CSSProps],
  ElementProps
>(cssMixinType)
