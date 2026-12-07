import { expect } from '@remix-run/assert'
import { afterEach, describe, it } from '@remix-run/test'

import { createRoot, on, type RemixNode } from '@remix-run/component'

import { pointer } from '../test/pointer.ts'
import { commitOnRelease, openOnPress } from './popup-press.ts'
import { fastClick } from '../fast-click.ts'

let roots: ReturnType<typeof createRoot>[] = []

function renderApp(node: RemixNode) {
  let container = document.createElement('div')
  document.body.append(container)
  let root = createRoot(container)
  root.render(node)
  root.flush()
  roots.push(root)
  return container
}

afterEach(() => {
  for (let root of roots) {
    root.render(null)
    root.flush()
  }

  roots = []
  document.body.innerHTML = ''
})

describe('opening a popup on mouse press', () => {
  // A trigger that toggles on click and opens on press, the way select and menu triggers do.
  function renderPopup({ withPress = false, disabled = false } = {}) {
    let log: string[] = []
    let open = false
    let container = renderApp(
      <div>
        <button
          type="button"
          id="trigger"
          aria-controls="list"
          aria-disabled={disabled ? 'true' : undefined}
          mix={[
            openOnPress({
              isOpen: () => open,
              open() {
                open = true
                log.push('open')
              },
            }),
            withPress && fastClick(),
            on('click', () => {
              log.push('click')
              open = !open
            }),
          ]}
        >
          Trigger
        </button>
        <div id="list">
          <div id="inside" role="option">
            Inside
          </div>
          <div id="menu-item" role="menuitemcheckbox">
            Item
          </div>
          <div id="padding" />
        </div>
        <div id="elsewhere" role="option">
          Elsewhere
        </div>
      </div>,
    )
    container.addEventListener('click', (event) => {
      let id = (event.target as HTMLElement).id
      if (id !== 'trigger') log.push(id)
    })

    return {
      log,
      isOpen: () => open,
      trigger: container.querySelector('button') as HTMLButtonElement,
      get(id: string) {
        return container.querySelector(`#${id}`) as HTMLElement
      },
    }
  }

  it('opens on primary mouse down without dispatching a click', () => {
    let { log, trigger } = renderPopup()

    let event = pointer(trigger, 'pointerdown')

    expect(log).toEqual(['open'])
    expect(event.defaultPrevented).toBe(true)
  })

  it('cancels the click that trails the press, so the popup stays open', () => {
    let { log, isOpen, trigger } = renderPopup()

    pointer(trigger, 'pointerdown')
    pointer(trigger, 'pointerup')
    let click = new MouseEvent('click', { bubbles: true, cancelable: true })
    trigger.dispatchEvent(click)

    expect(log).toEqual(['open'])
    expect(isOpen()).toBe(true)
    expect(click.defaultPrevented).toBe(true)
  })

  it('closes an open popup when its trigger is clicked again', async (t) => {
    let timers = t.useFakeTimers()
    let { log, isOpen, trigger } = renderPopup()

    pointer(trigger, 'pointerdown')
    pointer(trigger, 'pointerup')
    await timers.advanceAsync(0)

    let event = pointer(trigger, 'pointerdown')
    pointer(trigger, 'pointerup')
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    expect(event.defaultPrevented).toBe(false)
    expect(log).toEqual(['open', 'click'])
    expect(isOpen()).toBe(false)
  })

  it('opens once when fastClick() is composed on the same host', () => {
    let { log, isOpen, trigger } = renderPopup({ withPress: true })

    pointer(trigger, 'pointerdown')
    pointer(trigger, 'pointerup')
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    expect(log).toEqual(['open'])
    expect(isOpen()).toBe(true)
  })

  it('does not open on touch, pen, modified or secondary-button presses, or disabled triggers', () => {
    let { log, trigger } = renderPopup()
    let disabled = renderPopup({ disabled: true })

    pointer(trigger, 'pointerdown', { pointerType: 'touch' })
    pointer(trigger, 'pointerdown', { pointerType: 'pen' })
    pointer(trigger, 'pointerdown', { button: 2, buttons: 2 })
    pointer(trigger, 'pointerdown', { shiftKey: true })
    pointer(disabled.trigger, 'pointerdown')

    expect(log).toEqual([])
    expect(disabled.log).toEqual([])
  })

  it('clicks the option under the mouse when a drag from the trigger is released', () => {
    let { log, trigger, get } = renderPopup()

    pointer(trigger, 'pointerdown', { clientX: 10, clientY: 10 })
    pointer(get('inside'), 'pointerup', { clientX: 10, clientY: 40 })
    expect(log).toEqual(['open', 'inside'])
  })

  it('clicks the menu item under the mouse when a drag from the trigger is released', () => {
    let { log, trigger, get } = renderPopup()

    pointer(trigger, 'pointerdown', { clientX: 10, clientY: 10 })
    pointer(get('menu-item'), 'pointerup', { clientX: 40, clientY: 10 })
    expect(log).toEqual(['open', 'menu-item'])
  })

  it('does not select an option when the mouse moves less than 10px from the trigger press', () => {
    let { log, trigger, get } = renderPopup()

    pointer(trigger, 'pointerdown', { clientX: 10, clientY: 10 })
    pointer(get('inside'), 'pointerup', { clientX: 13, clientY: 12 })

    expect(log).toEqual(['open'])
  })

  it('does not select an item when the mouse is released outside the controlled popup items', async (t) => {
    let timers = t.useFakeTimers()
    let { log, isOpen, trigger, get } = renderPopup()

    for (let target of [trigger, get('padding'), get('elsewhere')]) {
      // The click that trails a release is cancelled until the end of that task.
      await timers.advanceAsync(0)
      if (isOpen()) trigger.click()
      log.length = 0
      pointer(trigger, 'pointerdown', { clientX: 10, clientY: 10 })
      pointer(target, 'pointerup', { clientX: 10, clientY: 80 })
      expect(log).toEqual(['open'])
    }
  })

  it('does not click a disabled option when the trigger drag is released', () => {
    let { log, trigger, get } = renderPopup()
    let disabled = get('inside')
    disabled.setAttribute('aria-disabled', 'true')
    pointer(trigger, 'pointerdown', { clientX: 10, clientY: 10 })
    pointer(disabled, 'pointerup', { clientX: 10, clientY: 40 })
    expect(log).toEqual(['open'])
  })

  it('selects an option only when the pointer that opened the popup is released', () => {
    let { log, trigger, get } = renderPopup()
    pointer(trigger, 'pointerdown', { pointerId: 1, clientX: 10, clientY: 10 })
    pointer(get('inside'), 'pointerup', { pointerId: 2, clientX: 10, clientY: 40 })
    expect(log).toEqual(['open'])
    pointer(get('inside'), 'pointerup', { pointerId: 1, clientX: 10, clientY: 40 })
    expect(log).toEqual(['open', 'inside'])
  })

  it('does not select an option when the opening pointer press is cancelled', () => {
    let { log, trigger, get } = renderPopup()

    pointer(trigger, 'pointerdown', { clientX: 10, clientY: 10 })
    pointer(get('inside'), 'pointercancel', { clientX: 10, clientY: 80 })

    expect(log).toEqual(['open'])
  })

  it('allows a later click to close the popup after the browser window loses focus', () => {
    let { log, isOpen, trigger } = renderPopup()
    pointer(trigger, 'pointerdown')
    window.dispatchEvent(new Event('blur'))
    trigger.click()
    expect(log).toEqual(['open', 'click'])
    expect(isOpen()).toBe(false)
  })
})

