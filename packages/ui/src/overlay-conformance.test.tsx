import { afterEach, describe, it } from '@remix-run/test'
import { createRoot, on, Portal, type Handle, type RemixNode } from '@remix-run/component'

import * as autocomplete from './autocomplete.tsx'
import * as combobox from './combobox.tsx'
import * as dialog from './dialog.ts'
import * as menu from './menu.tsx'
import * as popover from './popover.ts'
import * as select from './select.tsx'
import * as tooltip from './tooltip.ts'
import { expect } from '@remix-run/assert'
import 'axe-core'
import type axe from 'axe-core'
import { settle } from './test/settle.ts'

// axe-core's browser entry installs its UMD API on window.
declare global {
  interface Window {
    axe: typeof axe
  }
}

type Overlay = {
  root: ReturnType<typeof createRoot>
  trigger: HTMLElement
  surface: HTMLElement
  outside: HTMLElement
  open(): Promise<void>
}

let roots: ReturnType<typeof createRoot>[] = []

function mount(node: RemixNode) {
  let container = document.createElement('div')
  document.body.append(container)
  let root = createRoot(container)
  root.render(node)
  root.flush()
  roots.push(root)
  return { container, root }
}

function get(container: HTMLElement, selector: string) {
  let node = container.querySelector<HTMLElement>(selector)
  if (!node) throw new Error(`Missing ${selector}`)
  return node
}

function click(target: HTMLElement) {
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
}

function key(target: HTMLElement, key: string) {
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }))
}

function pressEscape() {
  let target = document.activeElement ?? document.body
  target.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }),
  )
}

function pressOutside(target: HTMLElement) {
  for (let type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    let Event = type.startsWith('pointer') ? PointerEvent : MouseEvent
    target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true, button: 0 }))
  }
}

