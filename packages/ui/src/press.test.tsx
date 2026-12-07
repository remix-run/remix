import { expect } from '@remix-run/assert'
import { afterEach, describe, it } from '@remix-run/test'

import { createRoot, css, on, type Handle, type Props, type RemixNode } from '@remix-run/component'

import { fastClick } from './fast-click.ts'
import { onPressStart, onLongPress, onPressEnd } from './press.ts'
import { mouseClick, pointer } from './test/pointer.ts'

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

function key(
  target: Element,
  type: 'keydown' | 'keyup',
  key: string,
  init: KeyboardEventInit = {},
) {
  let event = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

// Renders a host that records its lifecycle and its clicks into one ordered list.
function renderLifecycle(
  {
    long = false,
    duration = 500,
    early = true,
    start = true,
  }: { long?: boolean; duration?: number; early?: boolean; start?: boolean } = {},
  { tag = 'button', ...props }: Props<'button'> & { tag?: 'button' | 'div' } = {},
) {
  let log: string[] = []
  let ends: Array<{ cancelled: boolean; clientX: number; clientY: number; pointerType: string }> =
    []
  let starts: Array<{ clientX: number; clientY: number; pointerType: string }> = []
  let Host = tag as 'button'
  let container = renderApp(
    <Host
      type="button"
      mix={[
        start &&
          onPressStart((info) => {
            log.push('start')
            starts.push(info)
          }),
        onPressEnd((info) => {
          log.push(info.cancelled ? 'cancel' : 'end')
          ends.push(info)
        }),
        long && onLongPress(() => log.push('long'), duration),
        early && !long && fastClick(),
        on<HTMLElement, 'click'>('click', () => {
          log.push('click')
        }),
      ]}
      {...props}
    >
      Press
    </Host>,
  )
  return { host: container.firstElementChild as HTMLElement, log, starts, ends }
}

describe('press lifecycle callbacks', () => {
  it('reports pointer presses with their coordinates and type', () => {
    let { host, log, starts, ends } = renderLifecycle()

    pointer(host, 'pointerdown', { clientX: 11, clientY: 22 })
    pointer(host, 'pointerup', { clientX: 33, clientY: 44 })

    expect(starts).toEqual([{ clientX: 11, clientY: 22, pointerType: 'mouse' }])
    expect(ends).toEqual([{ clientX: 33, clientY: 44, pointerType: 'mouse', cancelled: false }])
    // The lifecycle starts before the early activation it accompanies.
    expect(log).toEqual(['start', 'click', 'end'])
  })

  it('treats a release over a descendant of the host as inside', () => {
    let { host, ends } = renderLifecycle()
    let child = host.appendChild(document.createElement('span'))

    pointer(host, 'pointerdown')
    pointer(child, 'pointerup')
    expect(ends.map((end) => end.cancelled)).toEqual([false])
  })

  it('reports touch and pen presses without activating early', () => {
    for (let pointerType of ['touch', 'pen']) {
      let { host, log, starts } = renderLifecycle()

      pointer(host, 'pointerdown', { pointerType })
      pointer(host, 'pointerup', { pointerType })
      expect(log).toEqual(['start', 'end'])
      expect(starts[0].pointerType).toBe(pointerType)

      host.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(log).toEqual(['start', 'end', 'click'])
    }
  })

  it('reports Enter and Space presses at the center of the host', () => {
    for (let name of ['Enter', ' ']) {
      let { host, log, starts, ends } = renderLifecycle({}, { style: 'width: 40px; height: 20px' })
      let rect = host.getBoundingClientRect()
      let center = { clientX: rect.left + 20, clientY: rect.top + 10, pointerType: 'keyboard' }

      key(host, 'keydown', name)
      key(host, 'keyup', name)

      expect(log).toEqual(['start', 'end'])
      expect(starts).toEqual([center])
      expect(ends).toEqual([{ ...center, cancelled: false }])
    }
  })

  it('reports presses without fastClick() while leaving activation on the click', () => {
    let { host, log } = renderLifecycle({ early: false })

    pointer(host, 'pointerdown')
    expect(log).toEqual(['start'])
    pointer(host, 'pointerup')
    host.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(log).toEqual(['start', 'end', 'click'])
  })

  it('reports presses on hosts that never activate, such as a div', () => {
    let { host, log } = renderLifecycle({}, { tag: 'div', tabIndex: 0 })

    pointer(host, 'pointerdown')
    pointer(host, 'pointerup')
    key(host, 'keydown', 'Enter')
    key(host, 'keyup', 'Enter')
    expect(log.filter((entry) => entry !== 'click')).toEqual(['start', 'end', 'start', 'end'])
  })

  it('activates with only onPressEnd or with no press callbacks', () => {
    let log: string[] = []
    let ended = renderLifecycle({ start: false })
    pointer(ended.host, 'pointerdown')
    pointer(ended.host, 'pointerup')
    expect(ended.log).toEqual(['click', 'end'])

    let bare = renderApp(<button type="button" mix={fastClick()} />)
      .firstElementChild as HTMLElement
    bare.addEventListener('click', () => log.push('click'))
    pointer(bare, 'pointerdown')
    pointer(bare, 'pointerup')
    key(bare, 'keydown', ' ')
    expect(key(bare, 'keydown', ' ').defaultPrevented).toBe(false)
    expect(log).toEqual(['click'])
  })

  it('calls the updated onPressStart callback after rendering again', () => {
    let log: string[] = []
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    let render = (name: string) => {
      root.render(<button type="button" mix={[fastClick(), onPressStart(() => log.push(name))]} />)
      root.flush()
    }

    render('first')
    render('second')
    pointer(container.querySelector('button') as HTMLButtonElement, 'pointerdown')
    expect(log).toEqual(['second'])
    roots.push(root)
  })

  it('does not dispatch a click for synthetic Enter key events', () => {
    let { host, log } = renderLifecycle()
    // Dispatched events have no default action, so activation is the browser's, not the mixin's.
    key(host, 'keydown', 'Enter')
    key(host, 'keyup', 'Enter')
    expect(log).toEqual(['start', 'end'])
  })

  it('keeps Space from scrolling unless the host activates on it natively', () => {
    let div = renderLifecycle({}, { tag: 'div', tabIndex: 0 })
    expect(key(div.host, 'keydown', ' ').defaultPrevented).toBe(true)
    key(div.host, 'keyup', ' ')
    expect(key(div.host, 'keydown', 'Enter').defaultPrevented).toBe(false)
    key(div.host, 'keyup', 'Enter')

    let button = renderLifecycle()
    expect(key(button.host, 'keydown', ' ').defaultPrevented).toBe(false)
  })

  it('reports one start and end for an Enter press despite unrelated or repeated key events', () => {
    let { host, log } = renderLifecycle()
    let child = host.appendChild(document.createElement('span'))

    key(host, 'keyup', 'Enter')
    key(host, 'keydown', 'a')
    key(child, 'keydown', 'Enter')
    key(host, 'keydown', 'Enter', { repeat: true })
    expect(log).toEqual([])

    key(host, 'keydown', 'Enter')
    key(host, 'keydown', 'Enter')
    key(host, 'keyup', 'Space')
    key(host, 'keyup', 'a')
    expect(log).toEqual(['start'])

    key(host, 'keyup', 'Enter')
    key(host, 'keyup', 'Enter')
    expect(log).toEqual(['start', 'end'])
  })

  it('ignores non-primary pointers, other buttons, modifier presses, and disabled hosts', () => {
    let { host, log } = renderLifecycle()

    for (let init of [
      { isPrimary: false },
      { button: 1 },
      { button: 2 },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { metaKey: true },
    ]) {
      pointer(host, 'pointerdown', init)
      pointer(host, 'pointerup')
    }
    expect(log).toEqual([])

    for (let props of [{ disabled: true }, { 'aria-disabled': 'true' as const }]) {
      let disabled = renderLifecycle({}, props)
      pointer(disabled.host, 'pointerdown')
      key(disabled.host, 'keydown', 'Enter')
      expect(disabled.log).toEqual([])
    }
  })

  it('does not call press callbacks for Enter or Space held with modifier keys', async (t) => {
    let timers = t.useFakeTimers()
    let { host, log } = renderLifecycle({ long: true })
    for (let modifier of ['ctrlKey', 'shiftKey', 'altKey', 'metaKey']) {
      expect(key(host, 'keydown', 'Enter', { [modifier]: true }).defaultPrevented).toBe(false)
      await timers.advanceAsync(500)
      key(host, 'keyup', 'Enter', { [modifier]: true })
      expect(key(host, 'keydown', ' ', { [modifier]: true }).defaultPrevented).toBe(false)
      await timers.advanceAsync(500)
      key(host, 'keyup', ' ', { [modifier]: true })
    }
    expect(log).toEqual([])
  })

  it('cancels a press released outside the host', () => {
    let { host, log } = renderLifecycle()

    pointer(host, 'pointerdown')
    pointer(document.body, 'pointerup')
    expect(log).toEqual(['start', 'click', 'cancel'])

    // The press is over: a later release elsewhere reports nothing.
    pointer(document.body, 'pointerup')
    expect(log).toEqual(['start', 'click', 'cancel'])
  })

  it('cancels on pointercancel, such as a scroll', () => {
    let { host, log } = renderLifecycle()

    pointer(host, 'pointerdown', { pointerType: 'touch' })
    pointer(host, 'pointercancel', { pointerType: 'touch' })
    expect(log).toEqual(['start', 'cancel'])
  })

  it('cancels a keyboard press on Escape and ignores the keyup', () => {
    let { host, log } = renderLifecycle()

    key(host, 'keydown', 'Enter')
    key(host, 'keydown', 'Escape')
    key(host, 'keyup', 'Enter')
    expect(log).toEqual(['start', 'cancel'])

    // The next press is unaffected.
    key(host, 'keydown', 'Enter')
    key(host, 'keyup', 'Enter')
    expect(log).toEqual(['start', 'cancel', 'start', 'end'])
  })

  it('cancels a pointer press on Escape and cancels the click that trails the release', () => {
    let { host, log } = renderLifecycle({}, {})

    pointer(host, 'pointerdown', { pointerType: 'touch' })
    key(document.body, 'keydown', 'Escape')
    pointer(host, 'pointerup', { pointerType: 'touch' })
    host.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(log).toEqual(['start', 'cancel'])
  })

  it('cancels a keyboard press when the host loses focus', () => {
    let { host, log } = renderLifecycle()

    host.focus()
    key(host, 'keydown', 'Enter')
    host.blur()
    key(host, 'keyup', 'Enter')
    expect(log).toEqual(['start', 'cancel'])
  })

  it('cancels a held mouse press when its host loses focus', async (t) => {
    let timers = t.useFakeTimers()
    let { host, log } = renderLifecycle({ long: true })
    host.focus()
    pointer(host, 'pointerdown')
    host.blur()
    expect(log).toEqual(['start', 'cancel'])
    await timers.advanceAsync(500)
    pointer(host, 'pointerup')
    host.click()
    expect(log).toEqual(['start', 'cancel'])
  })

  it('cancels keyboard holds when the browser window loses focus', async (t) => {
    let timers = t.useFakeTimers()
    let { host, log } = renderLifecycle({ long: true })
    host.focus()
    key(host, 'keydown', 'Enter')
    window.dispatchEvent(new Event('blur'))
    expect(log).toEqual(['start', 'cancel'])
    await timers.advanceAsync(500)
    key(host, 'keyup', 'Enter')
    expect(log).toEqual(['start', 'cancel'])
    key(host, 'keydown', ' ')
    window.dispatchEvent(new Event('blur'))
    await timers.advanceAsync(500)
    key(host, 'keyup', ' ')
    expect(log).toEqual(['start', 'cancel', 'start', 'cancel'])
  })

  it('calls onLongPress after the configured duration and prevents activation on release', async (t) => {
    let timers = t.useFakeTimers()
    let { host, log, ends } = renderLifecycle({ long: true, duration: 20 })

    pointer(host, 'pointerdown')
    // A host that can be long pressed activates on release, so the press can still be consumed.
    expect(log).toEqual(['start'])
    await timers.advanceAsync(60)
    expect(log).toEqual(['start', 'long'])

    pointer(host, 'pointerup')
    host.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(log).toEqual(['start', 'long', 'cancel'])
    expect(ends[0].cancelled).toBe(true)

    // The consumed press is over: the next click is handled.
    await timers.advanceAsync(0)
    host.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(log).toEqual(['start', 'long', 'cancel', 'click'])
  })

  it('activates on click when released before the configured duration', async (t) => {
    let timers = t.useFakeTimers()
    let { host, log } = renderLifecycle({ long: true, duration: 20 })

    mouseClick(host)
    expect(log).toEqual(['start', 'end', 'click'])

    await timers.advanceAsync(60)
    expect(log).toEqual(['start', 'end', 'click'])
  })

  it('defaults the long press duration to 500ms', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = renderApp(<button mix={onLongPress(() => log.push('long'))}>Hold</button>)
    let host = container.querySelector('button')
    if (!host) throw new Error('Missing button')

    pointer(host, 'pointerdown')
    await timers.advanceAsync(499)
    expect(log).toEqual([])
    await timers.advanceAsync(1)
    expect(log).toEqual(['long'])
    pointer(host, 'pointerup')
  })

  it('calls onLongPress for a held Space key and prevents the release click', async (t) => {
    let timers = t.useFakeTimers()
    let { host, log } = renderLifecycle({ long: true, duration: 20 })

    key(host, 'keydown', ' ')
    await timers.advanceAsync(60)
    key(host, 'keyup', ' ')
    host.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(log).toEqual(['start', 'long', 'cancel'])
  })

  it('waits for Enter release to click a button with onLongPress', () => {
    let { host, log } = renderLifecycle({ long: true })

    expect(key(host, 'keydown', 'Enter').defaultPrevented).toBe(true)
    expect(log).toEqual(['start'])
    // Auto-repeat would click the host again.
    expect(key(host, 'keydown', 'Enter', { repeat: true }).defaultPrevented).toBe(true)
    expect(log).toEqual(['start'])
    key(host, 'keyup', 'Enter')
    expect(log).toEqual(['start', 'end', 'click'])
  })

  it('dispatches an untrusted click with keyboard coordinates when Enter is released', () => {
    let { host } = renderLifecycle({ long: true })
    let clicks: MouseEvent[] = []
    host.addEventListener('click', (event) => clicks.push(event))

    key(host, 'keydown', 'Enter')
    key(host, 'keyup', 'Enter')

    expect(clicks.length).toBe(1)
    expect(clicks[0].detail).toBe(0)
    expect(clicks[0].clientX).toBe(0)
    expect(clicks[0].isTrusted).toBe(false)
  })

  it('does not activate a long Enter press', async (t) => {
    let timers = t.useFakeTimers()
    let { host, log } = renderLifecycle({ long: true, duration: 20 })

    key(host, 'keydown', 'Enter')
    await timers.advanceAsync(60)
    key(host, 'keydown', 'Enter', { repeat: true })
    key(host, 'keyup', 'Enter')
    expect(log).toEqual(['start', 'long', 'cancel'])
  })

  it('does not activate an Enter press that Escape or blur cancelled', () => {
    let escaped = renderLifecycle({ long: true })
    key(escaped.host, 'keydown', 'Enter')
    key(escaped.host, 'keydown', 'Escape')
    expect(key(escaped.host, 'keydown', 'Enter', { repeat: true }).defaultPrevented).toBe(true)
    key(escaped.host, 'keyup', 'Enter')
    expect(escaped.log).toEqual(['start', 'cancel'])

    let blurred = renderLifecycle({ long: true })
    key(blurred.host, 'keydown', 'Enter')
    blurred.host.dispatchEvent(new FocusEvent('blur'))
    key(blurred.host, 'keyup', 'Enter')
    expect(blurred.log).toEqual(['start', 'cancel'])
  })

  it('does not activate an Enter press on a host that became disabled', () => {
    let { host, log } = renderLifecycle({ long: true })

    key(host, 'keydown', 'Enter')
    host.setAttribute('aria-disabled', 'true')
    key(host, 'keyup', 'Enter')
    expect(log).toEqual(['start', 'end'])
  })

  it('submits a form once, from the pressed submit button, on Enter release', () => {
    let submitters: Array<HTMLElement | null> = []
    let container = renderApp(
      <form
        mix={on('submit', (event) => {
          event.preventDefault()
          submitters.push((event as SubmitEvent).submitter)
        })}
      >
        <button type="submit" id="first">
          First
        </button>
        <button type="submit" id="second" mix={onLongPress(() => {})}>
          Second
        </button>
        <input type="submit" id="third" mix={onLongPress(() => {})} />
      </form>,
    )
    let second = container.querySelector('#second') as HTMLElement
    let third = container.querySelector('#third') as HTMLElement

    key(second, 'keydown', 'Enter')
    key(second, 'keydown', 'Enter', { repeat: true })
    expect(submitters).toEqual([])
    key(second, 'keyup', 'Enter')
    key(third, 'keydown', 'Enter')
    key(third, 'keyup', 'Enter')
    expect(submitters.map((submitter) => submitter?.id)).toEqual(['second', 'third'])
  })

  it('does not prevent Enter without onLongPress, with modifiers, or on controls Enter does not click', () => {
    let plain = renderLifecycle()
    expect(key(plain.host, 'keydown', 'Enter').defaultPrevented).toBe(false)

    let modified = renderLifecycle({ long: true })
    for (let modifier of ['ctrlKey', 'shiftKey', 'altKey', 'metaKey']) {
      expect(key(modified.host, 'keydown', 'Enter', { [modifier]: true }).defaultPrevented).toBe(
        false,
      )
      key(modified.host, 'keyup', 'Enter')
    }
    expect(modified.log).not.toContain('click')

    let container = renderApp(
      <div>
        <input type="checkbox" id="check" mix={onLongPress(() => {})} />
        <div tabIndex={0} id="div" mix={onLongPress(() => {})} />
        <input type="text" id="text" mix={onLongPress(() => {})} />
      </div>,
    )
    for (let id of ['check', 'div', 'text']) {
      let host = container.querySelector(`#${id}`) as HTMLElement
      expect(key(host, 'keydown', 'Enter').defaultPrevented).toBe(false)
      key(host, 'keyup', 'Enter')
    }
    expect((container.querySelector('#check') as HTMLInputElement).checked).toBe(false)
  })

  it('does not defer Enter from inside the host or for disabled hosts', () => {
    let nested = renderApp(
      <div>
        <button type="button" mix={onLongPress(() => {})}>
          <input type="text" id="inner" />
        </button>
        <button type="button" id="off" disabled mix={onLongPress(() => {})} />
      </div>,
    )
    for (let id of ['inner', 'off']) {
      let target = nested.querySelector(`#${id}`) as HTMLElement
      expect(key(target, 'keydown', 'Enter').defaultPrevented).toBe(false)
      expect(key(target, 'keydown', 'Enter', { repeat: true }).defaultPrevented).toBe(false)
    }
  })

  it('does not prevent Space or suppress clicks without a preceding key press', () => {
    let { host, log } = renderLifecycle({ long: true })

    expect(key(host, 'keydown', ' ').defaultPrevented).toBe(false)
    key(host, 'keyup', ' ')
    expect(log).toEqual(['start', 'end'])
    // Without a key press before it, a click is activation as ever.
    host.click()
    expect(log).toEqual(['start', 'end', 'click'])
  })

  it('cancels the press, and its long press, when the pointer leaves the host', async (t) => {
    let timers = t.useFakeTimers()
    let { host, log } = renderLifecycle({ long: true, duration: 20 })

    pointer(host, 'pointerdown')
    host.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }))
    expect(log).toEqual(['start', 'cancel'])
    await timers.advanceAsync(60)
    pointer(host, 'pointerup')
    host.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(log).toEqual(['start', 'cancel'])
  })

  it('stops the long press timer when the press ends or is cancelled', async (t) => {
    let timers = t.useFakeTimers()
    let { host, log } = renderLifecycle({ long: true, duration: 20 })

    pointer(host, 'pointerdown')
    pointer(host, 'pointerup')
    key(host, 'keydown', 'Enter')
    key(host, 'keydown', 'Escape')
    key(host, 'keyup', 'Enter')
    await timers.advanceAsync(60)
    expect(log).toEqual(['start', 'end', 'start', 'cancel'])
  })

  it('ignores another pointer releasing or cancelling while the primary touch is held', async (t) => {
    let timers = t.useFakeTimers()
    let { host, log } = renderLifecycle({ long: true, duration: 500 })

    pointer(host, 'pointerdown', { pointerType: 'touch', pointerId: 1 })
    pointer(host, 'pointerdown', { pointerType: 'touch', pointerId: 2, isPrimary: false })
    pointer(host, 'pointerup', { pointerType: 'touch', pointerId: 2, isPrimary: false })
    pointer(host, 'pointercancel', { pointerType: 'touch', pointerId: 2, isPrimary: false })
    expect(log).toEqual(['start'])
    await timers.advanceAsync(500)
    expect(log).toEqual(['start', 'long'])
    pointer(host, 'pointerup', { pointerType: 'touch', pointerId: 1 })
    expect(log).toEqual(['start', 'long', 'cancel'])
  })

  it('calls onPressEnd and prevents onLongPress when the button is removed', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    root.render(
      <button
        type="button"
        mix={[
          onPressStart(() => log.push('start')),
          onPressEnd(() => log.push('end')),
          onLongPress(() => log.push('long'), 20),
        ]}
      />,
    )
    root.flush()
    let host = container.querySelector('button') as HTMLButtonElement

    pointer(host, 'pointerdown')
    root.render(null)
    root.flush()
    await timers.advanceAsync(60)
    pointer(document.body, 'pointerup')
    key(document.body, 'keydown', 'Escape')
    expect(log).toEqual(['start', 'end'])
  })

  it('calls onPressEnd with cancelled: true when the button is removed during a press', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    root.render(
      <button
        mix={[
          onPressStart(() => {
            log.push('start')
          }),
          onPressEnd(({ cancelled }) => {
            log.push(cancelled ? 'cancel' : 'end')
          }),
          onLongPress(() => {
            log.push('long')
          }),
        ]}
      />,
    )
    root.flush()
    let host = container.querySelector('button')
    if (!host) throw new Error('Missing host')
    pointer(host, 'pointerdown')
    root.render(null)
    root.flush()
    expect(log).toEqual(['start', 'cancel'])
    await timers.advanceAsync(500)
    pointer(document.body, 'pointerup')
    expect(log).toEqual(['start', 'cancel'])
  })
})

