import { expect } from '@remix-run/assert'
import { afterEach, describe, it } from '@remix-run/test'
import { activateFocusScope } from './focus-scope.ts'
import { registerModalExemptRegion } from './dismissable-layer.ts'

let scopes: ReturnType<typeof activateFocusScope>[] = []
let restoreNavigation: (() => void) | undefined

function activate(
  node: HTMLElement,
  options: Parameters<typeof activateFocusScope>[1] = { modal: true },
) {
  let scope = activateFocusScope(node, options)
  scopes.push(scope)
  return scope
}

function mockNavigation(navigation: EventTarget | undefined) {
  let descriptor = Object.getOwnPropertyDescriptor(window, 'navigation')
  Object.defineProperty(window, 'navigation', { configurable: true, value: navigation })
  restoreNavigation = () => {
    if (descriptor) Object.defineProperty(window, 'navigation', descriptor)
    else Reflect.deleteProperty(window, 'navigation')
  }
}

function get(selector: string) {
  let node = document.querySelector<HTMLElement>(selector)
  if (!node) throw new Error(`Missing ${selector}`)
  return node
}

function waitForMutation(target: Node, options: MutationObserverInit, predicate: () => boolean) {
  if (predicate()) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let observer = new MutationObserver(() => {
      if (predicate()) {
        observer.disconnect()
        resolve()
      }
    })
    observer.observe(target, options)
  })
}

function tab(node: HTMLElement, shiftKey = false) {
  let event = new KeyboardEvent('keydown', {
    key: 'Tab',
    shiftKey,
    bubbles: true,
    composed: true,
    cancelable: true,
  })
  node.dispatchEvent(event)
  return event
}

afterEach(() => {
  for (let scope of scopes.toReversed()) scope.dispose({ restoreFocus: false })
  scopes = []
  restoreNavigation?.()
  restoreNavigation = undefined
  document.body.innerHTML = ''
})