async function accessibilityViolations() {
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

afterEach(() => {
  for (let root of roots) {
    root.render(null)
    root.flush()
  }
  roots = []
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('style')
})

function DialogExample() {
  return () => (
    <>
      <button id="outside">Outside</button>
      <dialog.Context>
        <button id="trigger" mix={dialog.trigger()}>
          Open dialog
        </button>
        <dialog.Portal>
          <dialog.SurfaceContext>
            <div mix={dialog.surface()}>
              <h2 mix={dialog.title()}>Profile</h2>
              <button mix={dialog.close()}>Done</button>
            </div>
          </dialog.SurfaceContext>
        </dialog.Portal>
      </dialog.Context>
    </>
  )
}

function NestedDialogExample() {
  return () => (
    <dialog.Context>
      <button id="trigger" mix={dialog.trigger()}>
        Open dialog
      </button>
      <dialog.Portal>
        <dialog.SurfaceContext>
          <div id="parent" mix={dialog.surface()}>
            <h2 mix={dialog.title()}>Parent</h2>
            <dialog.Context>
              <button id="nested-trigger" mix={dialog.trigger()}>
                Open nested
              </button>
              <dialog.Portal>
                <dialog.SurfaceContext>
                  <div id="child" mix={dialog.surface()}>
                    <h2 mix={dialog.title()}>Child</h2>
                    <button mix={dialog.close()}>Done</button>
                  </div>
                </dialog.SurfaceContext>
              </dialog.Portal>
            </dialog.Context>
          </div>
        </dialog.SurfaceContext>
      </dialog.Portal>
    </dialog.Context>
  )
}

function mountDialog() {
  let { container, root } = mount(<DialogExample />)
  let trigger = get(container, '#trigger')
  return {
    root,
    trigger,
    surface: get(document.body, '[role="dialog"]'),
    outside: get(container, '#outside'),
    async open() {
      click(trigger)
      await settle(root)
    },
  } satisfies Overlay
}

function mountNestedDialogs() {
  let { container, root } = mount(<NestedDialogExample />)
  let trigger = get(container, '#trigger')
  let nestedTrigger = get(document.body, '#nested-trigger')
  let outside = document.body
  return {
    parent: {
      root,
      trigger,
      surface: get(document.body, '#parent'),
      outside,
      async open() {
        click(trigger)
        await settle(root)
      },
    } satisfies Overlay,
    child: {
      root,
      trigger: nestedTrigger,
      surface: get(document.body, '#child'),
      outside,
      async open() {
        click(nestedTrigger)
        await settle(root)
      },
    } satisfies Overlay,
  }
}

describe('dialog overlay behavior', () => {
  it('has no axe violations in content and controls while open', async (t) => {
    let overlay = mountDialog()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    expect(await accessibilityViolations()).toEqual([])
  })

  it('moves focus inside on open and back to the trigger on Escape', async (t) => {
    let overlay = mountDialog()
    overlay.trigger.focus()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.contains(document.activeElement)).toBe(true))
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => {
      expect(overlay.surface.hasAttribute('data-open')).toBe(false)
      expect(document.activeElement).toBe(overlay.trigger)
    })
  })

  it('dismisses on an outside press', async (t) => {
    let overlay = mountDialog()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    pressOutside(overlay.outside)
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })

  it('prevents focus on background controls and hides them from screen readers while open', async (t) => {
    let overlay = mountDialog()
    expect(overlay.outside.closest('[inert], [aria-hidden="true"]')).toBe(null)
    await overlay.open()
    await t.waitFor(() => {
      expect(overlay.outside.closest('[inert]')).not.toBe(null)
      expect(overlay.outside.closest('[aria-hidden="true"]')).not.toBe(null)
    })
    expect(overlay.surface.closest('[inert], [aria-hidden="true"]')).toBe(null)
    overlay.outside.focus()
    expect(overlay.surface.contains(document.activeElement)).toBe(true)
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
    expect(overlay.outside.closest('[inert], [aria-hidden="true"]')).toBe(null)
  })

  it('locks page scrolling and restores it on close', async (t) => {
    let overlay = mountDialog()
    let overflow = getComputedStyle(document.documentElement).overflow
    await overlay.open()
    await t.waitFor(() =>
      expect(getComputedStyle(document.documentElement).overflow).toBe('hidden'),
    )
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
    expect(getComputedStyle(document.documentElement).overflow).toBe(overflow)
  })

  it('closes only the topmost nested dialog on Escape', async (t) => {
    let { parent, child } = mountNestedDialogs()
    await parent.open()
    await child.open()
    await t.waitFor(() => expect(child.surface.contains(document.activeElement)).toBe(true))
    pressEscape()
    await settle(parent.root)
    await t.waitFor(() => expect(child.surface.hasAttribute('data-open')).toBe(false))
    expect(parent.surface.hasAttribute('data-open')).toBe(true)
    expect(document.activeElement).toBe(child.trigger)
    pressEscape()
    await settle(parent.root)
    await t.waitFor(() => expect(parent.surface.hasAttribute('data-open')).toBe(false))
  })

  it('keeps data-open until the closing animation finishes', async (t) => {
    let overlay = mountDialog()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('open'))
    let animation = overlay.surface.animate({ opacity: [1, 0] }, { duration: 10000 })
    animation.pause()
    t.after(() => animation.cancel())
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('closed'))
    expect(overlay.surface.hasAttribute('data-open')).toBe(true)
    expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
    animation.finish()
    await animation.finished
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })
})

function PopoverExample(handle: Handle) {
  let open = false
  let nestedOpen = false
  return () => (
    <popover.Context>
      <button id="outside">Outside</button>
      <button
        id="anchor"
        mix={[
          popover.anchor({ placement: 'bottom-start' }),
          popover.focusOnHide(),
          on('click', () => {
            open = true
            void handle.update()
          }),
        ]}
      >
        Open popover
      </button>
      <popover.Portal>
        <popover.SurfaceContext>
          <div
            id="surface"
            role="group"
            aria-label="Popover"
            mix={popover.surface({
              open,
              onHide() {
                open = false
                void handle.update()
              },
            })}
          >
            <button id="inside" mix={popover.focusOnShow()}>
              Inside
            </button>
            <popover.Context>
              <button
                id="nested-anchor"
                mix={[
                  popover.anchor({ placement: 'bottom-start' }),
                  popover.focusOnHide(),
                  on('click', () => {
                    nestedOpen = true
                    void handle.update()
                  }),
                ]}
              >
                Open nested
              </button>
              <popover.Portal>
                <popover.SurfaceContext>
                  <div
                    id="nested-surface"
                    role="group"
                    aria-label="Nested popover"
                    mix={popover.surface({
                      open: nestedOpen,
                      onHide() {
                        nestedOpen = false
                        void handle.update()
                      },
                    })}
                  >
                    <button id="nested-inside" mix={popover.focusOnShow()}>
                      Nested inside
                    </button>
                  </div>
                </popover.SurfaceContext>
              </popover.Portal>
            </popover.Context>
          </div>
        </popover.SurfaceContext>
      </popover.Portal>
    </popover.Context>
  )
}

