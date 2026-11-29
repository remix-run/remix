import 'axe-core'
import type axe from 'axe-core'
import type { createRoot } from '@remix-run/component'

// axe-core's browser entry installs its UMD API on window.
declare global {
  interface Window {
    axe: typeof axe
  }
}

export type Overlay = {
  root: ReturnType<typeof createRoot>
  trigger: HTMLElement
  surface: HTMLElement
  outside: HTMLElement
  open(): Promise<void>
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

export async function accessibilityViolations() {
  // Fixtures are unstyled fragments, so contrast and document-level rules cannot be judged.
  // Portal guards immediately redirect focus (covered by the conformance tests). Axe's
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
  return results.violations.map((violation) => ({
    id: violation.id,
    targets: violation.nodes.map((node) => node.target.join(' ')),
  }))
}
