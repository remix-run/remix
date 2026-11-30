import { expect } from '@remix-run/assert'
import { afterEach, beforeEach, describe, it, mock, type FakeTimers } from '@remix-run/test'

import { createRoot, ref, type Handle, type Props, type RemixNode } from '@remix-run/component'

import * as menu from './menu.tsx'
import { onMenuSelect, type MenuSelectEvent } from './menu.tsx'
import { settle } from './test/settle.ts'
import { mouseClick, pointer } from './test/pointer.ts'

const flashDurationMs = 60
let roots: Array<ReturnType<typeof createRoot>> = []
const transitionWaits = new WeakMap<HTMLElement, { ready: boolean; resolve?: () => void }>()

interface TestMenuProps extends Omit<Props<'button'>, 'children'> {
  children?: RemixNode
  label: RemixNode
  menuLabel?: string
}

interface TestMenuItemProps extends Omit<Props<'div'>, 'children' | 'name' | 'type' | 'value'> {
  checked?: boolean
  children?: RemixNode
  disabled?: boolean
  label?: string
  name: string
  searchValue?: menu.MenuItemOptions['searchValue']
  type?: 'checkbox' | 'radio'
  value?: string
}

interface TestSubmenuProps extends Omit<Props<'div'>, 'children' | 'name' | 'type' | 'value'> {
  children?: RemixNode
  disabled?: boolean
  label: RemixNode
  menuLabel?: string
  searchValue?: menu.SubmenuTriggerOptions['searchValue']
  value?: string
}

type TestMenuListProps = Props<'div'>

function renderApp(node: RemixNode) {
  let container = document.createElement('div')
  document.body.append(container)
  let root = createRoot(container)
  root.render(node)
  root.flush()
  roots.push(root)
  for (let surface of container.querySelectorAll<HTMLElement>('[data-popover]')) {
    let state: { ready: boolean; resolve?: () => void } = { ready: false }
    transitionWaits.set(surface, state)
    let add = surface.addEventListener.bind(surface)
    let remove = surface.removeEventListener.bind(surface)
    mock.method(surface, 'addEventListener', (type, listener, options) => {
      add(type, listener, options)
      if (type === 'transitionend') {
        state.ready = true
        state.resolve?.()
      }
    })
    mock.method(surface, 'removeEventListener', (type, listener, options) => {
      remove(type, listener, options)
      if (type === 'transitionend') state.ready = false
    })
  }
  return { container, root }
}

function TestMenu(handle: Handle<TestMenuProps>): () => RemixNode {
  let buttonRef: HTMLButtonElement | undefined

  return () => {
    let { children, label, menuLabel, mix, type, ...buttonProps } = handle.props

    return (
      <menu.Context label={menuLabel}>
        <button
          {...buttonProps}
          type={type ?? 'button'}
          mix={[
            menu.trigger(),
            ref((node: HTMLButtonElement, signal) => {
              buttonRef = node
              signal.addEventListener('abort', () => {
                if (buttonRef === node) {
                  buttonRef = undefined
                }
              })
            }),
            mix,
          ]}
        >
          {label}
        </button>
        <TestMenuList
          mix={onMenuSelect((event) => {
            if (!buttonRef) {
              return
            }

            event.stopPropagation()
            buttonRef.dispatchEvent(new menu.MenuSelectEvent(event.item))
          })}
        >
          {children}
        </TestMenuList>
      </menu.Context>
    )
  }
}

function TestMenuList(handle: Handle<TestMenuListProps>): () => RemixNode {
  return () => {
    let { children, mix, ...divProps } = handle.props

    return (
      <menu.PopoverContext>
        <div mix={menu.popover()}>
          <div {...divProps} mix={[menu.list(), mix]}>
            {children}
          </div>
        </div>
      </menu.PopoverContext>
    )
  }
}

function TestMenuItem(handle: Handle<TestMenuItemProps>): () => RemixNode {
  return () => {
    let { checked, children, disabled, label, mix, name, searchValue, type, value, ...divProps } =
      handle.props

    return (
      <div
        {...divProps}
        mix={[menu.item({ checked, disabled, label, name, searchValue, type, value }), mix]}
      >
        {children ?? label}
      </div>
    )
  }
}

function TestSubmenu(handle: Handle<TestSubmenuProps>): () => RemixNode {
  return () => {
    let { children, disabled, label, menuLabel, mix, searchValue, value, ...divProps } =
      handle.props

    return (
      <menu.Context label={menuLabel}>
        <div {...divProps} mix={[menu.submenuTrigger({ disabled, searchValue, value }), mix]}>
          {label}
        </div>
        <TestMenuList>{children}</TestMenuList>
      </menu.Context>
    )
  }
}

function renderMenu(
  onSelect: (event: MenuSelectEvent) => void = () => {},
  onAncestorSelect: (event: MenuSelectEvent) => void = () => {},
) {
  return renderApp(
    <div
      mix={onMenuSelect((event) => {
        onAncestorSelect(event)
      })}
    >
      <TestMenu
        label="View"
        mix={onMenuSelect((event) => {
          onSelect(event)
        })}
      >
        <TestMenuItem checked={false} name="wordWrap" type="checkbox">
          Word wrap
        </TestMenuItem>
        <TestMenuItem disabled name="minimap">
          Minimap
        </TestMenuItem>

        <TestSubmenu label="Zoom">
          <TestMenuItem name="zoomIn" value="zoom-in">
            Zoom in
          </TestMenuItem>
          <TestMenuItem name="zoomOut" value="zoom-out">
            Zoom out
          </TestMenuItem>
        </TestSubmenu>
      </TestMenu>
    </div>,
  )
}