function mountPopover() {
  let { container, root } = mount(<PopoverExample />)
  let trigger = get(container, '#anchor')
  let nestedTrigger = get(document.body, '#nested-anchor')
  let outside = get(container, '#outside')
  return {
    parent: {
      root,
      trigger,
      surface: get(document.body, '#surface'),
      outside,
      async open() {
        click(trigger)
        await settle(root)
      },
    } satisfies Overlay,
    child: {
      root,
      trigger: nestedTrigger,
      surface: get(document.body, '#nested-surface'),
      outside,
      async open() {
        click(nestedTrigger)
        await settle(root)
      },
    } satisfies Overlay,
  }
}

describe('popover overlay behavior', () => {
  it('has no axe violations in content and controls while open', async (t) => {
    let overlay = mountPopover().parent
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    expect(await accessibilityViolations()).toEqual([])
  })

  it('moves focus inside on open and back to the trigger on Escape', async (t) => {
    let overlay = mountPopover().parent
    overlay.trigger.focus()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.contains(document.activeElement)).toBe(true))
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => {
      expect(overlay.surface.hasAttribute('data-open')).toBe(false)
      expect(document.activeElement).toBe(overlay.trigger)
    })
  })

  it('dismisses on an outside press', async (t) => {
    let overlay = mountPopover().parent
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    pressOutside(overlay.outside)
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })

  it('locks page scrolling and restores it on close', async (t) => {
    let overlay = mountPopover().parent
    let overflow = getComputedStyle(document.documentElement).overflow
    await overlay.open()
    await t.waitFor(() =>
      expect(getComputedStyle(document.documentElement).overflow).toBe('hidden'),
    )
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
    expect(getComputedStyle(document.documentElement).overflow).toBe(overflow)
  })

  it("redirects focus immediately when a portal's hidden tab stop receives focus", async (t) => {
    let overlay = mountPopover().parent
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.contains(document.activeElement)).toBe(true))
    let focused = document.activeElement
    let guards = document.querySelectorAll<HTMLElement>('[data-rmx-focus-guard][tabindex="0"]')
    expect(guards.length > 0).toBe(true)
    for (let guard of guards) {
      if (focused instanceof HTMLElement) focused.focus()
      guard.focus()
      expect(document.activeElement).not.toBe(guard)
      expect(document.activeElement?.hasAttribute('data-rmx-focus-guard')).toBe(false)
    }
    expect(overlay.surface.hasAttribute('data-open')).toBe(true)
  })

  it('closes only the topmost nested popover on Escape', async (t) => {
    let { parent, child } = mountPopover()
    await parent.open()
    await child.open()
    await t.waitFor(() => expect(child.surface.contains(document.activeElement)).toBe(true))
    pressEscape()
    await settle(parent.root)
    await t.waitFor(() => expect(child.surface.hasAttribute('data-open')).toBe(false))
    expect(parent.surface.hasAttribute('data-open')).toBe(true)
    expect(document.activeElement).toBe(child.trigger)
    pressEscape()
    await settle(parent.root)
    await t.waitFor(() => expect(parent.surface.hasAttribute('data-open')).toBe(false))
  })

  it('keeps data-open until the closing animation finishes', async (t) => {
    let overlay = mountPopover().parent
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('open'))
    let animation = overlay.surface.animate({ opacity: [1, 0] }, { duration: 10000 })
    animation.pause()
    t.after(() => animation.cancel())
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('closed'))
    expect(overlay.surface.hasAttribute('data-open')).toBe(true)
    expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
    animation.finish()
    await animation.finished
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })
})

function MenuExample() {
  return () => (
    <>
      <button id="outside">Outside</button>
      <menu.Context label="Actions">
        <button id="trigger" mix={menu.trigger()}>
          Actions
        </button>
        <menu.Portal>
          <menu.PopoverContext>
            <div id="surface" mix={menu.popover()}>
              <div mix={menu.list()}>
                <div mix={menu.item({ name: 'rename', label: 'Rename' })}>Rename</div>
                <div mix={menu.item({ name: 'save', label: 'Save' })}>Save</div>
              </div>
            </div>
          </menu.PopoverContext>
        </menu.Portal>
      </menu.Context>
    </>
  )
}