describe('dragging between popup items', () => {
  function renderList() {
    let clicks: string[] = []
    let container = renderApp(
      <div>
        <div role="listbox" id="list">
          <div id="a" role="option" mix={commitOnRelease()}>
            A
          </div>
          <div id="b" role="option" mix={commitOnRelease()}>
            B
          </div>
          <div id="off" role="option" aria-disabled="true">
            Off
          </div>
          <div id="padding" />
        </div>
        <div id="elsewhere" role="option">
          Elsewhere
        </div>
      </div>,
    )
    container.addEventListener('click', (event) => {
      clicks.push((event.target as HTMLElement).id)
    })

    return {
      clicks,
      get(id: string) {
        return container.querySelector(`#${id}`) as HTMLElement
      },
    }
  }

  it('clicks the item under the mouse on release after dragging from another item', () => {
    let { clicks, get } = renderList()

    pointer(get('a'), 'pointerdown')
    expect(clicks).toEqual([])

    pointer(get('b'), 'pointerup')
    expect(clicks).toEqual(['b'])
  })

  it('does not dispatch an extra click when the mouse is released over the starting item', () => {
    let { clicks, get } = renderList()

    pointer(get('a'), 'pointerdown')
    pointer(get('a'), 'pointerup')

    expect(clicks).toEqual([])
  })

  it('does not click an item after cancellation or release outside enabled list items', () => {
    let { clicks, get } = renderList()

    for (let [type, target] of [
      ['pointerup', get('padding')],
      ['pointerup', get('elsewhere')],
      ['pointerup', get('off')],
      ['pointercancel', get('b')],
    ] as const) {
      pointer(get('a'), 'pointerdown')
      pointer(target, type)
    }

    expect(clicks).toEqual([])
  })

  it('ignores another pointer while a drag between items is held', () => {
    let { clicks, get } = renderList()
    pointer(get('a'), 'pointerdown', { pointerId: 1 })
    pointer(get('b'), 'pointercancel', { pointerId: 2 })
    pointer(get('b'), 'pointerup', { pointerId: 2 })
    expect(clicks).toEqual([])
    pointer(get('b'), 'pointerup', { pointerId: 1 })
    expect(clicks).toEqual(['b'])
  })

  it('clicks the destination item once after window blur interrupts an earlier drag', () => {
    let { clicks, get } = renderList()
    pointer(get('a'), 'pointerdown')
    window.dispatchEvent(new Event('blur'))
    pointer(get('a'), 'pointerdown')
    pointer(get('b'), 'pointerup')
    expect(clicks).toEqual(['b'])
  })

  it('does not select an item after touch, secondary-button or modified presses', () => {
    let { clicks, get } = renderList()

    pointer(get('a'), 'pointerdown', { pointerType: 'touch' })
    pointer(get('b'), 'pointerup', { pointerType: 'touch' })
    pointer(get('a'), 'pointerdown', { button: 2, buttons: 2 })
    pointer(get('b'), 'pointerup')
    pointer(get('a'), 'pointerdown', { shiftKey: true })
    pointer(get('b'), 'pointerup')

    expect(clicks).toEqual([])
  })
})