function renderMenuWithSeparator() {
  return renderApp(
    <TestMenu label="View">
      <TestMenuItem name="newFile">New File</TestMenuItem>
      <div role="separator" />
      <TestMenuItem name="openFile">Open File</TestMenuItem>
    </TestMenu>,
  )
}

function renderMenuWithSubmenuSeparator() {
  return renderApp(
    <TestMenu label="View">
      <div role="separator" />

      <TestSubmenu label="Zoom">
        <TestMenuItem name="zoomIn" value="zoom-in">
          Zoom in
        </TestMenuItem>
        <TestMenuItem name="zoomOut" value="zoom-out">
          Zoom out
        </TestMenuItem>
      </TestSubmenu>

      <TestMenuItem name="wordWrap">Word wrap</TestMenuItem>
    </TestMenu>,
  )
}

function renderContextMenu() {
  return renderApp(
    <menu.Context label="File actions">
      <div id="context-target" tabIndex={0} mix={menu.contextTrigger()}>
        File.txt
      </div>
      <TestMenuList>
        <TestMenuItem name="rename">Rename</TestMenuItem>
        <TestMenuItem name="delete">Delete</TestMenuItem>
      </TestMenuList>
    </menu.Context>,
  )
}

function normalizeText(text: string | null | undefined) {
  return (text ?? '').replace(/\s+/g, ' ').trim()
}

function getButtonsByText(container: HTMLElement, text: string) {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).filter(
    (button) => normalizeText(button.textContent) === text,
  )
}

function getButtonByText(container: HTMLElement, text: string) {
  return getButtonsByText(container, text)[0] as HTMLButtonElement
}

function getMenuItemsByText(container: HTMLElement, text: string) {
  return Array.from(container.querySelectorAll<HTMLElement>('[role^="menuitem"]')).filter(
    (item) => normalizeText(item.textContent) === text,
  )
}

function getMenuItemByText(container: HTMLElement, text: string) {
  return getMenuItemsByText(container, text)[0] as HTMLElement
}

function getLists(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="menu"]'))
}

function getSurfaces(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-popover]'))
}

function getSeparator(container: HTMLElement) {
  return container.querySelector('[role="separator"]') as HTMLElement
}

function click(target: HTMLElement) {
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
}

function contextMenu(target: HTMLElement, x: number, y: number) {
  let event = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
  })
  target.dispatchEvent(event)
  return event
}

function key(target: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  let event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init })
  target.dispatchEvent(event)
  return event
}

function pointerMove(target: HTMLElement) {
  target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
}

function pointerLeave(
  target: HTMLElement,
  relatedTarget?: EventTarget | null,
  init: PointerEventInit = {},
) {
  let event = new PointerEvent('pointerleave', init)
  Object.defineProperty(event, 'relatedTarget', { value: relatedTarget ?? null })
  target.dispatchEvent(event)
}

function mockRect(target: HTMLElement, left: number, top: number, width: number, height: number) {
  Object.defineProperty(target, 'offsetWidth', {
    configurable: true,
    get: () => width,
  })

  Object.defineProperty(target, 'offsetHeight', {
    configurable: true,
    get: () => height,
  })

  target.getBoundingClientRect = () => new DOMRect(left, top, width, height)
}

// Menus move focus and finish closing after awaiting `handle.update()` promises that
// `root.flush()` can't drain, so wait for the DOM or focus to reach the expected state.
async function settleUntil(root: ReturnType<typeof createRoot>, condition: () => boolean) {
  await settle(root)
  if (condition()) return
  await new Promise<void>((resolve) => {
    let observer = new MutationObserver(check)
    function check() {
      if (!condition()) return
      observer.disconnect()
      document.removeEventListener('focusin', check)
      resolve()
    }
    observer.observe(document.body, { attributes: true, childList: true, subtree: true })
    document.addEventListener('focusin', check)
  })
  await settle(root)
}

let timers!: FakeTimers

async function finishSelectionFlash(root: ReturnType<typeof createRoot>) {
  await timers.advanceAsync(flashDurationMs)
  await settle(root)
}

async function finishDismissal(
  surface: HTMLElement,
  root: ReturnType<typeof createRoot>,
  condition = () => true,
) {
  await settle(root)
  // Ordinary popovers don't emit native toggle events. Wait until Menu is listening
  // before dispatching the transition events that complete its close.
  let state = transitionWaits.get(surface)
  if (state && !state.ready) {
    await new Promise<void>((resolve) => {
      state.resolve = resolve
    })
  }
  surface.dispatchEvent(new TransitionEvent('transitionrun', { propertyName: 'opacity' }))
  surface.dispatchEvent(new TransitionEvent('transitionend', { propertyName: 'opacity' }))
  await settleUntil(root, condition)
}

let scrollIntoViewSpy: ReturnType<typeof mock.method>

beforeEach(() => {
  scrollIntoViewSpy = mock.method(HTMLElement.prototype, 'scrollIntoView', () => {})
})