function mountMenu() {
  let { container, root } = mount(<MenuExample />)
  let trigger = get(container, '#trigger')
  return {
    root,
    trigger,
    surface: get(document.body, '#surface'),
    outside: get(container, '#outside'),
    async open() {
      click(trigger)
      await settle(root)
    },
  } satisfies Overlay
}

describe('menu overlay behavior', () => {
  it('has no axe violations in content and controls while open', async (t) => {
    let overlay = mountMenu()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    expect(await accessibilityViolations()).toEqual([])
  })

  it('moves focus inside on open and back to the trigger on Escape', async (t) => {
    let overlay = mountMenu()
    overlay.trigger.focus()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.contains(document.activeElement)).toBe(true))
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => {
      expect(overlay.surface.hasAttribute('data-open')).toBe(false)
      expect(document.activeElement).toBe(overlay.trigger)
    })
  })

  it('dismisses on an outside press', async (t) => {
    let overlay = mountMenu()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    pressOutside(overlay.outside)
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })

  it('locks page scrolling and restores it on close', async (t) => {
    let overlay = mountMenu()
    let overflow = getComputedStyle(document.documentElement).overflow
    await overlay.open()
    await t.waitFor(() =>
      expect(getComputedStyle(document.documentElement).overflow).toBe('hidden'),
    )
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
    expect(getComputedStyle(document.documentElement).overflow).toBe(overflow)
  })

  it("redirects focus immediately when a portal's hidden tab stop receives focus", async (t) => {
    let overlay = mountMenu()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.contains(document.activeElement)).toBe(true))
    let focused = document.activeElement
    let guards = document.querySelectorAll<HTMLElement>('[data-rmx-focus-guard][tabindex="0"]')
    expect(guards.length > 0).toBe(true)
    for (let guard of guards) {
      if (focused instanceof HTMLElement) focused.focus()
      guard.focus()
      expect(document.activeElement).not.toBe(guard)
      expect(document.activeElement?.hasAttribute('data-rmx-focus-guard')).toBe(false)
    }
    expect(overlay.surface.hasAttribute('data-open')).toBe(true)
  })

  it('keeps data-open until the closing animation finishes', async (t) => {
    let overlay = mountMenu()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('open'))
    let animation = overlay.surface.animate({ opacity: [1, 0] }, { duration: 10000 })
    animation.pause()
    t.after(() => animation.cancel())
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('closed'))
    expect(overlay.surface.hasAttribute('data-open')).toBe(true)
    expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
    animation.finish()
    await animation.finished
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })
})

function SelectExample() {
  return () => (
    <>
      <button id="outside">Outside</button>
      <select.Context defaultLabel="Select a framework">
        <button id="trigger" type="button" mix={select.trigger()}>
          Select a framework
        </button>
        <select.Portal>
          <select.PopoverContext>
            <div id="surface" mix={select.popover()}>
              <div aria-label="Framework" mix={select.list()}>
                <div mix={select.option({ label: 'Remix framework', value: 'remix' })}>Remix</div>
                <div mix={select.option({ label: 'React framework', value: 'react' })}>React</div>
              </div>
            </div>
          </select.PopoverContext>
        </select.Portal>
      </select.Context>
    </>
  )
}

function mountSelect() {
  let { container, root } = mount(<SelectExample />)
  let trigger = get(container, '#trigger')
  return {
    root,
    trigger,
    surface: get(document.body, '#surface'),
    outside: get(container, '#outside'),
    async open() {
      click(trigger)
      await settle(root)
    },
  } satisfies Overlay
}

