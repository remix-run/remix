import { afterEach, describe, it } from '@remix-run/test'
import { createRoot, on } from '@remix-run/component'
import type { Handle, RemixNode } from '@remix-run/component'

import * as combobox from '../combobox.tsx'
import * as dialog from '../dialog.ts'
import * as menu from '../menu.tsx'
import * as popover from '../popover.ts'
import * as select from '../select.tsx'
import {
  expectAccessible,
  expectEscapeClosesTopmostOnly,
  expectExitRetainsLayer,
  expectFocusMovesInAndReturns,
  expectOutsidePressDismisses,
  expectOutsideShielded,
  expectScrollLockAppliedAndRestored,
} from './conformance.ts'

import type { Overlay } from './conformance.ts'
import { settle } from './settle.ts'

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
        <dialog.SurfaceContext>
          <div mix={dialog.surface()}>
            <h2 mix={dialog.title()}>Profile</h2>
            <button id="nested-trigger" mix={dialog.trigger()}>
              Open nested
            </button>
            <button mix={dialog.close()}>Done</button>
          </div>
        </dialog.SurfaceContext>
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
      <dialog.SurfaceContext>
        <div id="parent" mix={dialog.surface()}>
          <h2 mix={dialog.title()}>Parent</h2>
          <dialog.Context>
            <button id="nested-trigger" mix={dialog.trigger()}>
              Open nested
            </button>
            <dialog.SurfaceContext>
              <div id="child" mix={dialog.surface()}>
                <h2 mix={dialog.title()}>Child</h2>
                <button mix={dialog.close()}>Done</button>
              </div>
            </dialog.SurfaceContext>
          </dialog.Context>
        </div>
      </dialog.SurfaceContext>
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

function PopoverExample(handle: Handle<{ nested?: boolean }>) {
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
          </popover.Context>
        </div>
      </popover.SurfaceContext>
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

function MenuExample() {
  return () => (
    <>
      <button id="outside">Outside</button>
      <menu.Context label="Actions">
        <button id="trigger" mix={menu.trigger()}>
          Actions
        </button>
        <menu.PopoverContext>
          <div id="surface" mix={menu.popover()}>
            <div mix={menu.list()}>
              <div mix={menu.item({ name: 'rename', label: 'Rename' })}>Rename</div>
              <div mix={menu.item({ name: 'save', label: 'Save' })}>Save</div>
            </div>
          </div>
        </menu.PopoverContext>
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

function SelectExample() {
  return () => (
    <>
      <button id="outside">Outside</button>
      <select.Context defaultLabel="Select a framework">
        <button id="trigger" type="button" mix={select.trigger()}>
          Select a framework
        </button>
        <select.PopoverContext>
          <div id="surface" mix={select.popover()}>
            <div aria-label="Framework" mix={select.list()}>
              <div mix={select.option({ label: 'Remix framework', value: 'remix' })}>Remix</div>
              <div mix={select.option({ label: 'React framework', value: 'react' })}>React</div>
            </div>
          </div>
        </select.PopoverContext>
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

function ComboboxExample() {
  return () => (
    <>
      <button id="outside">Outside</button>
      <combobox.Context>
        <div>
          <input id="trigger" aria-label="Framework" mix={combobox.input()} />
          <combobox.PopoverContext>
            <div id="surface" mix={combobox.popover()}>
              <div mix={combobox.list()}>
                <div mix={combobox.option({ label: 'Remix framework', value: 'remix' })}>Remix</div>
                <div mix={combobox.option({ label: 'React framework', value: 'react' })}>React</div>
              </div>
            </div>
          </combobox.PopoverContext>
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

describe('overlay conformance: dialog', () => {
  it('has no axe violations while open', async (t) => {
    await expectAccessible(t, mountDialog())
  })

  it('moves focus in on open and back to the trigger on close', async (t) => {
    await expectFocusMovesInAndReturns(t, mountDialog())
  })

  it('closes only the topmost nested dialog on Escape', async (t) => {
    let { parent, child } = mountNestedDialogs()
    await expectEscapeClosesTopmostOnly(t, parent, child)
  })

  it('dismisses on an outside press', async (t) => {
    await expectOutsidePressDismisses(t, mountDialog())
  })

  it('shields outside content from focus and assistive technology', async (t) => {
    await expectOutsideShielded(t, mountDialog())
  })

  it('locks page scrolling and restores it on close', async (t) => {
    await expectScrollLockAppliedAndRestored(t, mountDialog())
  })

  it('retains data-open through exit motion', async (t) => {
    await expectExitRetainsLayer(t, mountDialog())
  })
})

describe('overlay conformance: popover', () => {
  it('has no axe violations while open', async (t) => {
    await expectAccessible(t, mountPopover().parent)
  })

  it('moves focus in on open and back to the anchor on close', async (t) => {
    await expectFocusMovesInAndReturns(t, mountPopover().parent)
  })

  it('closes only the topmost nested popover on Escape', async (t) => {
    let { parent, child } = mountPopover()
    await expectEscapeClosesTopmostOnly(t, parent, child)
  })

  it('dismisses on an outside press', async (t) => {
    await expectOutsidePressDismisses(t, mountPopover().parent)
  })

  it('locks page scrolling and restores it on close', async (t) => {
    await expectScrollLockAppliedAndRestored(t, mountPopover().parent)
  })

  it('retains data-open through exit motion', async (t) => {
    await expectExitRetainsLayer(t, mountPopover().parent)
  })
})

describe('overlay conformance: menu', () => {
  it('has no axe violations while open', async (t) => {
    await expectAccessible(t, mountMenu())
  })

  it('moves focus in on open and back to the trigger on close', async (t) => {
    await expectFocusMovesInAndReturns(t, mountMenu())
  })

  it('dismisses on an outside press', async (t) => {
    await expectOutsidePressDismisses(t, mountMenu())
  })

  it('locks page scrolling and restores it on close', async (t) => {
    await expectScrollLockAppliedAndRestored(t, mountMenu())
  })

  it('retains data-open through exit motion', async (t) => {
    await expectExitRetainsLayer(t, mountMenu())
  })
})

describe('overlay conformance: select', () => {
  it('has no axe violations while open', async (t) => {
    await expectAccessible(t, mountSelect())
  })

  it('moves focus in on open and back to the trigger on close', async (t) => {
    await expectFocusMovesInAndReturns(t, mountSelect())
  })

  it('dismisses on an outside press', async (t) => {
    await expectOutsidePressDismisses(t, mountSelect())
  })

  it('locks page scrolling and restores it on close', async (t) => {
    await expectScrollLockAppliedAndRestored(t, mountSelect())
  })

  it('retains data-open through exit motion', async (t) => {
    await expectExitRetainsLayer(t, mountSelect())
  })
})

describe('overlay conformance: combobox', () => {
  it('has no axe violations while open', async (t) => {
    await expectAccessible(t, mountCombobox())
  })

  it('keeps focus on the input while open and after close', async (t) => {
    await expectFocusMovesInAndReturns(t, mountCombobox(), { focusStaysOnTrigger: true })
  })

  it('dismisses on an outside press', async (t) => {
    await expectOutsidePressDismisses(t, mountCombobox())
  })

  it('locks page scrolling and restores it on close', async (t) => {
    await expectScrollLockAppliedAndRestored(t, mountCombobox())
  })

  it('retains data-open through exit motion', async (t) => {
    await expectExitRetainsLayer(t, mountCombobox())
  })
})
