import type { ElementProps, MixinFactory } from '@remix-run/component'

import {
  onPressStart as startMixin,
  onPressEnd as endMixin,
  onLongPress as longMixin,
} from './lib/press.ts'
import type { PressInfo } from './lib/press.ts'

export type { PressInfo } from './lib/press.ts'

/**
 * Calls the handler when a primary pointer or Enter/Space press starts.
 * Does not change click timing. Disabled hosts and modified presses
 * are ignored. Keyboard presses report the center of the host.
 */
export const onPressStart: MixinFactory<
  HTMLElement,
  [handler: (press: PressInfo) => void],
  ElementProps
> = startMixin

/**
 * Calls the handler when a press ends, including cancellation. `cancelled` is true after leaving
 * the host, losing focus, Escape, pointer cancellation, removal, or a consuming long press.
 * Removing this mixin during a press reports a cancelled end.
 * The handler is captured at press start. Updates apply to the next press.
 */
export const onPressEnd: MixinFactory<
  HTMLElement,
  [handler: (press: PressInfo & { cancelled: boolean }) => void],
  ElementProps
> = endMixin

/**
 * Calls the handler after holding a pointer or Enter/Space for `duration` milliseconds (500 by
 * default). Consumes the release click. It does not defer an early click from `fastClick()`.
 * Native Enter activation on buttons, links, summary and button-like inputs is deferred to keyup
 * through an untrusted click. Provide a click or separate control for people who cannot hold.
 * The handler and duration are captured at press start. Updates apply to the next press.
 */
export const onLongPress: MixinFactory<
  HTMLElement,
  [handler: (press: PressInfo) => void, duration?: number],
  ElementProps
> = longMixin