describe('select overlay behavior', () => {
  it('has no axe violations in content and controls while open', async (t) => {
    let overlay = mountSelect()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    expect(await accessibilityViolations()).toEqual([])
  })

  it('moves focus inside on open and back to the trigger on Escape', async (t) => {
    let overlay = mountSelect()
    overlay.trigger.focus()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.contains(document.activeElement)).toBe(true))
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => {
      expect(overlay.surface.hasAttribute('data-open')).toBe(false)
      expect(document.activeElement).toBe(overlay.trigger)
    })
  })

  it('dismisses on an outside press', async (t) => {
    let overlay = mountSelect()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    pressOutside(overlay.outside)
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })

  it('locks page scrolling and restores it on close', async (t) => {
    let overlay = mountSelect()
    let overflow = getComputedStyle(document.documentElement).overflow
    await overlay.open()
    await t.waitFor(() =>
      expect(getComputedStyle(document.documentElement).overflow).toBe('hidden'),
    )
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
    expect(getComputedStyle(document.documentElement).overflow).toBe(overflow)
  })

  it("redirects focus immediately when a portal's hidden tab stop receives focus", async (t) => {
    let overlay = mountSelect()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.contains(document.activeElement)).toBe(true))
    let focused = document.activeElement
    let guards = document.querySelectorAll<HTMLElement>('[data-rmx-focus-guard][tabindex="0"]')
    expect(guards.length > 0).toBe(true)
    for (let guard of guards) {
      if (focused instanceof HTMLElement) focused.focus()
      guard.focus()
      expect(document.activeElement).not.toBe(guard)
      expect(document.activeElement?.hasAttribute('data-rmx-focus-guard')).toBe(false)
    }
    expect(overlay.surface.hasAttribute('data-open')).toBe(true)
  })

  it('keeps data-open until the closing animation finishes', async (t) => {
    let overlay = mountSelect()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('open'))
    let animation = overlay.surface.animate({ opacity: [1, 0] }, { duration: 10000 })
    animation.pause()
    t.after(() => animation.cancel())
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('closed'))
    expect(overlay.surface.hasAttribute('data-open')).toBe(true)
    expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
    animation.finish()
    await animation.finished
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })
})

function ComboboxExample() {
  return () => (
    <>
      <button id="outside">Outside</button>
      <combobox.Context>
        <div>
          <input id="trigger" aria-label="Framework" mix={combobox.input()} />
          <combobox.Portal>
            <combobox.PopoverContext>
              <div id="surface" mix={combobox.popover()}>
                <div mix={combobox.list()}>
                  <div mix={combobox.option({ label: 'Remix framework', value: 'remix' })}>
                    Remix
                  </div>
                  <div mix={combobox.option({ label: 'React framework', value: 'react' })}>
                    React
                  </div>
                </div>
              </div>
            </combobox.PopoverContext>
          </combobox.Portal>
        </div>
      </combobox.Context>
    </>
  )
}

function mountCombobox() {
  let { container, root } = mount(<ComboboxExample />)
  let trigger = get(container, '#trigger')
  return {
    root,
    trigger,
    surface: get(document.body, '#surface'),
    outside: get(container, '#outside'),
    async open() {
      trigger.focus()
      key(trigger, 'ArrowDown')
      await settle(root)
    },
  } satisfies Overlay
}

describe('combobox overlay behavior', () => {
  it('has no axe violations in content and controls while open', async (t) => {
    let overlay = mountCombobox()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    expect(await accessibilityViolations()).toEqual([])
  })

  it('keeps focus on the input while open and after close', async (t) => {
    let overlay = mountCombobox()
    overlay.trigger.focus()
    await overlay.open()
    await t.waitFor(() => {
      expect(overlay.surface.hasAttribute('data-open')).toBe(true)
      expect(document.activeElement).toBe(overlay.trigger)
    })
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => {
      expect(overlay.surface.hasAttribute('data-open')).toBe(false)
      expect(document.activeElement).toBe(overlay.trigger)
    })
  })

  it('dismisses on an outside press', async (t) => {
    let overlay = mountCombobox()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    pressOutside(overlay.outside)
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })

  it('locks page scrolling and restores it on close', async (t) => {
    let overlay = mountCombobox()
    let overflow = getComputedStyle(document.documentElement).overflow
    await overlay.open()
    await t.waitFor(() =>
      expect(getComputedStyle(document.documentElement).overflow).toBe('hidden'),
    )
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
    expect(getComputedStyle(document.documentElement).overflow).toBe(overflow)
  })

  it('keeps data-open until the closing animation finishes', async (t) => {
    let overlay = mountCombobox()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('open'))
    let animation = overlay.surface.animate({ opacity: [1, 0] }, { duration: 10000 })
    animation.pause()
    t.after(() => animation.cancel())
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('closed'))
    expect(overlay.surface.hasAttribute('data-open')).toBe(true)
    expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
    animation.finish()
    await animation.finished
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })
})

