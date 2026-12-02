import { expect } from '@remix-run/assert'
import { afterEach, describe, it } from '@remix-run/test'

import { createRoot, on, type Handle, type RemixNode } from '@remix-run/component'

import * as dialog from './dialog.ts'
import * as popover from './popover.ts'
import * as tooltip from './tooltip.ts'
import type { TooltipOpenChangeEvent, TooltipOpenChangeReason } from './tooltip.ts'

let roots: ReturnType<typeof createRoot>[] = []

afterEach(() => {
  for (let root of roots) root.dispose()
  roots = []
  document.body.replaceChildren()
})

function renderApp(node: RemixNode) {
  let container = document.createElement('div')
  document.body.append(container)
  let root = createRoot(container)
  root.render(node)
  root.flush()
  roots.push(root)
  return { container, root }
}

async function settle(root: ReturnType<typeof createRoot>) {
  root.flush()
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  })
  root.flush()
}

function pointer(
  target: HTMLElement,
  type: 'pointerenter' | 'pointerleave',
  pointerType = 'mouse',
) {
  target.dispatchEvent(new PointerEvent(type, { pointerType, clientX: 0, clientY: 0 }))
}

function key(target: EventTarget, keyValue: string, init: KeyboardEventInit = {}) {
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: keyValue, ...init }))
}

function press(target: EventTarget) {
  target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }))
}

function isOpen(popup: HTMLElement) {
  return popup.hasAttribute('data-open')
}

function Tip(handle: Handle<{ label: string; props?: tooltip.TooltipContextProps }>) {
  return () => (
    <tooltip.Context {...handle.props.props}>
      <button type="button" id={`${handle.props.label}-trigger`} mix={tooltip.trigger()}>
        {handle.props.label}
      </button>
      <div id={`${handle.props.label}-popup`} mix={tooltip.popup({ placement: 'top', offset: 4 })}>
        {handle.props.label} tip
        <span mix={tooltip.arrow()} />
      </div>
    </tooltip.Context>
  )
}

function TipInPopover(handle: Handle<{ onHide(reason: string): void }>) {
  return () => (
    <popover.Context>
      <button type="button" mix={popover.anchor({ placement: 'bottom' })}>
        Format
      </button>
      <popover.SurfaceContext>
        <div
          mix={popover.surface({
            open: true,
            onHide: (request) => handle.props.onHide(request?.reason ?? 'none'),
          })}
        >
          <Tip label="bold" />
        </div>
      </popover.SurfaceContext>
    </popover.Context>
  )
}

function get(container: HTMLElement, label: string) {
  return {
    trigger: container.querySelector(`#${label}-trigger`) as HTMLButtonElement,
    popup: container.querySelector(`#${label}-popup`) as HTMLElement,
  }
}