describe('independent press mixins', () => {
  it('finishes a hold when its start handler removes itself before the other mixins', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let updated: Promise<AbortSignal> | undefined
    function Button(handle: Handle) {
      let includeStart = true
      return () => (
        <button
          mix={[
            includeStart &&
              onPressStart(() => {
                log.push('start')
                includeStart = false
                updated = handle.update()
              }),
            onLongPress(() => log.push('long'), 20),
            onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
            on('click', () => {
              log.push('click')
            }),
          ]}
        />
      )
    }
    let container = renderApp(<Button />)
    let host = container.querySelector('button') as HTMLButtonElement

    pointer(host, 'pointerdown')
    await updated
    expect(log).toEqual(['start'])
    await timers.advanceAsync(20)
    pointer(host, 'pointerup')
    host.click()
    expect(log).toEqual(['start', 'long', 'cancel'])

    pointer(host, 'pointerdown')
    await timers.advanceAsync(20)
    pointer(host, 'pointerup')
    host.click()
    expect(log).toEqual(['start', 'long', 'cancel', 'long', 'cancel'])
  })

  it('keeps the original hold deadline and callback when preceding mixins change', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    function render(start: boolean, name: string, duration: number) {
      root.render(
        <button
          mix={[
            start && onPressStart(() => log.push('start')),
            onLongPress(() => log.push(name), duration),
            onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
          ]}
        />,
      )
      root.flush()
    }
    render(true, 'original', 40)
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    await timers.advanceAsync(20)
    render(false, 'updated', 100)
    await timers.advanceAsync(20)
    expect(log).toEqual(['start', 'original'])
    pointer(host, 'pointerup')
    expect(log).toEqual(['start', 'original', 'cancel'])

    pointer(host, 'pointerdown')
    await timers.advanceAsync(100)
    pointer(host, 'pointerup')
    expect(log).toEqual(['start', 'original', 'cancel', 'updated', 'cancel'])
  })

  it('cancels a removed end handler while a following long press continues', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    function render(end: boolean) {
      root.render(
        <button
          mix={[
            end && onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
            onLongPress(() => log.push('long'), 20),
          ]}
        />,
      )
      root.flush()
    }
    render(true)
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    render(false)
    expect(log).toEqual(['cancel'])
    await timers.advanceAsync(20)
    pointer(host, 'pointerup')
    expect(log).toEqual(['cancel', 'long'])
  })

  it('does not give a newly added end handler the end of an earlier press', () => {
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    function render(end: boolean) {
      root.render(
        <button
          mix={[onPressStart(() => log.push('start')), end && onPressEnd(() => log.push('end'))]}
        />,
      )
      root.flush()
    }
    render(false)
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    render(true)
    pointer(host, 'pointerup')
    expect(log).toEqual(['start'])
    pointer(host, 'pointerdown')
    pointer(host, 'pointerup')
    expect(log).toEqual(['start', 'start', 'end'])
  })

  it('keeps an Enter hold running when a preceding mixin is removed', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    function render(start: boolean) {
      root.render(
        <button
          mix={[
            start && onPressStart(() => log.push('start')),
            onLongPress(() => log.push('long'), 20),
            onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
            on('click', () => {
              log.push('click')
            }),
          ]}
        />,
      )
      root.flush()
    }
    render(true)
    let host = container.querySelector('button') as HTMLButtonElement
    host.focus()
    expect(key(host, 'keydown', 'Enter').defaultPrevented).toBe(true)
    render(false)
    await timers.advanceAsync(20)
    key(host, 'keyup', 'Enter')
    expect(log).toEqual(['start', 'long', 'cancel'])
  })

  it('still blocks the trailing click after the early-click mixin moves', () => {
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    function render(start: boolean) {
      root.render(
        <button
          mix={[
            start && onPressStart(() => log.push('start')),
            fastClick(),
            onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
            on('click', () => {
              log.push('click')
            }),
          ]}
        />,
      )
      root.flush()
    }
    render(true)
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    render(false)
    pointer(host, 'pointerup')
    host.click()
    expect(log).toEqual(['start', 'click', 'end'])
    mouseClick(host)
    expect(log).toEqual(['start', 'click', 'end', 'click', 'end'])
  })

  it('preserves two hold deadlines when an unrelated preceding mixin is removed', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    function render(extra: boolean) {
      root.render(
        <button
          mix={[
            extra && on('pointermove', () => {}),
            onLongPress(() => log.push('first'), 20),
            onLongPress(() => log.push('second'), 40),
            onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
          ]}
        />,
      )
      root.flush()
    }
    render(true)
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    render(false)
    await timers.advanceAsync(20)
    expect(log).toEqual(['first'])
    await timers.advanceAsync(20)
    pointer(host, 'pointerup')
    expect(log).toEqual(['first', 'second', 'cancel'])
  })

  it('keeps the remaining hold after another hold is removed and the mixins move again', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    function render(start: boolean, second: boolean) {
      root.render(
        <button
          mix={[
            start && onPressStart(() => log.push('start')),
            onLongPress(() => log.push('first'), 40),
            second && onLongPress(() => log.push('second'), 60),
            onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
          ]}
        />,
      )
      root.flush()
    }
    render(true, true)
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    render(true, false)
    render(false, false)
    await timers.advanceAsync(60)
    pointer(host, 'pointerup')
    expect(log).toEqual(['start', 'first', 'cancel'])
  })

  it('keeps the first captured hold callback when two long-press mixins become one', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    function render(first: boolean) {
      root.render(
        <button
          mix={[
            first && onLongPress(() => log.push('first'), 20),
            onLongPress(() => log.push('second'), 40),
          ]}
        />,
      )
      root.flush()
    }
    render(true)
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    render(false)
    await timers.advanceAsync(40)
    pointer(host, 'pointerup')
    expect(log).toEqual(['first'])
    pointer(host, 'pointerdown')
    await timers.advanceAsync(40)
    pointer(host, 'pointerup')
    expect(log).toEqual(['first', 'second'])
  })

  it('cancels once when all press mixins are removed and starts fresh when they return', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    function render(enabled: boolean) {
      root.render(
        <button
          mix={[
            enabled && onLongPress(() => log.push('long'), 20),
            enabled && onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
            on('click', () => {
              log.push('click')
            }),
          ]}
        />,
      )
      root.flush()
    }
    render(true)
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    render(false)
    expect(log).toEqual(['cancel'])
    await timers.advanceAsync(20)
    pointer(host, 'pointerup')
    host.click()
    expect(log).toEqual(['cancel', 'click'])
    render(true)
    pointer(host, 'pointerdown')
    await timers.advanceAsync(20)
    pointer(host, 'pointerup')
    host.click()
    expect(log).toEqual(['cancel', 'click', 'long', 'cancel'])
  })

  it('reports start before the early click when fastClick() follows the feedback mixins', () => {
    let log: string[] = []
    let container = renderApp(
      <button
        mix={[
          onPressEnd(() => log.push('end')),
          onPressStart(() => log.push('start')),
          fastClick(),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    pointer(host, 'pointerup')
    expect(log).toEqual(['start', 'click', 'end'])
  })

  it('reports an end without a start mixin and leaves clicks on release', () => {
    let log: string[] = []
    let container = renderApp(
      <button
        mix={[
          onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    expect(log).toEqual([])
    pointer(host, 'pointerup')
    host.click()
    expect(log).toEqual(['end', 'click'])
  })

  it('notifies multiple start and end mixins once each', () => {
    let log: string[] = []
    let container = renderApp(
      <button
        mix={[
          onPressStart(() => log.push('start one')),
          onPressStart(() => log.push('start two')),
          onPressEnd(() => log.push('end one')),
          onPressEnd(() => log.push('end two')),
        ]}
      />,
    )
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    pointer(host, 'pointerup')
    expect(log).toEqual(['start one', 'start two', 'end one', 'end two'])
  })

  it('cancels feedback once when its end mixin is removed during a hold', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    function render(feedback: boolean) {
      root.render(
        <button
          mix={[
            onLongPress(() => log.push('long'), 20),
            feedback && onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
          ]}
        />,
      )
      root.flush()
    }
    render(true)
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    render(false)
    expect(log).toEqual(['cancel'])
    await timers.advanceAsync(20)
    pointer(host, 'pointerup')
    expect(log).toEqual(['cancel', 'long'])
  })

  it('stops a removed long-press handler from consuming the release', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    function render(hold: boolean) {
      root.render(
        <button
          mix={[
            onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
            hold && onLongPress(() => log.push('long'), 20),
            on('click', () => {
              log.push('click')
            }),
          ]}
        />,
      )
      root.flush()
    }
    render(true)
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    render(false)
    await timers.advanceAsync(20)
    pointer(host, 'pointerup')
    host.click()
    expect(log).toEqual(['end', 'click'])
  })

  it('keeps the end callback that observed the start until the next press', () => {
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    function render(name: string) {
      root.render(<button mix={onPressEnd(() => log.push(name))} />)
      root.flush()
    }
    render('first')
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    render('second')
    pointer(host, 'pointerup')
    pointer(host, 'pointerdown')
    pointer(host, 'pointerup')
    expect(log).toEqual(['first', 'second'])
  })

  it('allows two long-press handlers to use different durations', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let container = renderApp(
      <button
        mix={[
          onLongPress(() => log.push('first'), 20),
          onLongPress(() => log.push('second'), 40),
          onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    expect(log).toEqual([])
    await timers.advanceAsync(20)
    expect(log).toEqual(['first'])
    await timers.advanceAsync(20)
    pointer(host, 'pointerup')
    host.click()
    expect(log).toEqual(['first', 'second', 'cancel'])
  })

  it('does not click a host removed by its start handler', () => {
    let log: string[] = []
    let container = renderApp(<div />)
    let root = roots[0]
    root.render(
      <button
        mix={[
          onPressStart(() => {
            log.push('start')
            root.render(null)
            root.flush()
          }),
          onPressEnd(({ cancelled }) => log.push(cancelled ? 'cancel' : 'end')),
          fastClick(),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    root.flush()
    let host = container.querySelector('button') as HTMLButtonElement
    pointer(host, 'pointerdown')
    expect(log).toEqual(['start', 'cancel'])
  })
})

describe('Press styling', () => {
  it('preserves inherited text selection and cursor styles for every press mixin', () => {
    let container = renderApp(
      <div mix={css({ cursor: 'crosshair', userSelect: 'text', webkitUserSelect: 'text' })}>
        <div id="feedback" mix={[onPressStart(() => {}), onPressEnd(() => {})]}>
          Feedback
        </div>
        <div id="long" mix={onLongPress(() => {})}>
          Hold
          <input />
          <textarea />
          <span contenteditable>Editable</span>
        </div>
      </div>,
    )
    let feedback = container.querySelector('#feedback') as HTMLElement
    let hold = container.querySelector('#long') as HTMLElement
    expect(getComputedStyle(feedback).cursor).toBe('crosshair')
    expect(getComputedStyle(feedback).userSelect).not.toBe('none')
    expect(getComputedStyle(hold).cursor).toBe('crosshair')
    expect(getComputedStyle(hold).userSelect).not.toBe('none')
    for (let field of hold.querySelectorAll('input, textarea, [contenteditable]')) {
      expect(getComputedStyle(field).userSelect).not.toBe('none')
    }
  })
})