function AutocompleteExample() {
  return () => (
    <>
      <button id="outside">Outside</button>
      <autocomplete.Context name="framework">
        <div>
          <input id="trigger" aria-label="Framework" mix={autocomplete.input()} />
          <autocomplete.Portal>
            <autocomplete.PopoverContext>
              <div id="surface" mix={autocomplete.popover()}>
                <div aria-label="Frameworks" mix={autocomplete.list()}>
                  <div mix={autocomplete.option({ value: 'Remix' })}>Remix</div>
                  <div mix={autocomplete.option({ value: 'React' })}>React</div>
                </div>
              </div>
            </autocomplete.PopoverContext>
          </autocomplete.Portal>
        </div>
      </autocomplete.Context>
    </>
  )
}

function mountAutocomplete() {
  let { container, root } = mount(<AutocompleteExample />)
  let trigger = get(container, '#trigger')
  return {
    root,
    trigger,
    surface: get(document.body, '#surface'),
    outside: get(container, '#outside'),
    async open() {
      trigger.focus()
      key(trigger, 'ArrowDown')
      await settle(root)
    },
  } satisfies Overlay
}

describe('autocomplete overlay behavior', () => {
  it('has no axe violations in content and controls while open', async (t) => {
    let overlay = mountAutocomplete()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    expect(await accessibilityViolations()).toEqual([])
  })

  it('keeps focus on the input while open and after close', async (t) => {
    let overlay = mountAutocomplete()
    overlay.trigger.focus()
    await overlay.open()
    await t.waitFor(() => {
      expect(overlay.surface.hasAttribute('data-open')).toBe(true)
      expect(document.activeElement).toBe(overlay.trigger)
    })
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => {
      expect(overlay.surface.hasAttribute('data-open')).toBe(false)
      expect(document.activeElement).toBe(overlay.trigger)
    })
  })

  it('dismisses on an outside press', async (t) => {
    let overlay = mountAutocomplete()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    pressOutside(overlay.outside)
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })

  it('locks page scrolling and restores it on close', async (t) => {
    let overlay = mountAutocomplete()
    let overflow = getComputedStyle(document.documentElement).overflow
    await overlay.open()
    await t.waitFor(() =>
      expect(getComputedStyle(document.documentElement).overflow).toBe('hidden'),
    )
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
    expect(getComputedStyle(document.documentElement).overflow).toBe(overflow)
  })

  it('keeps data-open until the closing animation finishes', async (t) => {
    let overlay = mountAutocomplete()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('open'))
    let animation = overlay.surface.animate({ opacity: [1, 0] }, { duration: 10000 })
    animation.pause()
    t.after(() => animation.cancel())
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('closed'))
    expect(overlay.surface.hasAttribute('data-open')).toBe(true)
    expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
    animation.finish()
    await animation.finished
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })
})

function TooltipExample() {
  return () => (
    <>
      <button id="outside">Outside</button>
      <tooltip.Context>
        <button id="trigger" aria-label="Copy link" mix={tooltip.trigger()}>
          Copy
        </button>
        <Portal>
          <div id="surface" mix={tooltip.popup()}>
            Copy link
          </div>
        </Portal>
      </tooltip.Context>
    </>
  )
}

function mountTooltip() {
  let { container, root } = mount(<TooltipExample />)
  let trigger = get(container, '#trigger')
  return {
    root,
    trigger,
    surface: get(document.body, '#surface'),
    outside: get(container, '#outside'),
    async open() {
      trigger.focus()
      await settle(root)
    },
  } satisfies Overlay
}

describe('tooltip overlay behavior', () => {
  it('has no axe violations while open', async (t) => {
    let overlay = mountTooltip()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    expect(await accessibilityViolations()).toEqual([])
  })

  it('closes on Escape without moving focus', async (t) => {
    let overlay = mountTooltip()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    expect(document.activeElement).toBe(overlay.trigger)
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
    expect(document.activeElement).toBe(overlay.trigger)
  })

  it('dismisses on an outside press', async (t) => {
    let overlay = mountTooltip()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(true))
    pressOutside(overlay.outside)
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })

  it('keeps data-open until the closing animation finishes', async (t) => {
    let overlay = mountTooltip()
    await overlay.open()
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('open'))
    let animation = overlay.surface.animate({ opacity: [1, 0] }, { duration: 10000 })
    animation.pause()
    t.after(() => animation.cancel())
    pressEscape()
    await settle(overlay.root)
    await t.waitFor(() => expect(overlay.surface.getAttribute('data-state')).toBe('closed'))
    expect(overlay.surface.hasAttribute('data-open')).toBe(true)
    animation.finish()
    await animation.finished
    await t.waitFor(() => expect(overlay.surface.hasAttribute('data-open')).toBe(false))
  })
})