describe('tooltip', () => {
  it('renders a visual-only popup that leaves the trigger name to the author', () => {
    let { container } = renderApp(<Tip label="bold" />)
    let { trigger, popup } = get(container, 'bold')

    expect(popup.getAttribute('role')).toBe(null)
    expect(popup.tabIndex).toBe(-1)
    expect(popup.hasAttribute('popover')).toBe(false)
    expect(popup.getAttribute('data-state')).toBe('closed')
    expect(trigger.getAttribute('aria-describedby')).toBe(null)
    expect(isOpen(popup)).toBe(false)
  })

  it('opens after the hover delay', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(<Tip label="bold" props={{ delay: 300 }} />)
    let { trigger, popup } = get(container, 'bold')

    pointer(trigger, 'pointerenter')
    timers.advance(299)
    await settle(root)
    expect(isOpen(popup)).toBe(false)

    timers.advance(1)
    await settle(root)
    expect(isOpen(popup)).toBe(true)
    expect(popup.getAttribute('data-state')).toBe('open')
    expect(trigger.getAttribute('aria-describedby')).toBe(null)
    expect(popup.getAttribute('data-anchor-placement')).toMatch(/^(top|bottom)/)
  })

  it('cancels a pending open when the pointer leaves first', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(<Tip label="bold" props={{ delay: 300 }} />)
    let { trigger, popup } = get(container, 'bold')

    pointer(trigger, 'pointerenter')
    timers.advance(200)
    pointer(trigger, 'pointerleave')
    timers.advance(500)
    await settle(root)

    expect(isOpen(popup)).toBe(false)
  })

  it('ignores touch hover', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(<Tip label="bold" props={{ delay: 0 }} />)
    let { trigger, popup } = get(container, 'bold')

    pointer(trigger, 'pointerenter', 'touch')
    timers.advance(1000)
    await settle(root)

    expect(isOpen(popup)).toBe(false)
  })

  it('closes after the close delay when the pointer leaves', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(<Tip label="bold" props={{ delay: 0, closeDelay: 100 }} />)
    let { trigger, popup } = get(container, 'bold')

    pointer(trigger, 'pointerenter')
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    pointer(trigger, 'pointerleave')
    timers.advance(99)
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    timers.advance(1)
    await settle(root)
    expect(isOpen(popup)).toBe(false)
    expect(trigger.getAttribute('aria-describedby')).toBe(null)
  })

  it('stays open while the pointer is over the popup', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(<Tip label="bold" props={{ delay: 0, closeDelay: 100 }} />)
    let { trigger, popup } = get(container, 'bold')

    pointer(trigger, 'pointerenter')
    await settle(root)
    pointer(trigger, 'pointerleave')
    pointer(popup, 'pointerenter')
    timers.advance(500)
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    pointer(popup, 'pointerleave')
    timers.advance(100)
    await settle(root)
    expect(isOpen(popup)).toBe(false)
  })

  it('opens immediately on keyboard focus and closes on blur', async () => {
    let { container, root } = renderApp(<Tip label="bold" />)
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    expect(trigger.matches(':focus-visible')).toBe(true)
    expect(isOpen(popup)).toBe(true)

    trigger.blur()
    await settle(root)
    expect(isOpen(popup)).toBe(false)
  })

  it('closes on Escape from anywhere in the document', async () => {
    let reasons: TooltipOpenChangeReason[] = []
    let { container, root } = renderApp(
      <Tip label="bold" props={{ onOpenChange: (_open, reason) => reasons.push(reason) }} />,
    )
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    key(document.body, 'Escape')
    await settle(root)
    expect(isOpen(popup)).toBe(false)
    expect(document.activeElement).toBe(trigger)
    expect(reasons).toEqual(['trigger-focus', 'escape-key'])
  })

  it('takes the first Escape so the popover that owns it closes on the next one', async () => {
    let hides: string[] = []
    let { container, root } = renderApp(<TipInPopover onHide={(reason) => hides.push(reason)} />)
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    key(trigger, 'Escape')
    await settle(root)
    expect(isOpen(popup)).toBe(false)
    expect(hides).toEqual([])

    key(trigger, 'Escape')
    await settle(root)
    expect(hides).toEqual(['escape-key'])
  })

  it('lets an outside click close both the tooltip and the popover that owns it', async () => {
    let hides: string[] = []
    let { container, root } = renderApp(<TipInPopover onHide={(reason) => hides.push(reason)} />)
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    let outside = document.createElement('button')
    document.body.append(outside)
    outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }))
    outside.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }))
    outside.click()
    await settle(root)
    expect(isOpen(popup)).toBe(false)
    expect(hides).toEqual(['outside-click'])
  })

  it('preserves outside focus when an outside click closes both the tooltip and its owning popover', async () => {
    let open = true
    let outside = document.createElement('button')
    outside.textContent = 'Outside'
    document.body.append(outside)

    function PopoverWithTip(handle: Handle) {
      return () => (
        <popover.Context>
          <button
            type="button"
            id="popover-trigger"
            mix={[popover.anchor({ placement: 'bottom' }), popover.focusOnHide()]}
          >
            Format
          </button>
          <popover.SurfaceContext>
            <div
              mix={popover.surface({
                open,
                onHide() {
                  open = false
                  handle.update()
                },
              })}
            >
              <Tip label="bold" />
            </div>
          </popover.SurfaceContext>
        </popover.Context>
      )
    }

    let { container, root } = renderApp(<PopoverWithTip />)
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }))
    outside.focus()
    outside.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }))
    outside.click()
    await settle(root)
    expect(isOpen(popup)).toBe(false)
    expect(open).toBe(false)
    expect(document.activeElement).toBe(outside)
  })

  it('keeps a portaled tooltip inside a modal dialog and paints it above the dialog', async () => {
    let { container, root } = renderApp(
      <dialog.Context defaultOpen>
        <dialog.SurfaceContext>
          <div id="surface" mix={dialog.surface()}>
            <tooltip.Context>
              <button type="button" id="bold-trigger" mix={tooltip.trigger()}>
                Bold
              </button>
              <tooltip.Portal>
                <div id="bold-popup" mix={tooltip.popup()}>
                  Bold tip
                </div>
              </tooltip.Portal>
            </tooltip.Context>
          </div>
        </dialog.SurfaceContext>
      </dialog.Context>,
    )
    await settle(root)
    let trigger = container.querySelector('#bold-trigger') as HTMLButtonElement
    trigger.focus()
    await settle(root)

    let popup = document.querySelector('#bold-popup') as HTMLElement
    let surface = container.querySelector('#surface') as HTMLElement
    expect(isOpen(popup)).toBe(true)
    expect(container.contains(popup)).toBe(false)
    expect(popup.closest('[inert], [aria-hidden="true"]')).toBe(null)
    expect(Number(getComputedStyle(popup).zIndex)).toBeGreaterThan(
      Number(getComputedStyle(surface).zIndex),
    )
  })

  it('ignores Escape while an IME composition is active', async () => {
    let { container, root } = renderApp(<Tip label="bold" />)
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    key(document.body, 'Escape', { isComposing: true })
    await settle(root)
    expect(isOpen(popup)).toBe(true)
  })

  it('does not reopen after Escape until the pointer leaves the trigger', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(<Tip label="bold" props={{ delay: 0 }} />)
    let { trigger, popup } = get(container, 'bold')

    pointer(trigger, 'pointerenter')
    await settle(root)
    key(document.body, 'Escape')
    await settle(root)
    expect(isOpen(popup)).toBe(false)

    pointer(trigger, 'pointerenter')
    timers.advance(100)
    await settle(root)
    expect(isOpen(popup)).toBe(false)

    pointer(trigger, 'pointerleave')
    pointer(trigger, 'pointerenter')
    await settle(root)
    expect(isOpen(popup)).toBe(true)
  })

  it('opens on keyboard focus after Escape closed a tooltip the user was not on', async () => {
    let { container, root } = renderApp(<Tip label="bold" props={{ defaultOpen: true }} />)
    let { trigger, popup } = get(container, 'bold')
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    key(document.body, 'Escape')
    await settle(root)
    expect(isOpen(popup)).toBe(false)

    trigger.focus()
    await settle(root)
    expect(isOpen(popup)).toBe(true)
  })

  it('closes on an outside press but not a press inside the popup', async () => {
    let reasons: TooltipOpenChangeReason[] = []
    let { container, root } = renderApp(
      <Tip label="bold" props={{ onOpenChange: (_open, reason) => reasons.push(reason) }} />,
    )
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    press(popup)
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    press(document.body)
    await settle(root)
    expect(isOpen(popup)).toBe(false)
    expect(reasons).toEqual(['trigger-focus', 'outside-press'])
  })

  it('stays open while focus moves from the trigger into the popup', async () => {
    let { container, root } = renderApp(<Tip label="bold" />)
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    popup.focus()
    await settle(root)
    expect(document.activeElement).toBe(popup)
    expect(isOpen(popup)).toBe(true)

    popup.blur()
    await settle(root)
    expect(isOpen(popup)).toBe(false)
  })

  it('does not reopen when the window regains focus on the trigger', async () => {
    let { container, root } = renderApp(<Tip label="bold" />)
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    // Leaving the window blurs the trigger without changing the document's active element.
    trigger.dispatchEvent(new FocusEvent('blur'))
    window.dispatchEvent(new Event('blur'))
    await settle(root)
    expect(isOpen(popup)).toBe(false)

    trigger.dispatchEvent(new FocusEvent('focus'))
    await settle(root)
    expect(isOpen(popup)).toBe(false)

    trigger.blur()
    trigger.focus()
    await settle(root)
    expect(isOpen(popup)).toBe(true)
  })

  it('opens on hover after the window regains focus on the trigger', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(<Tip label="bold" props={{ delay: 0 }} />)
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    trigger.dispatchEvent(new FocusEvent('blur'))
    window.dispatchEvent(new Event('blur'))
    trigger.dispatchEvent(new FocusEvent('focus'))
    await settle(root)
    expect(isOpen(popup)).toBe(false)

    pointer(trigger, 'pointerenter')
    timers.advance(0)
    await settle(root)
    expect(isOpen(popup)).toBe(true)
  })

  it('stays open when the pointer returns to the trigger after aiming at the popup', async (t) => {
    let timers = t.useFakeTimers()
    let reasons: string[] = []
    let { container, root } = renderApp(
      <Tip
        label="bold"
        props={{ delay: 0, onOpenChange: (open, reason) => void reasons.push(`${open}:${reason}`) }}
      />,
    )
    let { trigger, popup } = get(container, 'bold')

    pointer(trigger, 'pointerenter')
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    // Leave from the trigger edge that faces the popup so an aim session starts.
    let triggerRect = trigger.getBoundingClientRect()
    let popupAbove = popup.getBoundingClientRect().bottom <= triggerRect.top
    trigger.dispatchEvent(
      new PointerEvent('pointerleave', {
        pointerType: 'mouse',
        clientX: triggerRect.left + triggerRect.width / 2,
        clientY: popupAbove ? triggerRect.top : triggerRect.bottom,
      }),
    )
    pointer(trigger, 'pointerenter')
    timers.advance(1000)
    await settle(root)
    expect(isOpen(popup)).toBe(true)
    // With no delays, a close and instant reopen would also end open, so check it never closed.
    expect(reasons).toEqual(['true:trigger-hover'])
  })

  it('closes on press and does not reopen until the pointer re-enters', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(<Tip label="bold" props={{ delay: 0 }} />)
    let { trigger, popup } = get(container, 'bold')

    pointer(trigger, 'pointerenter')
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    press(trigger)
    await settle(root)
    expect(isOpen(popup)).toBe(false)

    pointer(trigger, 'pointerenter')
    timers.advance(100)
    await settle(root)
    expect(isOpen(popup)).toBe(false)

    pointer(trigger, 'pointerleave')
    pointer(trigger, 'pointerenter')
    await settle(root)
    expect(isOpen(popup)).toBe(true)
  })

  it('does not suppress mouse hover after a touch press', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(<Tip label="bold" props={{ delay: 0 }} />)
    let { trigger, popup } = get(container, 'bold')

    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
    pointer(trigger, 'pointerenter')
    timers.advance(0)
    await settle(root)
    expect(isOpen(popup)).toBe(true)
  })

  it('supports controlled state', async () => {
    let requests: boolean[] = []
    function Controlled(handle: Handle) {
      let open = false
      return () => (
        <>
          <Tip label="bold" props={{ open, onOpenChange: (next) => void requests.push(next) }} />
          <button
            type="button"
            id="external"
            mix={on('click', () => {
              open = !open
              void handle.update()
            })}
          />
        </>
      )
    }

    let { container, root } = renderApp(<Controlled />)
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    expect(requests).toEqual([true])
    expect(isOpen(popup)).toBe(false)

    let external = container.querySelector('#external') as HTMLButtonElement
    external.click()
    await settle(root)
    expect(isOpen(popup)).toBe(true)
  })

  it('does not open when disabled', async () => {
    let { container, root } = renderApp(<Tip label="bold" props={{ disabled: true }} />)
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    expect(isOpen(popup)).toBe(false)
  })

  it('closes with the disabled reason when disabled while open', async () => {
    let reasons: TooltipOpenChangeReason[] = []
    let disabled = false
    let update = () => {}
    function Toggleable(handle: Handle) {
      update = () => void handle.update()
      return () => (
        <Tip
          label="bold"
          props={{ disabled, onOpenChange: (_open, reason) => void reasons.push(reason) }}
        />
      )
    }

    let { container, root } = renderApp(<Toggleable />)
    let { trigger, popup } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    expect(isOpen(popup)).toBe(true)

    disabled = true
    update()
    await settle(root)
    expect(isOpen(popup)).toBe(false)
    expect(reasons).toEqual(['trigger-focus', 'disabled'])

    disabled = false
    update()
    await settle(root)
    expect(isOpen(popup)).toBe(false)
  })

  it('does not report a disabled close for a tooltip that was never shown', async () => {
    let reasons: TooltipOpenChangeReason[] = []
    let { container, root } = renderApp(
      <Tip
        label="bold"
        props={{
          defaultOpen: true,
          disabled: true,
          onOpenChange: (_open, reason) => void reasons.push(reason),
        }}
      />,
    )
    await settle(root)
    expect(isOpen(get(container, 'bold').popup)).toBe(false)
    expect(reasons).toEqual([])
  })

  it('dispatches a bubbling open change event from the trigger', async () => {
    let events: TooltipOpenChangeEvent[] = []
    let { container, root } = renderApp(
      <div mix={tooltip.onTooltipOpenChange((event) => void events.push(event))}>
        <Tip label="bold" />
      </div>,
    )
    let { trigger } = get(container, 'bold')

    trigger.focus()
    await settle(root)
    trigger.blur()
    await settle(root)

    expect(events.map((event) => [event.open, event.reason])).toEqual([
      [true, 'trigger-focus'],
      [false, 'trigger-focus'],
    ])
  })

  it('opens neighbours instantly within a warm group and closes the previous tooltip', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(
      <tooltip.GroupContext delay={500} timeout={300}>
        <Tip label="bold" />
        <Tip label="italic" />
      </tooltip.GroupContext>,
    )
    let bold = get(container, 'bold')
    let italic = get(container, 'italic')

    pointer(bold.trigger, 'pointerenter')
    timers.advance(499)
    await settle(root)
    expect(isOpen(bold.popup)).toBe(false)
    timers.advance(1)
    await settle(root)
    expect(isOpen(bold.popup)).toBe(true)
    expect(bold.popup.hasAttribute('data-instant')).toBe(false)

    pointer(italic.trigger, 'pointerenter')
    await settle(root)
    expect(isOpen(italic.popup)).toBe(true)
    expect(italic.popup.hasAttribute('data-instant')).toBe(true)
    expect(isOpen(bold.popup)).toBe(false)

    pointer(italic.trigger, 'pointerleave')
    await settle(root)
    expect(isOpen(italic.popup)).toBe(false)

    timers.advance(100)
    pointer(bold.trigger, 'pointerenter')
    await settle(root)
    expect(isOpen(bold.popup)).toBe(true)
  })

  it('finishes a closing group member immediately when a neighbor opens', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(
      <tooltip.GroupContext delay={500} timeout={300}>
        <Tip label="bold" />
        <Tip label="italic" />
      </tooltip.GroupContext>,
    )
    let bold = get(container, 'bold')
    let italic = get(container, 'italic')

    pointer(bold.trigger, 'pointerenter')
    timers.advance(500)
    await settle(root)
    expect(isOpen(bold.popup)).toBe(true)

    let animation = bold.popup.animate({ opacity: [1, 0] }, { duration: 10000 })
    animation.pause()
    t.after(() => animation.cancel())

    pointer(bold.trigger, 'pointerleave')
    await settle(root)
    expect(bold.popup.getAttribute('data-state')).toBe('closed')
    expect(isOpen(bold.popup)).toBe(true)

    pointer(italic.trigger, 'pointerenter')
    await settle(root)
    expect(isOpen(italic.popup)).toBe(true)
    expect(italic.popup.hasAttribute('data-instant')).toBe(true)
    expect(isOpen(bold.popup)).toBe(false)
  })

  it('does not warm the group when a controlled owner declines to open', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(
      <tooltip.GroupContext delay={500} timeout={300}>
        <Tip label="bold" props={{ open: false }} />
        <Tip label="italic" />
      </tooltip.GroupContext>,
    )
    let bold = get(container, 'bold')
    let italic = get(container, 'italic')

    pointer(bold.trigger, 'pointerenter')
    timers.advance(500)
    await settle(root)
    pointer(bold.trigger, 'pointerleave')
    timers.advance(1000)
    await settle(root)

    pointer(italic.trigger, 'pointerenter')
    await settle(root)
    expect(isOpen(italic.popup)).toBe(false)
    timers.advance(500)
    await settle(root)
    expect(isOpen(italic.popup)).toBe(true)
  })

  it('does not stay warm when an open tooltip unmounts before its render settles', async (t) => {
    let timers = t.useFakeTimers()
    let showBold = true
    let update = () => {}
    function Toolbar(handle: Handle) {
      update = () => void handle.update()
      return () => (
        <tooltip.GroupContext delay={500} timeout={300}>
          {showBold ? <Tip label="bold" props={{ defaultOpen: true }} /> : null}
          <Tip label="italic" />
        </tooltip.GroupContext>
      )
    }
    let { container, root } = renderApp(<Toolbar />)

    // Unmount in the same task as the open render, before its queued group sync runs.
    showBold = false
    update()
    root.flush()
    await settle(root)
    timers.advance(10_000)

    let italic = get(container, 'italic')
    pointer(italic.trigger, 'pointerenter')
    await settle(root)
    expect(isOpen(italic.popup)).toBe(false)
    timers.advance(500)
    await settle(root)
    expect(isOpen(italic.popup)).toBe(true)
  })

  it('cools down after the group timeout', async (t) => {
    let timers = t.useFakeTimers()
    let { container, root } = renderApp(
      <tooltip.GroupContext delay={500} timeout={300}>
        <Tip label="bold" />
        <Tip label="italic" />
      </tooltip.GroupContext>,
    )
    let bold = get(container, 'bold')
    let italic = get(container, 'italic')

    pointer(bold.trigger, 'pointerenter')
    timers.advance(500)
    await settle(root)
    pointer(bold.trigger, 'pointerleave')
    await settle(root)
    expect(isOpen(bold.popup)).toBe(false)

    timers.advance(300)
    pointer(italic.trigger, 'pointerenter')
    await settle(root)
    expect(isOpen(italic.popup)).toBe(false)
    timers.advance(500)
    await settle(root)
    expect(isOpen(italic.popup)).toBe(true)
  })

  it('positions the arrow toward the trigger', async () => {
    let { container, root } = renderApp(<Tip label="bold" />)
    let { trigger, popup } = get(container, 'bold')
    let arrow = popup.querySelector('[aria-hidden="true"]') as HTMLElement

    trigger.focus()
    await settle(root)

    let side = popup.getAttribute('data-anchor-placement')!.split('-')[0]
    expect(arrow.getAttribute('data-side')).toBe(side)
    expect(getComputedStyle(arrow).position).toBe('absolute')
    expect(arrow.style.left).toMatch(/px$/)
    expect(arrow.style.top).toBe('')
  })

  it('places the popup on top when placement is undefined', async () => {
    let { container, root } = renderApp(
      <tooltip.Context>
        <button type="button" id="plain-trigger" mix={tooltip.trigger()} style="margin: 120px">
          Plain
        </button>
        <div id="plain-popup" mix={tooltip.popup({ placement: undefined })}>
          Tip
        </div>
      </tooltip.Context>,
    )
    let trigger = container.querySelector('#plain-trigger') as HTMLButtonElement
    let popup = container.querySelector('#plain-popup') as HTMLElement

    trigger.focus()
    await settle(root)

    expect(popup.getAttribute('data-anchor-placement')).toBe('top')
  })

  it('keeps the arrow padded away from the popup edges', async () => {
    let { container, root } = renderApp(
      <tooltip.Context>
        <button type="button" id="wide-trigger" mix={tooltip.trigger()} style="width: 400px">
          Wide
        </button>
        <div id="wide-popup" mix={tooltip.popup({ placement: 'top-start' })} style="width: 100px">
          Tip
          <span mix={tooltip.arrow({ padding: 8 })} style="width: 10px; height: 5px" />
        </div>
      </tooltip.Context>,
    )
    let trigger = container.querySelector('#wide-trigger') as HTMLButtonElement
    let popup = container.querySelector('#wide-popup') as HTMLElement
    let arrow = popup.querySelector('[aria-hidden="true"]') as HTMLElement

    trigger.focus()
    await settle(root)

    expect(arrow.style.left).toBe(`${popup.clientWidth - 10 - 8}px`)
    expect(arrow.hasAttribute('data-uncentered')).toBe(true)
  })

  it('connects detached triggers to a shared tooltip via createHandle and swaps payloads', async (t) => {
    let timers = t.useFakeTimers()
    let tip = tooltip.createHandle<string>()
    let { container, root } = renderApp(
      <div style="display: flex; gap: 120px; padding: 60px">
        <button
          type="button"
          id="a-trigger"
          mix={tooltip.trigger({ handle: tip, payload: 'Bold' })}
        >
          Bold
        </button>
        <button
          type="button"
          id="b-trigger"
          mix={tooltip.trigger({ handle: tip, payload: 'Italic' })}
        >
          Italic
        </button>
        <tooltip.Context handle={tip} delay={400}>
          {({ payload, direction }) => (
            <div
              id="shared-popup"
              data-direction={direction ?? ''}
              mix={tooltip.popup({ placement: 'top', offset: 4 })}
            >
              {payload}
            </div>
          )}
        </tooltip.Context>
      </div>,
    )
    let a = container.querySelector('#a-trigger') as HTMLButtonElement
    let b = container.querySelector('#b-trigger') as HTMLButtonElement
    let popup = container.querySelector('#shared-popup') as HTMLElement

    pointer(a, 'pointerenter')
    timers.advance(400)
    await settle(root)
    expect(isOpen(popup)).toBe(true)
    expect(popup.textContent).toBe('Bold')
    expect(a.getAttribute('data-state')).toBe('open')
    expect(b.getAttribute('data-state')).toBe('closed')
    expect(tip.open).toBe(true)
    expect(tip.payload).toBe('Bold')
    expect(popup.getAttribute('data-direction')).toBe('')
    let firstLeft = popup.getBoundingClientRect().left

    // Moving straight to the second trigger swaps payload and re-anchors immediately.
    pointer(a, 'pointerleave')
    pointer(b, 'pointerenter')
    await settle(root)
    expect(isOpen(popup)).toBe(true)
    expect(popup.textContent).toBe('Italic')
    expect(popup.hasAttribute('data-instant')).toBe(true)
    expect(a.getAttribute('data-state')).toBe('closed')
    expect(b.getAttribute('data-state')).toBe('open')
    expect(tip.payload).toBe('Italic')
    expect(popup.getAttribute('data-direction')).toBe('right')
    expect(popup.getBoundingClientRect().left).toBeGreaterThan(firstLeft)

    // Keyboard focus also switches triggers without closing.
    a.focus()
    await settle(root)
    expect(isOpen(popup)).toBe(true)
    expect(popup.textContent).toBe('Bold')
    expect(popup.getAttribute('data-direction')).toBe('left')
    expect(a.getAttribute('data-state')).toBe('open')
    expect(b.getAttribute('data-state')).toBe('closed')
  })

  it('tracks cursor position along the configured trackCursorAxis and falls back on keyboard focus', async () => {
    let { container, root } = renderApp(
      <div style="padding: 80px">
        <tooltip.Context delay={0} trackCursorAxis="x">
          <button
            type="button"
            id="track-trigger"
            mix={tooltip.trigger()}
            style="width: 300px; height: 40px"
          >
            Timeline
          </button>
          <div id="track-popup" mix={tooltip.popup({ placement: 'top', offset: 8 })}>
            Position
          </div>
        </tooltip.Context>
      </div>,
    )
    let trigger = container.querySelector('#track-trigger') as HTMLButtonElement
    let popup = container.querySelector('#track-popup') as HTMLElement
    let rect = trigger.getBoundingClientRect()

    trigger.dispatchEvent(
      new PointerEvent('pointerenter', {
        pointerType: 'mouse',
        clientX: rect.left + 20,
        clientY: rect.top + 20,
      }),
    )
    await settle(root)
    expect(isOpen(popup)).toBe(true)
    let leftAtStart = popup.getBoundingClientRect().left

    trigger.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerType: 'mouse',
        clientX: rect.left + 240,
        clientY: rect.top + 20,
      }),
    )
    await settle(root)
    expect(popup.getBoundingClientRect().left).toBeGreaterThan(leftAtStart + 100)

    pointer(trigger, 'pointerleave')
    await settle(root)
    expect(isOpen(popup)).toBe(false)

    // Keyboard focus anchors to the trigger center rather than the stale pointer position.
    trigger.focus()
    await settle(root)
    expect(isOpen(popup)).toBe(true)
    let triggerCenter = rect.left + rect.width / 2
    let popupRect = popup.getBoundingClientRect()
    let popupCenter = popupRect.left + popupRect.width / 2
    expect(Math.abs(popupCenter - triggerCenter)).toBeLessThan(2)
  })
})
