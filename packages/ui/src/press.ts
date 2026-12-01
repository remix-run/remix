import type { ElementProps, MixinFactory } from '@remix-run/component'

import {
  press as pressMixin,
  onPressStart as startMixin,
  onPressEnd as endMixin,
  onLongPress as longMixin,
} from './lib/press.ts'
import type { LongPressOptions, PressInfo } from './lib/press.ts'

export type { LongPressOptions, PressInfo } from './lib/press.ts'

/**
 * Runs the host's existing click behavior on primary mouse press instead of release.
 * Touch, pen, keyboard and assistive technology keep their native clicks. The early click is
 * untrusted, and the trailing browser click is suppressed at the host. Ancestor capture listeners
 * can still see both. Early activation gives up dragging away before release to cancel.
 *
 * Compose with `onPressStart` and `onPressEnd` for feedback. Adding `onLongPress` keeps activation
 * on release so a hold can consume it.
 *
 * @example
 * ```tsx
 * <button mix={[tabs.tab({ name: 'account' }), press()]}>Account</button>
 * ```
 */
export const press: MixinFactory<HTMLElement, [], ElementProps> = pressMixin

/**
 * Calls the handler when a primary pointer or Enter/Space press starts, before an early click.
 * Works without `press()` and does not change click timing. Disabled hosts and modified presses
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
 * Works without `press()`. Removing this mixin during a press reports a cancelled end.
 * The handler is captured at press start. Updates apply to the next press.
 */
export const onPressEnd: MixinFactory<
  HTMLElement,
  [handler: (press: PressInfo & { cancelled: boolean }) => void],
  ElementProps
> = endMixin

/**
 * Calls the handler after holding a pointer or Enter/Space for `duration` milliseconds (500 by
 * default). Consumes the release click and keeps activation on release even alongside `press()`.
 * Native Enter activation on buttons, links, summary and button-like inputs is deferred to keyup
 * through an untrusted click. Provide a click or separate control for people who cannot hold.
 * The handler and duration are captured at press start. Updates apply to the next press.
 */
export const onLongPress: MixinFactory<
  HTMLElement,
  [handler: (press: PressInfo) => void, options?: LongPressOptions],
  ElementProps
> = longMixin