afterEach(() => {
  scrollIntoViewSpy.mock.restore!()

  for (let root of roots) {
    root.render(null)
    root.flush()
  }

  roots = []
  document.body.innerHTML = ''
})

describe('menu', () => {
  it('opens from click with focus on the list and toggles closed from the trigger', async (t) => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let [rootSurface] = getSurfaces(container)
    let [rootList] = getLists(container)

    click(trigger)
    await settle(root)

    expect(rootSurface.matches('[data-open]')).toBe(true)
    await settleUntil(root, () => document.activeElement === rootList)
    expect(document.activeElement).toBe(rootList)

    click(trigger)
    await settle(root)
    await finishDismissal(rootSurface, root, () => document.activeElement === trigger)

    expect(rootSurface.matches('[data-open]')).toBe(false)
    await settleUntil(root, () => document.activeElement === trigger)
    expect(document.activeElement).toBe(trigger)
  })

  describe('mouse press and drag selection', () => {
    it('opens on mouse pointerdown and stays open through the release and its click', async () => {
      let { container, root } = renderMenu()
      let trigger = getButtonByText(container, 'View')
      let [rootSurface] = getSurfaces(container)
      let [rootList] = getLists(container)

      pointer(trigger, 'pointerdown')
      await settle(root)

      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(rootSurface.matches('[data-open]')).toBe(true)
      await settleUntil(root, () => document.activeElement === rootList)
      expect(document.activeElement).toBe(rootList)

      pointer(trigger, 'pointerup')
      click(container)
      click(trigger)
      await settle(root)

      expect(rootSurface.matches('[data-open]')).toBe(true)
    })

    it('closes on the next mouse click of the trigger', async (t) => {
      let pressTimers = t.useFakeTimers()
      let { container, root } = renderMenu()
      let trigger = getButtonByText(container, 'View')
      let [rootSurface] = getSurfaces(container)

      mouseClick(trigger)
      await settle(root)
      expect(rootSurface.matches('[data-open]')).toBe(true)
      await pressTimers.advanceAsync(0)

      mouseClick(trigger)
      await settle(root)
      await finishDismissal(rootSurface, root)

      expect(rootSurface.matches('[data-open]')).toBe(false)
    })

    it('waits for the click on touch and pen presses', async () => {
      let { container, root } = renderMenu()
      let trigger = getButtonByText(container, 'View')
      let [rootSurface] = getSurfaces(container)

      for (let pointerType of ['touch', 'pen']) {
        pointer(trigger, 'pointerdown', { pointerType })
        await settle(root)
        expect(rootSurface.matches('[data-open]')).toBe(false)
      }

      click(trigger)
      await settle(root)

      expect(rootSurface.matches('[data-open]')).toBe(true)
    })

    it('commits the item the mouse is released over after pressing the trigger and dragging', async (t) => {
      let selections: MenuSelectEvent[] = []
      let { container, root } = renderMenu((event) => {
        selections.push(event)
      })
      let trigger = getButtonByText(container, 'View')
      let [rootSurface] = getSurfaces(container)

      pointer(trigger, 'pointerdown', { clientX: 10, clientY: 10 })
      await settle(root)

      timers = t.useFakeTimers()

      pointer(getMenuItemByText(container, 'Word wrap'), 'pointerup', { clientX: 10, clientY: 60 })
      await settle(root)
      await settle(root)
      await finishSelectionFlash(root)
      await finishDismissal(rootSurface, root)

      expect(selections.map((event) => event.item.name)).toEqual(['wordWrap'])
      expect(rootSurface.matches('[data-open]')).toBe(false)
    })

    it('activates an item on release, not on press, once', async (t) => {
      let selections: MenuSelectEvent[] = []
      let { container, root } = renderMenu((event) => {
        selections.push(event)
      })
      let trigger = getButtonByText(container, 'View')
      let [rootSurface] = getSurfaces(container)
      key(trigger, 'ArrowDown')
      await settle(root)

      timers = t.useFakeTimers()

      let item = getMenuItemsByText(container, 'Word wrap').at(-1) as HTMLElement
      pointer(item, 'pointerdown')
      await settle(root)
      expect(selections).toEqual([])

      pointer(item, 'pointerup')
      click(item)
      await settle(root)
      expect(item.getAttribute('aria-checked')).toBe('true')
      await finishSelectionFlash(root)
      await finishDismissal(rootSurface, root)

      expect(selections.map((event) => event.item.name)).toEqual(['wordWrap'])
      expect(selections[0].item.checked).toBe(true)
      expect(item.getAttribute('aria-checked')).toBe('false')
    })

    it('activates the item under the mouse when a drag from another item is released', async (t) => {
      let selections: MenuSelectEvent[] = []
      let { container, root } = renderMenu((event) => {
        selections.push(event)
      })
      let [rootSurface] = getSurfaces(container)
      key(getButtonByText(container, 'View'), 'ArrowDown')
      await settle(root)

      timers = t.useFakeTimers()

      pointer(getMenuItemsByText(container, 'Zoom')[0], 'pointerdown')
      await settle(root)
      expect(selections).toEqual([])

      pointer(getMenuItemsByText(container, 'Word wrap').at(-1) as HTMLElement, 'pointerup', {
        clientX: 10,
        clientY: 60,
      })
      await settle(root)
      await finishSelectionFlash(root)
      await finishDismissal(rootSurface, root)

      expect(selections.map((event) => event.item.name)).toEqual(['wordWrap'])
    })

    it('does not activate an item when a drag from it is released outside the menu', async () => {
      let selections: MenuSelectEvent[] = []
      let { container, root } = renderMenu((event) => {
        selections.push(event)
      })
      key(getButtonByText(container, 'View'), 'ArrowDown')
      await settle(root)

      pointer(getMenuItemsByText(container, 'Word wrap').at(-1) as HTMLElement, 'pointerdown')
      pointer(container, 'pointerup', { clientX: 300, clientY: 300 })
      click(container)
      await settle(root)

      expect(selections).toEqual([])
    })

    it('opens a submenu on click of its trigger, not on press', async () => {
      let { container, root } = renderMenu()
      let trigger = getButtonByText(container, 'View')
      let zoom = getMenuItemsByText(container, 'Zoom')[0]
      let [, childSurface] = getSurfaces(container)
      key(trigger, 'ArrowDown')
      await settle(root)

      pointer(zoom, 'pointerdown')
      await settle(root)
      expect(childSurface.matches('[data-open]')).toBe(false)

      pointer(zoom, 'pointerup')
      click(zoom)
      await settle(root)
      expect(childSurface.matches('[data-open]')).toBe(true)
    })

    it('does not activate a disabled item on a mouse click', async () => {
      let selections: MenuSelectEvent[] = []
      let { container, root } = renderMenu((event) => {
        selections.push(event)
      })
      key(getButtonByText(container, 'View'), 'ArrowDown')
      await settle(root)

      mouseClick(getMenuItemByText(container, 'Minimap'))
      await settle(root)

      expect(selections).toEqual([])
    })

    it('keeps the menu open without a selection when the opening press is released without a drag', async () => {
      let selections: MenuSelectEvent[] = []
      let { container, root } = renderMenu((event) => {
        selections.push(event)
      })
      let trigger = getButtonByText(container, 'View')
      let [rootSurface] = getSurfaces(container)

      pointer(trigger, 'pointerdown', { clientX: 10, clientY: 10 })
      await settle(root)

      pointer(getMenuItemByText(container, 'Word wrap'), 'pointerup', { clientX: 12, clientY: 11 })
      pointer(getMenuItemByText(container, 'Minimap'), 'pointerup', { clientX: 10, clientY: 60 })
      click(container)
      await settle(root)

      expect(selections).toEqual([])
      expect(rootSurface.matches('[data-open]')).toBe(true)
    })
  })

  it('opens from contextmenu at the pointer coordinates', async () => {
    let { container, root } = renderContextMenu()
    let trigger = container.querySelector('#context-target') as HTMLElement
    let [rootSurface] = getSurfaces(container)
    let [rootList] = getLists(container)

    mockRect(rootSurface, 0, 0, 160, 96)

    let event = contextMenu(trigger, 220, 140)
    await settle(root)

    expect(event.defaultPrevented).toBe(true)
    expect(rootSurface.matches('[data-open]')).toBe(true)
    expect(rootSurface.style.left).toBe('220px')
    expect(rootSurface.style.top).toBe('140px')
    expect(rootSurface.getAttribute('data-anchor-placement')).toBe('bottom-start')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    await settleUntil(root, () => document.activeElement === rootList)
    expect(document.activeElement).toBe(rootList)
  })

  it('repositions an open context menu when right-clicked again', async () => {
    let { container, root } = renderContextMenu()
    let trigger = container.querySelector('#context-target') as HTMLElement
    let [rootSurface] = getSurfaces(container)

    mockRect(rootSurface, 0, 0, 160, 96)

    contextMenu(trigger, 220, 140)
    await settle(root)

    expect(rootSurface.style.left).toBe('220px')
    expect(rootSurface.style.top).toBe('140px')

    contextMenu(trigger, 260, 180)
    // anchor.ts repositions an open surface from its requestAnimationFrame position poll.
    await new Promise(requestAnimationFrame)

    expect(rootSurface.matches('[data-open]')).toBe(true)
    expect(rootSurface.style.left).toBe('260px')
    expect(rootSurface.style.top).toBe('180px')
  })

  it('opens a context menu from the keyboard at the trigger bounds', async () => {
    let { container, root } = renderContextMenu()
    let trigger = container.querySelector('#context-target') as HTMLElement
    let [rootSurface] = getSurfaces(container)
    let [rootList] = getLists(container)

    mockRect(trigger, 80, 70, 200, 40)
    mockRect(rootSurface, 0, 0, 160, 96)

    let event = key(trigger, 'F10', { shiftKey: true })
    await settle(root)

    expect(event.defaultPrevented).toBe(true)
    expect(rootSurface.matches('[data-open]')).toBe(true)
    expect(rootSurface.style.left).toBe('80px')
    expect(rootSurface.style.top).toBe('110px')
    await settleUntil(root, () => document.activeElement === rootList)
    expect(document.activeElement).toBe(rootList)
  })

  it('opens from ArrowDown and skips disabled items during keyboard navigation', async () => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let wordWrap = getMenuItemByText(container, 'Word wrap')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    await settleUntil(root, () => document.activeElement === wordWrap)

    expect(document.activeElement).toBe(wordWrap)

    key(wordWrap, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    expect(document.activeElement).toBe(zoom)
    expect(zoom.dataset.highlighted).toBe('true')
  })

  it('does not wrap keyboard navigation at the first or last enabled item', async () => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let wordWrap = getMenuItemByText(container, 'Word wrap')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    await settleUntil(root, () => document.activeElement === wordWrap)

    expect(document.activeElement).toBe(wordWrap)

    key(wordWrap, 'ArrowUp')
    await settle(root)

    await settleUntil(root, () => document.activeElement === wordWrap)

    expect(document.activeElement).toBe(wordWrap)
    expect(wordWrap.getAttribute('data-highlighted')).toBe('true')

    key(wordWrap, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    expect(document.activeElement).toBe(zoom)

    key(zoom, 'ArrowDown')
    await settle(root)

    await settleUntil(root, () => document.activeElement === zoom)

    expect(document.activeElement).toBe(zoom)
    expect(zoom.getAttribute('data-highlighted')).toBe('true')
  })

  it('opens submenus with ArrowRight and restores focus with ArrowLeft', async () => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let [, childSurface] = getSurfaces(container)
    let zoomIn = getMenuItemByText(container, 'Zoom in')

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    key(document.activeElement as HTMLElement, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    expect(document.activeElement).toBe(zoom)

    key(zoom, 'ArrowRight')
    await settle(root)

    expect(childSurface.matches('[data-open]')).toBe(true)
    await settleUntil(root, () => document.activeElement === zoomIn)
    expect(document.activeElement).toBe(zoomIn)

    key(zoomIn, 'ArrowLeft')
    await settleUntil(root, () => document.activeElement === zoom)

    expect(childSurface.getAttribute('data-close-animation')).toBe('none')
    expect(childSurface.matches('[data-open]')).toBe(false)
    expect(zoom.getAttribute('data-submenu-state')).toBe(null)
    expect(zoom.getAttribute('data-highlighted')).toBe('true')
    await settleUntil(root, () => document.activeElement === zoom)
    expect(document.activeElement).toBe(zoom)
  })

  it('does not reopen a submenu after ArrowLeft restores focus to its trigger', async (t) => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let [, childSurface] = getSurfaces(container)
    let zoomIn = getMenuItemByText(container, 'Zoom in')

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    key(document.activeElement as HTMLElement, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    key(zoom, 'ArrowRight')
    await settle(root)

    let setTimeoutSpy = t.mock.method(window, 'setTimeout')

    key(zoomIn, 'ArrowLeft')
    await settle(root)

    let submenuDelayCalls = setTimeoutSpy.mock.calls.filter(
      (call) => typeof call.arguments[1] === 'number' && (call.arguments[1] as number) > 0,
    )

    expect(submenuDelayCalls).toHaveLength(0)
    expect(childSurface.matches('[data-open]')).toBe(false)
    expect(zoom.getAttribute('data-highlighted')).toBe('true')
    expect(zoom.getAttribute('aria-expanded')).toBe('false')
    await settleUntil(root, () => document.activeElement === zoom)
    expect(document.activeElement).toBe(zoom)
  })

  it('anchors submenus relative to their first item', async () => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let [, childSurface] = getSurfaces(container)
    let zoomIn = getMenuItemByText(container, 'Zoom in')

    mockRect(zoom, 40, 40, 100, 32)
    mockRect(childSurface, 160, 100, 180, 120)
    mockRect(zoomIn, 160, 104, 128, 32)

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    key(document.activeElement as HTMLElement, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    key(zoom, 'ArrowRight')
    await settle(root)

    expect(childSurface.style.left).toBe('140px')
    expect(childSurface.style.top).toBe('36px')
    expect(childSurface.getAttribute('data-anchor-placement')).toBe('right-start')
  })

  it('opens a submenu immediately when its trigger is clicked without moving focus', async () => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let [, childSurface] = getSurfaces(container)

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    key(document.activeElement as HTMLElement, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    expect(document.activeElement).toBe(zoom)

    click(zoom)
    await settle(root)

    expect(childSurface.matches('[data-open]')).toBe(true)
    expect(zoom.getAttribute('aria-expanded')).toBe('true')
    await settleUntil(root, () => document.activeElement === zoom)
    expect(document.activeElement).toBe(zoom)
  })

  it('opens submenus after the focus delay without throwing', async (t) => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let [, childSurface] = getSurfaces(container)
    timers = t.useFakeTimers()
    let setTimeoutSpy = t.mock.method(window, 'setTimeout')

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    key(document.activeElement as HTMLElement, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    expect(document.activeElement).toBe(zoom)

    let submenuDelay = setTimeoutSpy.mock.calls
      .map((call) => call.arguments[1])
      .find((delay): delay is number => typeof delay === 'number' && delay > 0)

    expect(submenuDelay).toBeDefined()

    await timers.advanceAsync(submenuDelay!)
    await settle(root)

    expect(childSurface.matches('[data-open]')).toBe(true)
    await settleUntil(root, () => document.activeElement === zoom)
    expect(document.activeElement).toBe(zoom)
  })

  it('does not reschedule submenu hover-open after focus moves to the trigger', async (t) => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]

    click(trigger)
    await settle(root)

    let setTimeoutSpy = t.mock.method(window, 'setTimeout')

    pointerMove(zoom)
    await settleUntil(root, () => document.activeElement === zoom)

    let submenuDelayCalls = setTimeoutSpy.mock.calls.filter(
      (call) => typeof call.arguments[1] === 'number' && (call.arguments[1] as number) > 0,
    )
    expect(submenuDelayCalls).toHaveLength(1)
  })

  it('reopens submenu hover-open when the pointer re-enters a focused trigger from the left', async (t) => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let [, childSurface] = getSurfaces(container)

    click(trigger)
    await settle(root)

    timers = t.useFakeTimers()
    let setTimeoutSpy = t.mock.method(window, 'setTimeout')

    pointerMove(zoom)
    await settleUntil(root, () => document.activeElement === zoom)

    let submenuDelay = setTimeoutSpy.mock.calls
      .map((call) => call.arguments[1])
      .find((delay): delay is number => typeof delay === 'number' && delay > 0)

    expect(submenuDelay).toBeDefined()
    await settleUntil(root, () => document.activeElement === zoom)
    expect(document.activeElement).toBe(zoom)

    pointerLeave(zoom, null, { clientX: 39, clientY: 56 })
    await settle(root)

    expect(zoom.getAttribute('data-highlighted')).toBe(null)
    await settleUntil(root, () => document.activeElement === zoom)
    expect(document.activeElement).toBe(zoom)
    expect(childSurface.matches('[data-open]')).toBe(false)

    pointerMove(zoom)
    await settle(root)

    await timers.advanceAsync(submenuDelay!)
    await settle(root)

    expect(zoom.getAttribute('data-highlighted')).toBe('true')
    expect(childSurface.matches('[data-open]')).toBe(true)
    await settleUntil(root, () => document.activeElement === zoom)
    expect(document.activeElement).toBe(zoom)
  })

  it('reopens submenu hover-open when the pointer re-enters a focused trigger from a separator', async (t) => {
    let { container, root } = renderMenuWithSubmenuSeparator()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let separator = getSeparator(container)
    let [, childSurface] = getSurfaces(container)

    click(trigger)
    await settle(root)

    timers = t.useFakeTimers()
    let setTimeoutSpy = t.mock.method(window, 'setTimeout')

    pointerMove(zoom)
    await settleUntil(root, () => document.activeElement === zoom)

    let submenuDelay = setTimeoutSpy.mock.calls
      .map((call) => call.arguments[1])
      .find((delay): delay is number => typeof delay === 'number' && delay > 0)

    expect(submenuDelay).toBeDefined()
    await settleUntil(root, () => document.activeElement === zoom)
    expect(document.activeElement).toBe(zoom)

    pointerLeave(zoom, separator)
    await settle(root)

    expect(zoom.getAttribute('data-highlighted')).toBe(null)
    await settleUntil(root, () => document.activeElement === zoom)
    expect(document.activeElement).toBe(zoom)
    expect(childSurface.matches('[data-open]')).toBe(false)

    pointerMove(zoom)
    await settle(root)

    await timers.advanceAsync(submenuDelay!)
    await settle(root)

    expect(zoom.getAttribute('data-highlighted')).toBe('true')
    expect(childSurface.matches('[data-open]')).toBe(true)
    await settleUntil(root, () => document.activeElement === zoom)
    expect(document.activeElement).toBe(zoom)
  })

  it('clears an open submenu trigger when pointer leaves away from the child surface', async () => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let [, childSurface] = getSurfaces(container)

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    key(document.activeElement as HTMLElement, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    key(document.activeElement as HTMLElement, 'ArrowRight')
    await settle(root)

    mockRect(zoom, 40, 40, 100, 32)
    mockRect(childSurface, 160, 40, 120, 120)

    expect(zoom.getAttribute('data-highlighted')).toBe('true')
    expect(childSurface.matches('[data-open]')).toBe(true)

    pointerLeave(zoom, null, { clientX: 39, clientY: 56 })
    await settle(root)

    expect(zoom.getAttribute('data-highlighted')).toBe(null)
    expect(childSurface.matches('[data-open]')).toBe(false)
  })

  it('keeps an open submenu trigger active when pointer leaves straight into the child surface', async () => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let [, childSurface] = getSurfaces(container)

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    key(document.activeElement as HTMLElement, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    key(document.activeElement as HTMLElement, 'ArrowRight')
    await settle(root)

    mockRect(zoom, 40, 40, 100, 32)
    mockRect(childSurface, 140, 40, 120, 120)

    expect(zoom.getAttribute('data-highlighted')).toBe('true')
    expect(childSurface.matches('[data-open]')).toBe(true)

    pointerLeave(zoom, childSurface, { clientX: 140, clientY: 56 })
    await settle(root)

    expect(zoom.getAttribute('data-highlighted')).toBe('true')
    expect(childSurface.matches('[data-open]')).toBe(true)
  })

  it('keeps the parent submenu trigger highlighted when ArrowLeft closes a child under the pointer', async () => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let [, childSurface] = getSurfaces(container)
    let zoomOut = getMenuItemByText(container, 'Zoom out')

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    key(document.activeElement as HTMLElement, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    key(zoom, 'ArrowRight')
    await settle(root)

    mockRect(zoom, 40, 40, 100, 32)
    mockRect(childSurface, 140, 40, 120, 120)

    pointerLeave(zoom, childSurface, { clientX: 140, clientY: 56 })
    await settle(root)

    pointerMove(zoomOut)
    await settleUntil(root, () => document.activeElement === zoomOut)

    expect(document.activeElement).toBe(zoomOut)

    key(zoomOut, 'ArrowLeft')
    await settleUntil(root, () => document.activeElement === zoom)

    expect(childSurface.matches('[data-open]')).toBe(false)
    expect(zoom.getAttribute('data-highlighted')).toBe('true')
    await settleUntil(root, () => document.activeElement === zoom)
    expect(document.activeElement).toBe(zoom)
  })

  it('does not let non-active items clear an open submenu trigger on pointerleave', async () => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let wordWrap = getMenuItemByText(container, 'Word wrap')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let [, childSurface] = getSurfaces(container)

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    key(document.activeElement as HTMLElement, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    key(document.activeElement as HTMLElement, 'ArrowRight')
    await settle(root)

    expect(zoom.getAttribute('data-highlighted')).toBe('true')
    expect(childSurface.matches('[data-open]')).toBe(true)

    pointerLeave(wordWrap, childSurface)
    await settle(root)

    expect(zoom.getAttribute('data-highlighted')).toBe('true')
    expect(childSurface.matches('[data-open]')).toBe(true)
  })

  it('highlights items under a held mouse button, as in a press-and-drag selection', async () => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let wordWrap = getMenuItemByText(container, 'Word wrap')

    click(trigger)
    await settle(root)

    wordWrap.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', buttons: 1 }),
    )
    await settle(root)

    expect(wordWrap.getAttribute('data-highlighted')).toBe('true')
    await settleUntil(root, () => document.activeElement === wordWrap)
    expect(document.activeElement).toBe(wordWrap)
  })

  it('keeps text unselectable with a default cursor on every item role, disabled included', () => {
    let { container } = renderMenu()
    let items = [
      getMenuItemByText(container, 'Word wrap'),
      getMenuItemByText(container, 'Minimap'),
      getMenuItemsByText(container, 'Zoom')[0],
      getMenuItemByText(container, 'Zoom in'),
    ]

    for (let item of items) {
      let style = getComputedStyle(item)
      expect(style.cursor).toBe('default')
      expect(style.userSelect).toBe('none')
    }
  })

  it('unhighlights items when pointer leaves them for a separator', async () => {
    let { container, root } = renderMenuWithSeparator()
    let trigger = getButtonByText(container, 'View')
    let newFile = getMenuItemByText(container, 'New File')
    let separator = getSeparator(container)

    click(trigger)
    await settle(root)

    pointerMove(newFile)
    await settle(root)

    expect(newFile.getAttribute('data-highlighted')).toBe('true')

    pointerLeave(newFile, separator)
    await settle(root)

    expect(newFile.getAttribute('data-highlighted')).toBe(null)
  })

  it('marks submenu triggers as dismissing while the full menu tree fades out', async (t) => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let zoomIn = getMenuItemByText(container, 'Zoom in')
    let [rootSurface] = getSurfaces(container)

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    key(document.activeElement as HTMLElement, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    key(document.activeElement as HTMLElement, 'ArrowRight')
    await settle(root)

    key(zoomIn, 'Escape')
    await settle(root)

    expect(zoom.getAttribute('aria-expanded')).toBe('false')
    expect(zoom.getAttribute('data-submenu-state')).toBe('dismissing')

    await finishDismissal(rootSurface, root, () => !zoom.hasAttribute('data-submenu-state'))

    expect(zoom.getAttribute('data-submenu-state')).toBe(null)
    expect(rootSurface.matches('[data-open]')).toBe(false)
    await settleUntil(root, () => document.activeElement === trigger)
    expect(document.activeElement).toBe(trigger)
  })

  it('dispatches one bubbled selection event from submenu items and closes the full tree', async (t) => {
    let selections: MenuSelectEvent[] = []
    let { container, root } = renderMenu((event) => {
      selections.push(event)
    })
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let zoomIn = getMenuItemByText(container, 'Zoom in')
    let [rootSurface, childSurface] = getSurfaces(container)

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    key(document.activeElement as HTMLElement, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    key(document.activeElement as HTMLElement, 'ArrowRight')
    await settle(root)

    timers = t.useFakeTimers()

    key(zoomIn, 'Enter')
    await settle(root)

    expect(zoomIn.getAttribute('data-menu-flash')).toBe('true')
    expect(zoomIn.getAttribute('aria-checked')).toBe(null)
    expect(zoomIn.getAttribute('data-menu-selected')).toBe(null)
    expect(zoom.getAttribute('data-menu-flash')).toBe(null)
    expect(zoom.getAttribute('aria-expanded')).toBe('true')

    await finishSelectionFlash(root)

    expect(zoom.getAttribute('aria-expanded')).toBe('false')
    expect(zoom.getAttribute('data-submenu-state')).toBe('selecting')
    expect(zoomIn.getAttribute('data-menu-flash')).toBe(null)
    expect(zoomIn.getAttribute('data-menu-selected')).toBe(null)
    expect(zoomIn.getAttribute('data-highlighted')).toBe('true')
    expect(rootSurface.getAttribute('data-close-animation')).toBe(null)
    expect(childSurface.getAttribute('data-close-animation')).toBe(null)

    await finishDismissal(rootSurface, root, () => !zoom.hasAttribute('data-submenu-state'))

    expect(selections).toHaveLength(1)
    expect(selections[0]!.item).toMatchObject({
      label: 'Zoom in',
      name: 'zoomIn',
      type: 'item',
      value: 'zoom-in',
    })
    expect(zoom.getAttribute('data-submenu-state')).toBe(null)
    expect(rootSurface.matches('[data-open]')).toBe(false)
    expect(childSurface.matches('[data-open]')).toBe(false)
    await settleUntil(root, () => document.activeElement === trigger)
    expect(document.activeElement).toBe(trigger)
  })

  it('re-dispatches one selection event from the button so shared ancestors only see it once', async (t) => {
    let buttonSelections: MenuSelectEvent[] = []
    let ancestorSelections: MenuSelectEvent[] = []
    let { container, root } = renderMenu(
      (event) => {
        buttonSelections.push(event)
      },
      (event) => {
        ancestorSelections.push(event)
      },
    )
    let trigger = getButtonByText(container, 'View')
    let wordWrap = getMenuItemByText(container, 'Word wrap')
    let [rootSurface] = getSurfaces(container)

    click(trigger)
    await settle(root)

    timers = t.useFakeTimers()

    click(wordWrap)
    await settle(root)
    await finishSelectionFlash(root)
    await finishDismissal(rootSurface as HTMLElement, root)

    expect(buttonSelections).toHaveLength(1)
    expect(ancestorSelections).toHaveLength(1)
    expect(buttonSelections[0]!.item).toMatchObject({
      checked: true,
      label: 'Word wrap',
      name: 'wordWrap',
      type: 'checkbox',
      value: null,
    })
    expect(ancestorSelections[0]!.item).toMatchObject({
      checked: true,
      label: 'Word wrap',
      name: 'wordWrap',
      type: 'checkbox',
      value: null,
    })
  })

  it('does not swallow parent item clicks while a child submenu is open', async (t) => {
    let selections: MenuSelectEvent[] = []
    let { container, root } = renderMenu((event) => {
      selections.push(event)
    })
    let trigger = getButtonByText(container, 'View')
    let wordWrap = getMenuItemByText(container, 'Word wrap')
    let zoom = getMenuItemsByText(container, 'Zoom')[0]
    let [, childSurface] = getSurfaces(container)

    key(trigger, 'ArrowDown')
    await settleUntil(
      root,
      () =>
        document.activeElement ===
        getLists(container)[0].querySelector('[role^="menuitem"]:not([aria-disabled="true"])'),
    )

    key(document.activeElement as HTMLElement, 'ArrowDown')
    await settleUntil(root, () => document.activeElement === zoom)

    key(document.activeElement as HTMLElement, 'ArrowRight')
    await settle(root)

    timers = t.useFakeTimers()

    click(wordWrap)
    await settle(root)

    expect(childSurface.getAttribute('data-close-animation')).toBe('none')
    expect(childSurface.matches('[data-open]')).toBe(false)
    expect(wordWrap.getAttribute('data-menu-flash')).toBe('true')
    expect(wordWrap.getAttribute('aria-checked')).toBe('true')

    let [rootSurface] = getSurfaces(container)
    await finishSelectionFlash(root)

    expect(wordWrap.getAttribute('data-menu-flash')).toBe(null)
    expect(wordWrap.getAttribute('aria-checked')).toBe('false')
    expect(wordWrap.getAttribute('data-highlighted')).toBe('true')
    expect(rootSurface?.getAttribute('data-close-animation')).toBe(null)

    await finishDismissal(
      rootSurface as HTMLElement,
      root,
      () => document.activeElement === trigger,
    )

    expect(selections).toHaveLength(1)
    expect(selections[0]!.item).toMatchObject({
      checked: true,
      label: 'Word wrap',
      name: 'wordWrap',
      type: 'checkbox',
      value: null,
    })
    await settleUntil(root, () => document.activeElement === trigger)
    expect(document.activeElement).toBe(trigger)
  })

  it('closes the full menu tree when clicking outside an open submenu', async () => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemByText(container, 'Zoom')
    let [rootSurface, childSurface] = getSurfaces(container)

    click(trigger)
    await settle(root)
    click(zoom)
    await settle(root)
    click(document.body)
    await settleUntil(
      root,
      () => !rootSurface.matches('[data-open]') && !childSurface.matches('[data-open]'),
    )

    expect(rootSurface.matches('[data-open]')).toBe(false)
    expect(childSurface.matches('[data-open]')).toBe(false)
  })

  it('ignores Escape during composition in an open submenu', async () => {
    let { container, root } = renderMenu()
    let trigger = getButtonByText(container, 'View')
    let zoom = getMenuItemByText(container, 'Zoom')
    let [rootSurface, childSurface] = getSurfaces(container)

    click(trigger)
    await settle(root)
    click(zoom)
    await settle(root)
    key(getMenuItemByText(container, 'Zoom in'), 'Escape', { isComposing: true })
    await settle(root)

    expect(rootSurface.matches('[data-open]')).toBe(true)
    expect(childSurface.matches('[data-open]')).toBe(true)
  })
})
