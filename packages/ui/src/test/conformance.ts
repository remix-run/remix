import { expect } from '@remix-run/assert'
import type { TestContext } from '@remix-run/test'
import 'axe-core'
import type axe from 'axe-core'
import type { createRoot } from '@remix-run/component'
import { settle } from './settle.ts'

// axe-core's browser entry installs its UMD API on window.
declare global {
  interface Window {
    axe: typeof axe
  }
}

export type Overlay = {
  root: ReturnType<typeof createRoot>
  /** Element that receives focus again when the overlay closes. */
  trigger: HTMLElement
  /** Element that carries `data-open` and `data-state`. */
  surface: HTMLElement
  /** Focusable content that is not part of the overlay. */
  outside: HTMLElement
  /** Opens the overlay the way a user would and waits for it to settle. */
  open(): Promise<void>
}

export type OverlayOptions = {
  /** The overlay keeps focus on its trigger (for example, a combobox input). */
  focusStaysOnTrigger?: boolean
}

export function isOpen(surface: HTMLElement) {
  return surface.hasAttribute('data-open')
}

export function pressEscape() {
  let target = document.activeElement ?? document.body
  target.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }),
  )
}

export function pressOutside(target: HTMLElement) {
  for (let type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    let Event = type.startsWith('pointer') ? PointerEvent : MouseEvent
    target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true, button: 0 }))
  }
}

export async function expectAccessible(t: TestContext, overlay: Overlay) {
  await overlay.open()
  await t.waitFor(() => expect(isOpen(overlay.surface)).toBe(true))
  // Fixtures are unstyled fragments, so contrast and document-level rules cannot be judged.
  // Portal guards immediately redirect focus (covered by portal e2e tests). Axe's
  // aria-hidden-focus check cannot detect addEventListener-based focus redirection.
  let results = await window.axe.run(
    { exclude: ['[data-rmx-focus-guard]'] },
    {
      rules: {
        'color-contrast': { enabled: false },
        'html-has-lang': { enabled: false },
        'landmark-one-main': { enabled: false },
        'page-has-heading-one': { enabled: false },
        region: { enabled: false },
      },
    },
  )
  expect(
    results.violations.map((violation) => ({
      id: violation.id,
      targets: violation.nodes.map((node) => node.target.join(' ')),
    })),
  ).toEqual([])
}

export async function expectFocusMovesInAndReturns(
  t: TestContext,
  overlay: Overlay,
  options: OverlayOptions = {},
) {
  overlay.trigger.focus()
  await overlay.open()
  await t.waitFor(() => {
    if (options.focusStaysOnTrigger) {
      expect(document.activeElement).toBe(overlay.trigger)
    } else {
      expect(overlay.surface.contains(document.activeElement)).toBe(true)
    }
  })
  pressEscape()
  await settle(overlay.root)
  await t.waitFor(() => expect(isOpen(overlay.surface)).toBe(false))
  await t.waitFor(() => expect(document.activeElement).toBe(overlay.trigger))
}

export async function expectEscapeClosesTopmostOnly(
  t: TestContext,
  parent: Overlay,
  child: Overlay,
) {
  await parent.open()
  await child.open()
  await t.waitFor(() => expect(child.surface.contains(document.activeElement)).toBe(true))
  pressEscape()
  await settle(parent.root)
  await t.waitFor(() => expect(isOpen(child.surface)).toBe(false))
  expect(isOpen(parent.surface)).toBe(true)
  pressEscape()
  await settle(parent.root)
  await t.waitFor(() => expect(isOpen(parent.surface)).toBe(false))
}

export async function expectOutsidePressDismisses(t: TestContext, overlay: Overlay) {
  await overlay.open()
  await t.waitFor(() => expect(isOpen(overlay.surface)).toBe(true))
  pressOutside(overlay.outside)
  await settle(overlay.root)
  await t.waitFor(() => expect(isOpen(overlay.surface)).toBe(false))
}

export async function expectOutsideShielded(t: TestContext, overlay: Overlay) {
  function shielded() {
    return {
      inert: overlay.outside.closest('[inert]') !== null,
      ariaHidden: overlay.outside.closest('[aria-hidden="true"]') !== null,
    }
  }
  expect(shielded()).toEqual({ inert: false, ariaHidden: false })
  await overlay.open()
  await t.waitFor(() => expect(shielded()).toEqual({ inert: true, ariaHidden: true }))
  expect(overlay.surface.closest('[inert], [aria-hidden="true"]')).toBe(null)
  pressEscape()
  await settle(overlay.root)
  await t.waitFor(() => expect(isOpen(overlay.surface)).toBe(false))
  expect(shielded()).toEqual({ inert: false, ariaHidden: false })
}

export async function expectScrollLockAppliedAndRestored(t: TestContext, overlay: Overlay) {
  let overflow = getComputedStyle(document.documentElement).overflow
  await overlay.open()
  await t.waitFor(() => expect(getComputedStyle(document.documentElement).overflow).toBe('hidden'))
  pressEscape()
  await settle(overlay.root)
  await t.waitFor(() => expect(isOpen(overlay.surface)).toBe(false))
  expect(getComputedStyle(document.documentElement).overflow).toBe(overflow)
}

export async function expectExitRetainsLayer(t: TestContext, overlay: Overlay) {
  await overlay.open()
  await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('open'))
  let animation = overlay.surface.animate({ opacity: [1, 0] }, { duration: 10000 })
  animation.pause()
  t.after(() => animation.cancel())
  pressEscape()
  await settle(overlay.root)
  await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('closed'))
  expect(isOpen(overlay.surface)).toBe(true)
  animation.finish()
  await animation.finished
  await t.waitFor(() => expect(isOpen(overlay.surface)).toBe(false))
}