describe('dialog focus scope', () => {
  it('focuses the first tabbable control and restores the opener', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button>
      <div id="dialog" tabindex="-1"><button id="first">First</button><button id="last">Last</button></div>
    `
    get('#opener').focus()
    let scope = activate(get('#dialog'))
    expect(document.activeElement).toBe(get('#first'))
    expect(tab(get('#first'), true).defaultPrevented).toBe(false)
    get('#last').focus()
    expect(tab(get('#last')).defaultPrevented).toBe(false)
    scope.dispose()
    expect(document.activeElement).toBe(get('#opener'))
  })

  it('keeps focus inside the dialog when the browser lacks the Navigation API', () => {
    mockNavigation(undefined)
    document.body.innerHTML =
      '<button id="outside">Outside</button><div id="dialog" tabindex="-1"><input id="inside" /></div>'
    let scope = activate(get('#dialog'))
    get('#outside').focus()
    expect(document.activeElement).toBe(get('#inside'))
    scope.dispose({ restoreFocus: false })
    get('#outside').focus()
    expect(document.activeElement).toBe(get('#outside'))
  })

  it('keeps focus on an empty dialog through forward and reverse Tab', () => {
    document.body.innerHTML = '<div id="dialog" tabindex="-1">No controls</div>'
    activate(get('#dialog'))
    expect(document.activeElement).toBe(get('#dialog'))
    expect(tab(get('#dialog')).defaultPrevented).toBe(true)
    expect(tab(get('#dialog'), true).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(get('#dialog'))
  })

  it('leaves Tab between interior controls to the browser', () => {
    document.body.innerHTML =
      '<div id="dialog" tabindex="-1"><button id="first">First</button><input id="last" /></div>'
    activate(get('#dialog'))
    expect(tab(get('#first')).defaultPrevented).toBe(false)
    get('#last').focus()
    expect(tab(get('#last'), true).defaultPrevented).toBe(false)
  })

  it('leaves Tab from programmatically focused interior content to the browser', () => {
    document.body.innerHTML =
      '<div id="dialog" tabindex="-1"><button>First</button><h2 id="heading" tabindex="-1">Heading</h2><input /></div>'
    activate(get('#dialog'))
    get('#heading').focus()
    expect(tab(get('#heading')).defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(get('#heading'))
  })

  it('keeps automatic focus disabled when a modal-exempt region registers later', () => {
    document.body.innerHTML =
      '<button id="opener">Open</button><div id="dialog" tabindex="-1"><button>Inside</button></div><div id="notifications"></div>'
    get('#opener').focus()
    activate(get('#dialog'), { modal: true, initialFocus: false })
    let active = document.activeElement
    let unregister = registerModalExemptRegion({ node: get('#notifications') })
    try {
      expect(document.activeElement).toBe(active)
      expect(get('#notifications').closest('[inert]')).toBe(null)
    } finally {
      unregister()
    }
  })

  it('skips disabled fieldsets, hidden controls, and unchecked radios in a selected group', () => {
    document.body.innerHTML = `
      <div id="dialog" tabindex="-1">
        <fieldset disabled><input id="disabled" /></fieldset>
        <button hidden>Hidden</button>
        <input type="radio" name="choice" />
        <input id="selected" type="radio" name="choice" checked />
        <button id="last">Last</button>
      </div>
    `
    activate(get('#dialog'))
    expect(document.activeElement).toBe(get('#selected'))
    get('#last').focus()
    expect(tab(get('#last')).defaultPrevented).toBe(false)
  })

  it('restores exact background attributes and keeps the backdrop and live regions available', () => {
    document.body.innerHTML = `
      <main id="background" aria-hidden="false" inert="existing"><button>Background</button></main>
      <div id="announcements"><p id="live" role="status">Saved</p><button id="other">Other</button></div>
      <div id="backdrop"></div>
      <section><div id="dialog" tabindex="-1"><button>Inside</button></div><button id="sibling">Sibling</button></section>
    `
    let scope = activate(get('#dialog'), { modal: true, getBackdrop: () => get('#backdrop') })
    expect(get('#background').getAttribute('aria-hidden')).toBe('true')
    expect(get('#sibling').inert).toBe(true)
    expect(get('#other').inert).toBe(true)
    expect(get('#live').closest('[inert]')).toBe(null)
    expect(get('#backdrop').inert).toBe(false)
    scope.dispose()
    expect(get('#background').getAttribute('inert')).toBe('existing')
    expect(get('#background').getAttribute('aria-hidden')).toBe('false')
    expect(get('#sibling').hasAttribute('inert')).toBe(false)
    expect(get('#sibling').hasAttribute('aria-hidden')).toBe(false)
  })

  it('shields background controls inserted while open', async () => {
    document.body.innerHTML = '<div id="dialog" tabindex="-1"><button>Inside</button></div>'
    let scope = activate(get('#dialog'))
    let background = document.createElement('button')
    document.body.append(background)
    await waitForMutation(background, { attributes: true }, () => background.inert)
    expect(background.inert).toBe(true)
    expect(background.getAttribute('aria-hidden')).toBe('true')
    scope.dispose()
    expect(background.inert).toBe(false)
    expect(background.hasAttribute('aria-hidden')).toBe(false)
  })

  it('keeps background content non-interactive and hidden from screen readers after its attributes change', async () => {
    document.body.innerHTML =
      '<main id="background"></main><div id="dialog" tabindex="-1"><input /></div>'
    let scope = activate(get('#dialog'))
    let background = get('#background')
    background.removeAttribute('inert')
    background.setAttribute('aria-hidden', 'false')
    await waitForMutation(
      background,
      { attributes: true },
      () => background.inert && background.getAttribute('aria-hidden') === 'true',
    )
    expect(background.inert).toBe(true)
    expect(background.getAttribute('aria-hidden')).toBe('true')
    scope.dispose()
    expect(background.hasAttribute('inert')).toBe(false)
    expect(background.hasAttribute('aria-hidden')).toBe(false)
  })

  it('rescans the document only for changes outside the dialog, live regions and modal-exempt regions', async (t) => {
    document.body.innerHTML = `
      <div id="toast" role="status"></div>
      <div id="notifications"></div>
      <div id="dialog" tabindex="-1"><ul id="list"></ul></div>
    `
    let unregister = registerModalExemptRegion({ node: get('#notifications') })
    t.after(unregister)
    activate(get('#dialog'))
    let querySelectorAll = t.mock.method(document.body, 'querySelectorAll')
    get('#list').append(document.createElement('li'))
    get('#toast').textContent = 'Saved'
    get('#notifications').textContent = 'Notification'
    await waitForMutation(get('#notifications'), { childList: true }, () => true)
    expect(querySelectorAll).toHaveBeenCalledTimes(0)

    let background = document.createElement('button')
    document.body.append(background)
    await waitForMutation(background, { attributes: true }, () => background.inert)
    expect(querySelectorAll.mock.callCount()).toBeGreaterThan(0)
    expect(background.inert).toBe(true)
  })

  it('resumes the parent scope after a nested scope closes', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button>
      <div id="parent" tabindex="-1">
        <button id="child-opener">Open child</button>
        <div id="child" tabindex="-1"><button id="child-control">Child</button></div>
      </div>
    `
    get('#opener').focus()
    let parent = activate(get('#parent'))
    let child = activate(get('#child'))
    expect(document.activeElement).toBe(get('#child-control'))
    expect(get('#child-opener').inert).toBe(true)
    child.dispose()
    expect(document.activeElement).toBe(get('#child-opener'))
    expect(get('#child-opener').inert).toBe(false)
    expect(get('#opener').inert).toBe(true)
    parent.dispose()
    expect(document.activeElement).toBe(get('#opener'))
  })

  it('restores the live parent control when a confirmation opens after focus moved to body', () => {
    document.body.innerHTML = `
      <div id="parent" tabindex="-1">
        <input id="parent-control" />
        <div id="child" tabindex="-1"><button>Confirm</button></div>
      </div>
    `
    activate(get('#parent'))
    get('#parent-control').blur()
    expect(document.activeElement).toBe(document.body)
    let child = activate(get('#child'))
    get('#child').hidden = true
    child.dispose()
    expect(document.activeElement).toBe(get('#parent-control'))
  })

  it('does not fall back to a live parent when return focus is explicitly disabled', () => {
    document.body.innerHTML = `
      <div id="parent" tabindex="-1">
        <input id="parent-control" />
        <div id="child" tabindex="-1"><button>Confirm</button></div>
      </div>
    `
    activate(get('#parent'))
    let child = activate(get('#child'), { modal: true, returnFocus: false })
    get('#child').hidden = true
    let focused = document.activeElement
    child.dispose()
    expect(document.activeElement).toBe(focused)
  })

  it('does not fall back to a live parent when disposal suppresses focus restoration', () => {
    document.body.innerHTML = `
      <div id="parent" tabindex="-1">
        <input id="parent-control" />
        <div id="child" tabindex="-1"><button>Confirm</button></div>
      </div>
    `
    activate(get('#parent'))
    let child = activate(get('#child'))
    get('#child').hidden = true
    let focused = document.activeElement
    child.dispose({ restoreFocus: false })
    expect(document.activeElement).toBe(focused)
  })

  it('restores outside focus when the parent finishes closing before its child', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button>
      <div id="parent" tabindex="-1">
        <button id="child-opener">Open child</button>
        <div id="child" tabindex="-1"><button id="inside">Inside</button></div>
      </div>
    `
    get('#opener').focus()
    let parent = activate(get('#parent'))
    let child = activate(get('#child'))
    parent.dispose()
    expect(document.activeElement).toBe(get('#inside'))
    get('#parent').hidden = true
    child.dispose()
    expect(document.activeElement).toBe(get('#opener'))
  })

  it('retains the parent return target when its subtree is removed before child cleanup', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button>
      <div id="parent" tabindex="-1">
        <button>Open child</button>
        <div id="child" tabindex="-1"><button>Inside</button></div>
      </div>
    `
    get('#opener').focus()
    let parent = activate(get('#parent'))
    let child = activate(get('#child'))
    get('#parent').remove()
    parent.dispose()
    child.dispose()
    expect(document.activeElement).toBe(get('#opener'))
  })

  it('resolves a closing parent return target before waiting for its child cleanup', () => {
    document.body.innerHTML = `
      <button id="first">First opener</button><button id="second">Second opener</button>
      <div id="parent" tabindex="-1">
        <button>Open child</button>
        <div id="child" tabindex="-1"><button>Inside</button></div>
      </div>
    `
    let target = get('#first')
    let parent = activate(get('#parent'), { modal: true, returnFocus: () => target })
    let child = activate(get('#child'))
    parent.dispose()
    target = get('#second')
    child.dispose()
    expect(document.activeElement).toBe(get('#first'))
  })

  it('restores through multiple ancestors disposed before the innermost scope', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button>
      <div id="parent" tabindex="-1">
        <button>Open child</button>
        <div id="child" tabindex="-1">
          <button>Open grandchild</button>
          <div id="grandchild" tabindex="-1"><button>Inside</button></div>
        </div>
      </div>
    `
    get('#opener').focus()
    let parent = activate(get('#parent'))
    let child = activate(get('#child'))
    let grandchild = activate(get('#grandchild'))
    child.dispose()
    parent.dispose()
    get('#parent').hidden = true
    grandchild.dispose()
    expect(document.activeElement).toBe(get('#opener'))
  })

  it('honors disabled restoration while resolving a disposed ancestor', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button>
      <div id="parent" tabindex="-1">
        <button>Open child</button>
        <div id="child" tabindex="-1"><button id="inside">Inside</button></div>
      </div>
    `
    get('#opener').focus()
    let parent = activate(get('#parent'), { modal: true, returnFocus: false })
    let child = activate(get('#child'))
    parent.dispose()
    child.dispose()
    expect(document.activeElement).toBe(get('#inside'))
  })

  it('allows a newer sibling scope and does not restore an older scope over it', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button>
      <div id="first-dialog" tabindex="-1"><button id="first-control">First</button></div>
      <div id="second-dialog" tabindex="-1"><button id="second-control">Second</button></div>
    `
    get('#opener').focus()
    let first = activate(get('#first-dialog'))
    let second = activate(get('#second-dialog'), { modal: true, returnFocus: get('#opener') })
    expect(document.activeElement).toBe(get('#second-control'))
    expect(get('#second-dialog').inert).toBe(false)
    expect(get('#first-dialog').inert).toBe(true)
    first.dispose()
    expect(document.activeElement).toBe(get('#second-control'))
    second.dispose()
    expect(document.activeElement).toBe(get('#opener'))
  })

  it('traps focus without making outside content inert in trap-focus mode', () => {
    document.body.innerHTML = `
      <button id="outside">Outside</button>
      <div id="dialog" tabindex="-1"><input id="inside" /></div>
    `
    activate(get('#dialog'), { modal: 'trap-focus' })
    expect(get('#outside').inert).toBe(false)
    expect(get('#outside').getAttribute('aria-hidden')).toBe('true')
    get('#outside').focus()
    expect(document.activeElement).toBe(get('#inside'))
  })

  it('keeps a modal parent isolated while a nonmodal child can focus parent controls', () => {
    document.body.innerHTML = `
      <button id="outside">Outside</button>
      <div id="parent" tabindex="-1">
        <button id="first">First</button>
        <div id="child" tabindex="-1"><input id="inside" /></div>
        <button id="last">Last</button>
      </div>
    `
    activate(get('#parent'))
    let outsideTarget: EventTarget | null = null
    activate(get('#child'), {
      modal: false,
      onFocusOutside(event) {
        outsideTarget = event.target
      },
    })
    expect(get('#outside').inert).toBe(true)
    expect(get('#outside').getAttribute('aria-hidden')).toBe('true')
    get('#outside').focus()
    expect(document.activeElement).toBe(get('#inside'))
    get('#last').focus()
    expect(document.activeElement).toBe(get('#last'))
    expect(outsideTarget).toBe(get('#last'))
    expect(tab(get('#last')).defaultPrevented).toBe(false)
    get('#first').focus()
    expect(tab(get('#first'), true).defaultPrevented).toBe(false)
  })

  it('keeps modal pointer isolation while a child traps focus more narrowly', async () => {
    document.body.innerHTML = `
      <button id="outside">Outside</button>
      <div id="parent" tabindex="-1">
        <button id="parent-control">Parent</button>
        <div id="child" tabindex="-1"><input id="inside" /></div>
      </div>
    `
    let parent = activate(get('#parent'))
    let child = activate(get('#child'), { modal: 'trap-focus' })
    expect(get('#outside').inert).toBe(true)
    expect(get('#parent-control').inert).toBe(false)
    expect(get('#parent-control').getAttribute('aria-hidden')).toBe('true')
    get('#parent-control').focus()
    expect(document.activeElement).toBe(get('#inside'))
    let background = document.createElement('button')
    document.body.append(background)
    await waitForMutation(background, { attributes: true }, () => background.inert)
    expect(background.inert).toBe(true)
    child.dispose()
    expect(get('#parent-control').hasAttribute('aria-hidden')).toBe(false)
    expect(get('#outside').inert).toBe(true)
    parent.dispose()
    expect(get('#outside').inert).toBe(false)
    expect(background.inert).toBe(false)
  })

  it('keeps parent controls clickable when restoring screen reader hiding for a child that only traps focus', async () => {
    document.body.innerHTML =
      '<main id="background"></main><div id="parent" tabindex="-1"><button id="sibling">Parent</button><div id="child" tabindex="-1"><input /></div></div>'
    activate(get('#parent'))
    let child = activate(get('#child'), { modal: 'trap-focus' })
    let background = get('#background')
    let sibling = get('#sibling')
    sibling.removeAttribute('aria-hidden')
    background.removeAttribute('inert')
    await waitForMutation(
      document.body,
      { attributes: true, subtree: true },
      () => background.inert && sibling.getAttribute('aria-hidden') === 'true',
    )
    expect(background.inert).toBe(true)
    expect(sibling.getAttribute('aria-hidden')).toBe('true')
    expect(sibling.inert).toBe(false)
    child.dispose()
    expect(sibling.hasAttribute('aria-hidden')).toBe(false)
    expect(background.inert).toBe(true)
  })

  it('retains a parent focus trap when its nonmodal child is open', () => {
    document.body.innerHTML = `
      <button id="outside">Outside</button>
      <div id="parent" tabindex="-1">
        <button id="parent-control">Parent</button>
        <div id="child" tabindex="-1"><input id="inside" /></div>
      </div>
    `
    activate(get('#parent'), { modal: 'trap-focus' })
    let outsideEvents = 0
    activate(get('#child'), {
      modal: false,
      onFocusOutside() {
        outsideEvents++
      },
    })
    expect(get('#outside').inert).toBe(false)
    expect(get('#outside').getAttribute('aria-hidden')).toBe('true')
    get('#outside').focus()
    expect(document.activeElement).toBe(get('#inside'))
    expect(outsideEvents).toBe(0)
    get('#parent-control').focus()
    expect(document.activeElement).toBe(get('#parent-control'))
    expect(outsideEvents).toBe(1)
  })

  it('preserves each ancestor constraint through three mixed modes', () => {
    document.body.innerHTML = `
      <button id="outside">Outside</button>
      <div id="parent" tabindex="-1">
        <button id="parent-control">Parent</button>
        <div id="child" tabindex="-1">
          <button id="child-control">Child</button>
          <div id="grandchild" tabindex="-1"><input id="inside" /></div>
        </div>
      </div>
    `
    activate(get('#parent'))
    activate(get('#child'), { modal: 'trap-focus' })
    activate(get('#grandchild'), { modal: false })
    expect(get('#outside').inert).toBe(true)
    expect(get('#parent-control').inert).toBe(false)
    expect(get('#parent-control').getAttribute('aria-hidden')).toBe('true')
    expect(get('#child-control').hasAttribute('aria-hidden')).toBe(false)
    expect(tab(get('#inside')).defaultPrevented).toBe(false)
    get('#child-control').focus()
    get('#parent-control').focus()
    expect(document.activeElement).toBe(get('#child-control'))
  })

  it('keeps a later nonmodal sibling available within the earlier modal boundary', () => {
    document.body.innerHTML = `
      <button id="outside">Outside</button>
      <div id="parent" tabindex="-1"><button id="first">First</button></div>
      <div id="child" tabindex="-1"><button id="last">Last</button></div>
    `
    activate(get('#parent'))
    activate(get('#child'), { modal: false })
    expect(get('#outside').inert).toBe(true)
    expect(get('#child').inert).toBe(false)
    expect(document.activeElement).toBe(get('#last'))
    expect(tab(get('#last')).defaultPrevented).toBe(false)
    get('#first').focus()
    expect(tab(get('#first'), true).defaultPrevented).toBe(false)
  })

  it('keeps ancestor constraints when the active child mode becomes nonmodal', () => {
    document.body.innerHTML = `
      <button id="outside">Outside</button>
      <div id="parent" tabindex="-1">
        <button id="parent-control">Parent</button>
        <div id="child" tabindex="-1"><input /></div>
      </div>
    `
    activate(get('#parent'))
    let child = activate(get('#child'))
    child.update({ modal: false })
    expect(get('#outside').inert).toBe(true)
    expect(get('#outside').getAttribute('aria-hidden')).toBe('true')
    expect(get('#parent-control').inert).toBe(false)
    get('#parent-control').focus()
    expect(document.activeElement).toBe(get('#parent-control'))
  })

  it('recovers outside focus when an existing ancestor becomes modal', () => {
    document.body.innerHTML = `
      <button id="outside">Outside</button>
      <div id="parent" tabindex="-1">
        <button>Parent</button>
        <div id="child" tabindex="-1"><input id="inside" /></div>
      </div>
    `
    let parent = activate(get('#parent'), { modal: false })
    activate(get('#child'), { modal: false })
    get('#outside').focus()
    parent.update({ modal: true })
    expect(document.activeElement).toBe(get('#inside'))
    expect(get('#outside').inert).toBe(true)
  })

  it('updates modality in place and retains the original focus return target', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button>
      <div id="dialog" tabindex="-1"><button id="inside">Inside</button></div>
    `
    get('#opener').focus()
    let scope = activate(get('#dialog'))
    scope.update({ modal: 'trap-focus' })
    expect(get('#opener').inert).toBe(false)
    expect(get('#opener').getAttribute('aria-hidden')).toBe('true')
    scope.update({ modal: false })
    expect(get('#opener').hasAttribute('aria-hidden')).toBe(false)
    expect(document.activeElement).toBe(get('#inside'))
    scope.dispose()
    expect(document.activeElement).toBe(get('#opener'))
  })

  it('does not promote a suspended scope when its mode changes', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button>
      <div id="first-dialog" tabindex="-1"><button id="first-control">First</button></div>
      <div id="second-dialog" tabindex="-1"><button id="second-control">Second</button></div>
    `
    get('#opener').focus()
    let first = activate(get('#first-dialog'))
    let second = activate(get('#second-dialog'))
    first.update({ modal: false })
    expect(document.activeElement).toBe(get('#second-control'))
    expect(get('#first-dialog').inert).toBe(true)
    expect(get('#second-dialog').inert).toBe(false)
    expect(tab(get('#second-control')).defaultPrevented).toBe(false)
    second.dispose()
    expect(document.activeElement).toBe(get('#first-control'))
    expect(get('#opener').inert).toBe(false)
    first.dispose()
    expect(document.activeElement).toBe(get('#opener'))
  })

  it('does not restore focus to a remembered control moved outside the dialog', () => {
    document.body.innerHTML = `
      <button id="outside">Outside</button>
      <div id="dialog" tabindex="-1"><button id="inside">Inside</button></div>
    `
    activate(get('#dialog'), { modal: 'trap-focus' })
    document.body.append(get('#inside'))
    get('#outside').focus()
    expect(document.activeElement).toBe(get('#dialog'))
  })

  it('allows outside focus and reports it for a nonmodal scope', () => {
    document.body.innerHTML = `
      <button id="outside">Outside</button>
      <div id="dialog" tabindex="-1"><button id="inside">Inside</button></div>
    `
    let outsideTarget: EventTarget | null = null
    activate(get('#dialog'), {
      modal: false,
      onFocusOutside(event) {
        outsideTarget = event.target
      },
    })
    get('#outside').focus()
    expect(document.activeElement).toBe(get('#outside'))
    expect(outsideTarget).toBe(get('#outside'))
    expect(get('#outside').hasAttribute('aria-hidden')).toBe(false)
    expect(get('#outside').inert).toBe(false)
  })

  it('preserves intentional outside focus when restoration is disabled on disposal', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button><button id="outside">Outside</button>
      <div id="dialog" tabindex="-1"><button>Inside</button></div>
    `
    get('#opener').focus()
    let scope = activate(get('#dialog'), { modal: false })
    get('#outside').focus()
    scope.dispose({ restoreFocus: false })
    expect(document.activeElement).toBe(get('#outside'))
  })

  it('supports explicit initial and return targets', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button><button id="return">Return</button>
      <div id="dialog" tabindex="-1"><button>First</button><h2 id="heading" tabindex="-1">Heading</h2></div>
    `
    get('#opener').focus()
    let scope = activate(get('#dialog'), {
      modal: true,
      initialFocus: get('#heading'),
      returnFocus: get('#return'),
    })
    expect(document.activeElement).toBe(get('#heading'))
    scope.dispose()
    expect(document.activeElement).toBe(get('#return'))
  })

  it('resolves a return target when the scope closes', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button>
      <div id="dialog" tabindex="-1"><button>Inside</button></div>
    `
    get('#opener').focus()
    let returnTarget: HTMLElement | null = null
    let scope = activate(get('#dialog'), { modal: true, returnFocus: () => returnTarget })
    returnTarget = document.createElement('button')
    document.body.append(returnTarget)
    scope.dispose()
    expect(document.activeElement).toBe(returnTarget)
  })

  it('uses the opener when a lazy return target is absent', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button>
      <div id="dialog" tabindex="-1"><button>Inside</button></div>
    `
    get('#opener').focus()
    let scope = activate(get('#dialog'), { modal: true, returnFocus: () => null })
    scope.dispose()
    expect(document.activeElement).toBe(get('#opener'))
  })

  it('supports disabling autofocus and focus restoration', () => {
    document.body.innerHTML = `
      <button id="opener">Open</button>
      <div id="dialog" tabindex="-1"><button id="inside">Inside</button></div>
    `
    get('#opener').focus()
    let scope = activate(get('#dialog'), { modal: false, initialFocus: false, returnFocus: false })
    expect(document.activeElement).toBe(get('#opener'))
    get('#inside').focus()
    scope.dispose()
    expect(document.activeElement).toBe(get('#inside'))
  })

  it('focuses the dialog when its focused control is removed', async () => {
    document.body.innerHTML =
      '<div id="dialog" tabindex="-1"><button id="inside">Inside</button></div>'
    activate(get('#dialog'))
    get('#inside').remove()
    await Promise.resolve()
    expect(document.activeElement).toBe(get('#dialog'))
  })

  it('leaves outside focus alone when a previously focused nonmodal control is removed', async () => {
    document.body.innerHTML = `
      <button id="outside">Outside</button>
      <div id="dialog" tabindex="-1"><button id="inside">Inside</button></div>
    `
    activate(get('#dialog'), { modal: false })
    get('#outside').focus()
    get('#inside').remove()
    await Promise.resolve()
    expect(document.activeElement).toBe(get('#outside'))
  })

  it('returns focus to the last focused dialog control after navigation resets it', () => {
    let navigation = new EventTarget()
    mockNavigation(navigation)
    document.body.innerHTML =
      '<div id="dialog" tabindex="-1"><input /><button id="last">Last</button></div>'
    activate(get('#dialog'))
    get('#last').focus()
    get('#last').blur()
    navigation.dispatchEvent(new Event('navigatesuccess'))
    expect(document.activeElement).toBe(get('#last'))
  })

  it('restores focus after navigation in the child dialog and later in the parent after the child closes', () => {
    let navigation = new EventTarget()
    mockNavigation(navigation)
    document.body.innerHTML =
      '<div id="parent" tabindex="-1"><button>Parent</button><div id="child" tabindex="-1"><input id="inside" /></div></div>'
    activate(get('#parent'))
    let child = activate(get('#child'), { modal: 'trap-focus' })
    get('#inside').blur()
    navigation.dispatchEvent(new Event('navigatesuccess'))
    expect(document.activeElement).toBe(get('#inside'))
    child.dispose()
    get('#parent').focus()
    get('#parent').blur()
    navigation.dispatchEvent(new Event('navigatesuccess'))
    expect(document.activeElement).toBe(get('#parent'))
  })

  it('does not move focus back into a non-modal dialog after navigation', () => {
    let navigation = new EventTarget()
    mockNavigation(navigation)
    document.body.innerHTML = '<div id="dialog" tabindex="-1"><input id="inside" /></div>'
    activate(get('#dialog'), { modal: false })
    get('#inside').blur()
    navigation.dispatchEvent(new Event('navigatesuccess'))
    expect(document.activeElement).toBe(document.body)
  })

  it('respects initialFocus: false after navigation until a dialog control has been focused', () => {
    let navigation = new EventTarget()
    mockNavigation(navigation)
    document.body.innerHTML = '<div id="dialog" tabindex="-1"><input /></div>'
    activate(get('#dialog'), { modal: true, initialFocus: false })
    navigation.dispatchEvent(new Event('navigatesuccess'))
    expect(document.activeElement).toBe(document.body)

    let field = get('input')
    field.focus()
    field.blur()
    navigation.dispatchEvent(new Event('navigatesuccess'))
    expect(document.activeElement).toBe(field)
  })

  it("does not take focus from a notification's Undo button after navigation", () => {
    let navigation = new EventTarget()
    mockNavigation(navigation)
    document.body.innerHTML =
      '<div id="dialog" tabindex="-1"><input /></div><section id="notifications"><button id="action">Undo</button></section>'
    let unregister = registerModalExemptRegion({ node: get('#notifications') })
    try {
      activate(get('#dialog'))
      get('#action').focus()
      navigation.dispatchEvent(new Event('navigatesuccess'))
      expect(document.activeElement).toBe(get('#action'))
    } finally {
      unregister()
    }
  })

  it('includes shadow-root controls in autofocus and leaves Tab to the browser', () => {
    document.body.innerHTML =
      '<div id="dialog" tabindex="-1"><div id="host"></div><button id="last">Last</button></div>'
    let shadow = get('#host').attachShadow({ mode: 'open' })
    let control = document.createElement('button')
    control.textContent = 'Shadow control'
    shadow.append(control)
    activate(get('#dialog'))
    expect(shadow.activeElement).toBe(control)
    expect(tab(control, true).defaultPrevented).toBe(false)
    get('#last').focus()
    expect(tab(get('#last')).defaultPrevented).toBe(false)
  })

  it('recovers focus when the focused control is removed from a shadow root', async () => {
    document.body.innerHTML = '<div id="dialog" tabindex="-1"><div id="host"></div></div>'
    let shadow = get('#host').attachShadow({ mode: 'open' })
    let control = document.createElement('button')
    shadow.append(control)
    activate(get('#dialog'))
    control.remove()
    await Promise.resolve()
    expect(document.activeElement).toBe(get('#dialog'))
  })

  it('keeps a dialog inside a shadow root available while shielding its siblings', () => {
    document.body.innerHTML = '<button id="outside">Outside</button><div id="host"></div>'
    let shadow = get('#host').attachShadow({ mode: 'open' })
    let surface = document.createElement('div')
    surface.tabIndex = -1
    let control = document.createElement('button')
    surface.append(control)
    let sibling = document.createElement('button')
    shadow.append(surface, sibling)
    activate(surface)
    expect(shadow.activeElement).toBe(control)
    expect(get('#host').inert).toBe(false)
    expect(sibling.inert).toBe(true)
    expect(get('#outside').inert).toBe(true)
  })

  it('allows focus in a nested native popover', () => {
    document.body.innerHTML = `
      <div id="dialog" tabindex="-1"><button>First</button><div id="popover" popover="manual"><input id="input" /></div></div>
    `
    activate(get('#dialog'))
    get('#popover').showPopover()
    get('#input').focus()
    expect(document.activeElement).toBe(get('#input'))
    get('#popover').hidePopover()
  })
})
