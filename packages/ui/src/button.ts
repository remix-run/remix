import { createElement, createMixin, on, ref } from '@remix-run/component'
import type { ElementProps, MixinFactory } from '@remix-run/component'

/**
 * Options for the `button()` mixin.
 */
export interface ButtonOptions {
  /**
   * Whether the button is disabled and ignores user interaction.
   */
  disabled?: boolean
  /**
   * Keeps the button focusable and hoverable when disabled by using `aria-disabled="true"`
   * instead of the native `disabled` attribute.
   *
   * @default false
   */
  focusableWhenDisabled?: boolean
  /**
   * Overrides the resolved `tabIndex` when the button is focusable.
   */
  tabIndex?: number
}

function propIsTrue(value: unknown): boolean {
  return value === true || value === 'true' || value === ''
}

function isValidLinkElement(node: Element): boolean {
  return node.tagName === 'A' && Boolean(node.getAttribute('href'))
}

function dispatchClick(target: Element, sourceEvent: KeyboardEvent) {
  let view = target.ownerDocument.defaultView
  let EventConstructor = view?.PointerEvent ?? view?.MouseEvent ?? MouseEvent
  target.dispatchEvent(
    new EventConstructor('click', {
      bubbles: true,
      cancelable: true,
      composed: true,
      detail: 0,
      shiftKey: sourceEvent.shiftKey,
      ctrlKey: sourceEvent.ctrlKey,
      altKey: sourceEvent.altKey,
      metaKey: sourceEvent.metaKey,
    }),
  )
}

const buttonMixin: MixinFactory<HTMLElement, [options?: ButtonOptions], ElementProps> = createMixin<
  HTMLElement,
  [options?: ButtonOptions],
  ElementProps
>((handle, hostType) => {
  let isNativeButton = hostType === 'button'
  let isAnchor = hostType === 'a'
  let spacePressed = false
  let currentDisabled = false

  function blockDisabledEvent(event: Event) {
    if (!currentDisabled) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  function preventDisabledActivationKey(event: KeyboardEvent) {
    if (!currentDisabled || event.target !== event.currentTarget) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
    }
  }

  return (options = {}, props = options as ElementProps) => {
    if (props === options) {
      options = {}
    }

    let ariaDisabledProp = propIsTrue(props['aria-disabled'])
    let nativeDisabledSource = options.disabled === true || propIsTrue(props.disabled)
    let disabled = nativeDisabledSource || ariaDisabledProp
    let focusableWhenDisabled =
      options.focusableWhenDisabled ?? (ariaDisabledProp && !nativeDisabledSource)

    currentDisabled = disabled
    if (disabled) {
      spacePressed = false
    }

    let hostTabIndex = props.tabIndex ?? props.tabindex
    let tabIndex = isNativeButton
      ? (options.tabIndex ?? hostTabIndex)
      : disabled && !focusableWhenDisabled
        ? isAnchor && Boolean(props.href)
          ? -1
          : undefined
        : (options.tabIndex ?? hostTabIndex ?? 0)

    let nextProps: ElementProps = {
      ...props,
      role: isNativeButton ? props.role : (props.role ?? 'button'),
      type: isNativeButton && props.type === undefined ? 'button' : props.type,
      disabled: isNativeButton
        ? disabled && !focusableWhenDisabled
          ? true
          : undefined
        : props.disabled,
      'aria-disabled': disabled && (!isNativeButton || focusableWhenDisabled) ? 'true' : undefined,
      'data-disabled': disabled ? '' : undefined,
      tabIndex,
    }
    if ('tabindex' in nextProps) {
      nextProps.tabindex = undefined
    }

    return createElement(handle.element, {
      ...nextProps,
      mix: [
        // Block implicit form submission when Enter in an input targets a focusable disabled submit button.
        isNativeButton &&
          ref((node: HTMLElement, signal) => {
            node.getRootNode().addEventListener(
              'submit',
              (event) => {
                if (currentDisabled && (event as SubmitEvent).submitter === node) {
                  event.preventDefault()
                  event.stopImmediatePropagation()
                }
              },
              { capture: true, signal },
            )
          }),
        // Capture-phase guards run before sibling bubble listeners regardless of mix order.
        on<HTMLElement, 'click'>('click', blockDisabledEvent, true),
        on<HTMLElement, 'pointerdown'>('pointerdown', blockDisabledEvent, true),
        on<HTMLElement, 'mousedown'>('mousedown', blockDisabledEvent, true),
        on<HTMLElement, 'keydown'>('keydown', preventDisabledActivationKey, true),
        on<HTMLElement, 'keyup'>('keyup', preventDisabledActivationKey, true),
        !isNativeButton &&
          on<HTMLElement, 'keydown'>('keydown', (event) => {
            if (
              currentDisabled ||
              event.target !== event.currentTarget ||
              event.defaultPrevented ||
              event.isComposing
            ) {
              return
            }

            if (event.key === 'Enter') {
              if (isValidLinkElement(event.currentTarget)) return
              event.preventDefault()
              dispatchClick(event.currentTarget, event)
              return
            }

            if (event.key === ' ') {
              event.preventDefault()
              spacePressed = true
            }
          }),
        !isNativeButton &&
          on<HTMLElement, 'keyup'>('keyup', (event) => {
            if (!spacePressed || event.key !== ' ') return
            spacePressed = false

            if (
              currentDisabled ||
              event.target !== event.currentTarget ||
              event.defaultPrevented ||
              event.isComposing
            ) {
              return
            }

            event.preventDefault()
            dispatchClick(event.currentTarget, event)
          }),
        !isNativeButton &&
          on<HTMLElement, 'blur'>('blur', () => {
            spacePressed = false
          }),
      ],
    })
  }
})

/**
 * Adds accessible button behavior, `data-disabled`, and optional `focusableWhenDisabled`
 * support to native `<button>` elements and non-native hosts.
 */
export const button = buttonMixin
