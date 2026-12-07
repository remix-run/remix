import { expect } from '@remix-run/assert'
import { afterEach, describe, it } from '@remix-run/test'

import { createRoot, css, on, type Handle, type Props, type RemixNode } from '@remix-run/component'

import * as listbox from './listbox.ts'
import { fastClick } from './fast-click.ts'
import { press, longPress, onPressStart, onLongPress, onPressEnd } from './press.ts'
import * as tabs from './tabs.ts'
import { toggle } from './toggle.ts'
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

function renderFastClick(handler: (event: MouseEvent) => void, props: Props<'button'> = {}) {
  let container = renderApp(
    <button
      type="button"
      mix={[fastClick(), on<HTMLElement, 'click'>('click', handler)]}
      {...props}
    >
      Press
    </button>,
  )
  return container.querySelector('button') as HTMLButtonElement
}

function record(container: HTMLElement) {
  let events: string[] = []
  for (let type of ['click', 'input', 'change', 'submit', 'reset']) {
    container.addEventListener(type, (event) => {
      if (type === 'submit') event.preventDefault()
      events.push(`${type}:${(event.target as HTMLElement).tagName.toLowerCase()}`)
    })
  }
  return events
}

afterEach(() => {
  for (let root of roots) {
    root.render(null)
    root.flush()
  }

  roots = []
  document.body.innerHTML = ''
})

describe('fastClick (native controls)', () => {
  it('toggles a native checkbox once on press, with native events', () => {
    let container = renderApp(<input type="checkbox" mix={fastClick()} />)
    let events = record(container)
    let input = container.querySelector('input') as HTMLInputElement

    pointer(input, 'pointerdown')
    expect(input.checked).toBe(true)
    expect(events).toEqual(['click:input', 'input:input', 'change:input'])

    pointer(input, 'pointerup')
    input.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    expect(input.checked).toBe(true)
    expect(events).toEqual(['click:input', 'input:input', 'change:input'])
  })

  it('checks a native radio once on press', () => {
    let container = renderApp(
      <form>
        <input type="radio" name="size" value="s" defaultChecked />
        <input type="radio" name="size" value="m" mix={fastClick()} />
      </form>,
    )
    let events = record(container)
    let [small, medium] = Array.from(container.querySelectorAll('input'))

    mouseClick(medium)

    expect(small.checked).toBe(false)
    expect(medium.checked).toBe(true)
    expect(events).toEqual(['click:input', 'input:input', 'change:input'])
  })

  it('forwards a press on a label to its checkbox once', () => {
    let container = renderApp(
      <div>
        <label mix={fastClick()}>
          <input type="checkbox" />
          <span>Wrapped</span>
        </label>
        <input id="for-target" type="checkbox" />
        <label for="for-target" mix={fastClick()}>
          For
        </label>
      </div>,
    )
    let events = record(container)
    let [wrapped, byFor] = Array.from(container.querySelectorAll<HTMLInputElement>('input'))

    mouseClick(container.querySelector('span') as HTMLElement)
    expect(wrapped.checked).toBe(true)

    mouseClick(container.querySelector('label[for]') as HTMLElement)
    expect(byFor.checked).toBe(true)

    expect(events.filter((event) => event === 'change:input')).toHaveLength(2)
  })

  it('checks the checkbox once when both it and its label use fastClick()', () => {
    let container = renderApp(
      <div>
        <label for="composed" mix={fastClick()}>
          Label
        </label>
        <input id="composed" type="checkbox" mix={fastClick()} />
      </div>,
    )
    let label = container.querySelector('label') as HTMLElement
    let input = container.querySelector('input') as HTMLInputElement

    pointer(label, 'pointerdown')
    expect(input.checked).toBe(true)

    pointer(label, 'pointerup')
    label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(input.checked).toBe(true)
  })

  it('submits and resets a form once, on press', () => {
    let container = renderApp(
      <form>
        <input name="q" defaultValue="a" />
        <button type="submit" mix={fastClick()}>
          Submit
        </button>
        <button type="reset" mix={fastClick()}>
          Reset
        </button>
      </form>,
    )
    let events = record(container)
    let input = container.querySelector('input') as HTMLInputElement
    let [submit, reset] = Array.from(container.querySelectorAll('button'))

    input.value = 'b'
    pointer(submit, 'pointerdown')
    expect(events).toContain('submit:form')
    pointer(submit, 'pointerup')
    mouseClick(submit)
    mouseClick(reset)

    expect(events.filter((event) => event === 'submit:form')).toHaveLength(2)
    expect(events.filter((event) => event === 'reset:form')).toHaveLength(1)
    expect(input.value).toBe('a')
  })

  it('does not activate disabled or aria-disabled hosts', () => {
    let container = renderApp(
      <div>
        <input type="checkbox" disabled mix={fastClick()} />
        <input type="checkbox" aria-disabled="true" mix={fastClick()} />
      </div>,
    )
    let events = record(container)

    for (let input of container.querySelectorAll('input')) {
      pointer(input, 'pointerdown')
    }

    expect(events).toEqual([])
  })

  it('leaves non-mouse, secondary-button and modifier presses to the native click', () => {
    let container = renderApp(<input type="checkbox" mix={fastClick()} />)
    let input = container.querySelector('input') as HTMLInputElement

    pointer(input, 'pointerdown', { pointerType: 'touch' })
    pointer(input, 'pointerdown', { pointerType: 'pen' })
    pointer(input, 'pointerdown', { button: 2, buttons: 2 })
    pointer(input, 'pointerdown', { shiftKey: true })
    expect(input.checked).toBe(false)

    input.click()
    expect(input.checked).toBe(true)
  })

  it('calls the click handler when clicked without a preceding pointer press', () => {
    let calls = 0
    let container = renderApp(
      <button
        type="button"
        mix={[
          fastClick(),
          on('click', () => {
            calls++
          }),
        ]}
      >
        Go
      </button>,
    )

    ;(container.querySelector('button') as HTMLButtonElement).click()

    expect(calls).toBe(1)
  })
})

describe('fastClick', () => {
  it('clicks the host on primary mouse pointerdown, before the release', () => {
    let events: string[] = []
    let button = renderFastClick((event) => events.push(event.type))

    pointer(button, 'pointerdown')
    expect(events).toEqual(['click'])

    pointer(button, 'pointerup')
    expect(events).toEqual(['click'])
  })

  it('dispatches a click with the position and button of the press', () => {
    let clicks: MouseEvent[] = []
    let button = renderFastClick((event) => clicks.push(event))

    pointer(button, 'pointerdown', { clientX: 12, clientY: 34, screenX: 56, screenY: 78 })

    expect(clicks).toHaveLength(1)
    let [click] = clicks
    expect(click).toBeInstanceOf(PointerEvent)
    expect(click.isTrusted).toBe(false)
    expect(click.detail).toBe(1)
    expect(click.button).toBe(0)
    expect([click.clientX, click.clientY, click.screenX, click.screenY]).toEqual([12, 34, 56, 78])
    expect((click as PointerEvent).pointerType).toBe('mouse')
  })

  it('keeps the native activation of checkboxes, radios, links, submit and reset buttons', async () => {
    let events: string[] = []
    let container = renderApp(
      <form
        mix={[
          on('submit', (event) => {
            event.preventDefault()
            events.push('submit')
          }),
          on('reset', () => {
            events.push('reset')
          }),
        ]}
      >
        <input
          id="box"
          type="checkbox"
          mix={[
            fastClick(),
            on('change', () => {
              events.push('box')
            }),
          ]}
        />
        <input id="a" type="radio" name="r" value="a" mix={fastClick()} />
        <input id="b" type="radio" name="r" value="b" mix={fastClick()} />
        <a id="link" href="#pressed" mix={fastClick()}>
          Link
        </a>
        <button id="submit" type="submit" mix={fastClick()} />
        <button id="reset" type="reset" mix={fastClick()} />
      </form>,
    )
    let get = (id: string) => container.querySelector(`#${id}`) as HTMLInputElement

    let navigated = new Promise<void>((resolve) =>
      window.addEventListener('hashchange', () => resolve(), { once: true }),
    )
    for (let id of ['box', 'b', 'link', 'submit', 'reset']) {
      pointer(get(id), 'pointerdown')
      pointer(get(id), 'pointerup')
    }

    expect(get('box').checked).toBe(false)
    expect(events).toEqual(['box', 'submit', 'reset'])
    expect(get('b').checked).toBe(false)
    // Firefox applies a same-document link navigation asynchronously.
    await navigated
    expect(location.hash).toBe('#pressed')
    location.hash = ''

    pointer(get('box'), 'pointerdown')
    pointer(get('box'), 'pointerup')
    pointer(get('a'), 'pointerdown')
    pointer(get('a'), 'pointerup')
    expect([get('box').checked, get('a').checked, get('b').checked]).toEqual([true, true, false])
  })

  it('feedback mixins leave control and label activation on the click', () => {
    let clicks = 0
    let container = renderApp(
      <div>
        <button
          id="host"
          type="button"
          mix={[
            press(),
            onPressStart(() => {}),
            on('click', () => {
              clicks++
            }),
          ]}
        />
        <label id="label" for="box">
          Label
        </label>
        <input id="box" type="checkbox" mix={[press(), onPressStart(() => {})]} />
      </div>,
    )

    pointer(container.querySelector('#host') as HTMLElement, 'pointerdown')
    pointer(container.querySelector('#label') as HTMLElement, 'pointerdown')

    expect(clicks).toBe(0)
    expect((container.querySelector('#box') as HTMLInputElement).checked).toBe(false)

    mouseClick(container.querySelector('#host') as HTMLElement)
    expect(clicks).toBe(1)
  })

  it('hides the trailing click from listeners on and inside the host', () => {
    let seen = 0
    let container = renderApp(
      <button
        type="button"
        mix={[
          fastClick(),
          on('click', () => {
            seen++
          }),
        ]}
      >
        <span>Press</span>
      </button>,
    )
    let span = container.querySelector('span') as HTMLElement

    pointer(span, 'pointerdown')
    pointer(span, 'pointerup')
    let trailing = new MouseEvent('click', { bubbles: true, cancelable: true })
    span.dispatchEvent(trailing)

    expect(seen).toBe(1)
    expect(trailing.defaultPrevented).toBe(true)
  })

  it('handles the next click once the press has ended', async (t) => {
    let timers = t.useFakeTimers()
    let calls = 0
    let button = renderFastClick(() => calls++)

    mouseClick(button)
    await timers.advanceAsync(0)
    button.click()

    expect(calls).toBe(2)
  })

  it('allows the next click after the browser window loses focus during a mouse press', () => {
    let calls = 0
    let button = renderFastClick(() => calls++)
    pointer(button, 'pointerdown')
    window.dispatchEvent(new Event('blur'))
    button.click()
    expect(calls).toBe(2)
  })

  it('calls the click handler when clicked without a preceding pointer press', () => {
    let calls = 0
    let button = renderFastClick(() => calls++)

    button.click()

    expect(calls).toBe(1)
  })

  it('waits for the click on touch and pen presses', () => {
    let events: string[] = []
    let button = renderFastClick((event) => events.push(event.type))

    pointer(button, 'pointerdown', { pointerType: 'touch' })
    pointer(button, 'pointerup', { pointerType: 'touch' })
    expect(events).toEqual([])
    button.click()
    expect(events).toEqual(['click'])

    pointer(button, 'pointerdown', { pointerType: 'pen' })
    pointer(button, 'pointerup', { pointerType: 'pen' })
    expect(events).toEqual(['click'])
    button.click()
    expect(events).toEqual(['click', 'click'])
  })

  it('ignores secondary buttons, modifier presses and presses on disabled hosts', () => {
    let calls = 0
    let button = renderFastClick(() => calls++)
    let disabled = renderFastClick(() => calls++, { 'aria-disabled': 'true' })

    pointer(button, 'pointerdown', { button: 2, buttons: 2 })
    for (let modifier of ['ctrlKey', 'shiftKey', 'altKey', 'metaKey']) {
      pointer(button, 'pointerdown', { [modifier]: true })
    }
    pointer(disabled, 'pointerdown')

    expect(calls).toBe(0)
  })

  describe('labels', () => {
    function renderLabel(wrapping: boolean) {
      let container = wrapping
        ? renderApp(
            <label mix={fastClick()}>
              <span>Subscribe</span>
              <input type="checkbox" />
            </label>,
          )
        : renderApp(
            <div>
              <label for="subscribe" mix={fastClick()}>
                <span>Subscribe</span>
              </label>
              <input id="subscribe" type="checkbox" />
            </div>,
          )
      let checkbox = container.querySelector('input') as HTMLInputElement
      let changes = 0
      checkbox.addEventListener('change', () => changes++)
      return {
        checkbox,
        text: container.querySelector('span') as HTMLElement,
        get changes() {
          return changes
        },
      }
    }

    it('toggles the control of a wrapping or for= label once, on press', () => {
      for (let wrapping of [true, false]) {
        let view = renderLabel(wrapping)

        mouseClick(view.text)
        expect(view.checkbox.checked).toBe(true)
        expect(view.changes).toBe(1)

        mouseClick(view.text)
        expect(view.checkbox.checked).toBe(false)
        expect(view.changes).toBe(2)
      }
    })

    it('toggles on pointerdown, before the release', () => {
      let view = renderLabel(true)

      pointer(view.text, 'pointerdown')
      expect(view.checkbox.checked).toBe(true)

      pointer(view.text, 'pointerup')
      view.text.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      expect(view.checkbox.checked).toBe(true)
      expect(view.changes).toBe(1)
    })

    it('toggles once when the pressed element is the control inside its own label', () => {
      let view = renderLabel(true)

      mouseClick(view.checkbox)
      expect(view.checkbox.checked).toBe(true)
      expect(view.changes).toBe(1)
    })

    it('focuses the text control of a label on press', () => {
      let container = renderApp(
        <label mix={fastClick()}>
          <span>Name</span>
          <input type="text" />
        </label>,
      )

      pointer(container.querySelector('span') as HTMLElement, 'pointerdown')
      expect(document.activeElement).toBe(container.querySelector('input'))
    })

    it('activates a press control from its plain wrapping or for= label, once', () => {
      for (let wrapping of [true, false]) {
        let container = wrapping
          ? renderApp(
              <label>
                <span>Subscribe</span>
                <input type="checkbox" mix={fastClick()} />
              </label>,
            )
          : renderApp(
              <div>
                <label for="plain">
                  <span>Subscribe</span>
                </label>
                <input id="plain" type="checkbox" mix={fastClick()} />
              </div>,
            )
        let checkbox = container.querySelector('input') as HTMLInputElement
        let text = container.querySelector('span') as HTMLElement
        let changes = 0
        checkbox.addEventListener('change', () => changes++)

        pointer(text, 'pointerdown')
        expect(checkbox.checked).toBe(true)

        pointer(text, 'pointerup')
        text.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        expect(checkbox.checked).toBe(true)
        expect(changes).toBe(1)
      }
    })

    it('toggles the checkbox once when both it and its label use fastClick()', () => {
      let container = renderApp(
        <label mix={fastClick()}>
          <span>Subscribe</span>
          <input type="checkbox" mix={fastClick()} />
        </label>,
      )
      let checkbox = container.querySelector('input') as HTMLInputElement

      mouseClick(container.querySelector('span') as HTMLElement)
      expect(checkbox.checked).toBe(true)
    })

    it('lets links and buttons inside a label with fastClick() activate without toggling its checkbox', () => {
      let clicks: string[] = []
      let container = renderApp(
        <label mix={fastClick()}>
          <input type="checkbox" />
          <a
            href="#terms"
            mix={on('click', (event) => {
              event.preventDefault()
              clicks.push('link')
            })}
          >
            Terms
          </a>
          <button
            type="button"
            mix={on('click', () => {
              clicks.push('button')
            })}
          >
            Details
          </button>
        </label>,
      )
      let checkbox = container.querySelector('input')
      let link = container.querySelector('a')
      let button = container.querySelector('button')
      if (!checkbox || !link || !button) throw new Error('Missing label content')
      pointer(link, 'pointerdown')
      expect(checkbox.checked).toBe(false)
      expect(clicks).toEqual([])
      pointer(link, 'pointerup')
      link.click()
      mouseClick(button)
      expect(clicks).toEqual(['link', 'button'])
      expect(checkbox.checked).toBe(false)
    })

    it('does not toggle checkboxes from label presses on links or labels for disabled or unenhanced controls', () => {
      let container = renderApp(
        <div>
          <label>
            <a href="#top" id="link">
              link
            </a>
            <input id="a" type="checkbox" mix={fastClick()} />
          </label>
          <label>
            <span id="disabled-text">disabled</span>
            <input id="b" type="checkbox" disabled mix={fastClick()} />
          </label>
          <label>
            <span id="plain-text">plain</span>
            <input id="c" type="checkbox" />
          </label>
        </div>,
      )
      let checked = (id: string) => (container.querySelector(`#${id}`) as HTMLInputElement).checked

      pointer(container.querySelector('#link') as HTMLElement, 'pointerdown')
      pointer(container.querySelector('#disabled-text') as HTMLElement, 'pointerdown')
      pointer(container.querySelector('#plain-text') as HTMLElement, 'pointerdown')

      expect([checked('a'), checked('b'), checked('c')]).toEqual([false, false, false])
    })

    it('leaves touch presses and modifier presses to the native click', () => {
      let view = renderLabel(true)

      pointer(view.text, 'pointerdown', { pointerType: 'touch' })
      pointer(view.text, 'pointerdown', { shiftKey: true })
      expect(view.changes).toBe(0)
    })
  })
})

describe('Fast click styling', () => {
  it('preserves the inherited cursor and text selection', () => {
    let container = renderApp(
      <div mix={css({ cursor: 'crosshair', userSelect: 'text', webkitUserSelect: 'text' })}>
        <span mix={fastClick()}>Click</span>
      </div>,
    )
    let style = getComputedStyle(container.querySelector('span') as HTMLElement)
    expect(style.cursor).toBe('crosshair')
    expect(style.userSelect).not.toBe('none')
  })
})

describe('fastClick composed with primitives', () => {
  it('activates a tab on press, once', () => {
    let changes: string[] = []
    let container = renderApp(
      <tabs.Context defaultActiveTab="a" onActiveTabChange={(name) => changes.push(name)}>
        <div mix={tabs.root()}>
          <div mix={tabs.list()}>
            <button type="button" mix={[tabs.tab({ name: 'a' }), fastClick()]}>
              A
            </button>
            <button type="button" mix={[tabs.tab({ name: 'b' }), fastClick()]}>
              B
            </button>
          </div>
          <div mix={tabs.panel({ name: 'a' })}>Panel A</div>
          <div mix={tabs.panel({ name: 'b' })}>Panel B</div>
        </div>
      </tabs.Context>,
    )
    let tab = container.querySelectorAll<HTMLElement>('[role="tab"]')[1]

    pointer(tab, 'pointerdown')
    roots[0].flush()
    expect(tab.getAttribute('aria-selected')).toBe('true')

    pointer(tab, 'pointerup')
    tab.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(changes).toEqual(['b'])
  })

  it('toggles a native input and a custom host on press, once each', () => {
    let changes: boolean[] = []
    let container = renderApp(
      <div>
        <input
          aria-label="Native"
          mix={[toggle({ onCheckedChange: (c) => changes.push(c) }), fastClick()]}
        />
        <button mix={[toggle({ onCheckedChange: (c) => changes.push(c) }), fastClick()]}>
          Custom
        </button>
      </div>,
    )

    for (let host of container.querySelectorAll<HTMLElement>('input, button')) {
      pointer(host, 'pointerdown')
      pointer(host, 'pointerup')
      host.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    }

    expect(changes).toEqual([true, true])
  })

  it('selects a listbox option on press, once', () => {
    let selections: string[] = []
    let container = renderApp(
      <listbox.Context
        activeValue={null}
        value={null}
        onHighlight={() => {}}
        onSelect={(value) => selections.push(String(value))}
      >
        <div aria-label="Frameworks" mix={listbox.list()}>
          <div mix={[listbox.option({ label: 'React', value: 'react' }), fastClick()]}>React</div>
        </div>
      </listbox.Context>,
    )
    let option = container.querySelector('[role="option"]') as HTMLElement

    pointer(option, 'pointerdown')
    pointer(option, 'pointerup')
    option.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    expect(selections).toEqual(['react'])
  })
})

function renderComposition(node: RemixNode) {
  let container = document.createElement('div')
  document.body.append(container)
  let root = createRoot(container)
  roots.push(root)
  root.render(node)
  root.flush()
  let button = container.querySelector('button')
  if (!button) throw new Error('Missing button')
  return { root, button, container }
}

function release(button: HTMLButtonElement) {
  pointer(button, 'pointerup')
  button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

describe('independent fast click', () => {
  it('clicks when used alone', () => {
    let log: string[] = []
    let { button } = renderComposition(
      <button
        mix={[
          fastClick(),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    pointer(button, 'pointerdown')
    expect(log).toEqual(['click'])
    release(button)
    expect(log).toEqual(['click'])
  })

  it('clicks before a later press-start handler', () => {
    let log: string[] = []
    let { button } = renderComposition(
      <button
        mix={[
          fastClick(),
          press(),
          onPressStart(() => {
            log.push('start')
          }),
          onPressEnd(({ cancelled }) => {
            log.push(cancelled ? 'cancel' : 'end')
          }),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    pointer(button, 'pointerdown')
    expect(log).toEqual(['click', 'start'])
    release(button)
    expect(log).toEqual(['click', 'start', 'end'])
  })

  it('clicks after an earlier press-start handler', () => {
    let log: string[] = []
    let { button } = renderComposition(
      <button
        mix={[
          press(),
          onPressStart(() => {
            log.push('start')
          }),
          fastClick(),
          onPressEnd(({ cancelled }) => {
            log.push(cancelled ? 'cancel' : 'end')
          }),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    pointer(button, 'pointerdown')
    expect(log).toEqual(['start', 'click'])
    release(button)
    expect(log).toEqual(['start', 'click', 'end'])
  })

  it('uses the emitter position rather than the listener position for click order', () => {
    let log: string[] = []
    let { button } = renderComposition(
      <button
        mix={[
          onPressStart(() => {
            log.push('start')
          }),
          fastClick(),
          press(),
          on('rmx:press-end', () => {
            log.push('end')
          }),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    pointer(button, 'pointerdown')
    release(button)
    expect(log).toEqual(['click', 'start', 'end'])
  })

  it('clicks immediately and also reports a completed hold', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let { button } = renderComposition(
      <button
        mix={[
          fastClick(),
          longPress(),
          onLongPress(() => {
            log.push('long')
          }),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    pointer(button, 'pointerdown')
    expect(log).toEqual(['click'])
    await timers.advanceAsync(500)
    expect(log).toEqual(['click', 'long'])
    release(button)
    expect(log).toEqual(['click', 'long'])
  })

  it('also clicks immediately when long press comes first', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let { button } = renderComposition(
      <button
        mix={[
          longPress(),
          onLongPress(() => {
            log.push('long')
          }),
          fastClick(),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    pointer(button, 'pointerdown')
    expect(log).toEqual(['click'])
    await timers.advanceAsync(500)
    release(button)
    expect(log).toEqual(['click', 'long'])
  })

  it('does not swallow the next press after a completed hold', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let { button } = renderComposition(
      <button
        mix={[
          fastClick(),
          longPress(),
          onLongPress(() => {
            log.push('long')
          }),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    pointer(button, 'pointerdown')
    await timers.advanceAsync(500)
    release(button)
    await timers.advanceAsync(1)
    pointer(button, 'pointerdown')
    release(button)
    expect(log).toEqual(['click', 'long', 'click'])
  })

  it('cancels long press when the early click removes the button', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let { root, button } = renderComposition(
      <button
        mix={[
          longPress(),
          onPressStart(() => {
            log.push('start')
          }),
          onPressEnd(({ cancelled }) => {
            log.push(cancelled ? 'cancel' : 'end')
          }),
          onLongPress(() => {
            log.push('long')
          }),
          fastClick(),
          on('click', () => {
            log.push('click')
            root.render(null)
            root.flush()
          }),
        ]}
      />,
    )
    pointer(button, 'pointerdown')
    await timers.advanceAsync(500)
    expect(log).toEqual(['start', 'click', 'cancel'])
  })

  it('does not start feedback after an earlier click unmounts the button', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let { root, button } = renderComposition(
      <button
        mix={[
          fastClick(),
          longPress(),
          onPressStart(() => {
            log.push('start')
          }),
          onPressEnd(() => {
            log.push('end')
          }),
          onLongPress(() => {
            log.push('long')
          }),
          on('click', () => {
            log.push('click')
            root.render(null)
            root.flush()
          }),
        ]}
      />,
    )
    pointer(button, 'pointerdown')
    await timers.advanceAsync(500)
    expect(log).toEqual(['click'])
  })

  it('leaves touch clicks until release while still recognising holds', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let { button } = renderComposition(
      <button
        mix={[
          fastClick(),
          longPress(),
          onLongPress(() => {
            log.push('long')
          }),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    pointer(button, 'pointerdown', { pointerType: 'touch' })
    expect(log).toEqual([])
    await timers.advanceAsync(500)
    pointer(button, 'pointerup', { pointerType: 'touch' })
    button.click()
    expect(log).toEqual(['long'])
  })

  it('preserves standalone long-press release-click cancellation', async (t) => {
    let timers = t.useFakeTimers()
    let log: string[] = []
    let { button } = renderComposition(
      <button
        mix={[
          longPress(),
          onLongPress(() => {
            log.push('long')
          }),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    pointer(button, 'pointerdown')
    await timers.advanceAsync(500)
    release(button)
    expect(log).toEqual(['long'])
  })
  it('emits start before fast click even when the start listener follows it', () => {
    let log: string[] = []
    let { button } = renderComposition(
      <button
        mix={[
          press(),
          onPressEnd(() => {
            log.push('end')
          }),
          fastClick(),
          onPressStart(() => {
            log.push('start')
          }),
          on('click', () => {
            log.push('click')
          }),
        ]}
      />,
    )
    pointer(button, 'pointerdown')
    release(button)
    expect(log).toEqual(['start', 'click', 'end'])
  })

  it('suppresses the release click after a preceding mixin disappears', () => {
    let log: string[] = []
    let { root, button } = renderComposition(<button />)
    function update(includeStart: boolean) {
      root.render(
        <button
          mix={[
            press(),
            includeStart &&
              onPressStart(() => {
                log.push('start')
              }),
            fastClick(),
            onPressEnd(() => {
              log.push('end')
            }),
            on('click', () => {
              log.push('click')
            }),
          ]}
        />,
      )
      root.flush()
    }
    update(true)
    pointer(button, 'pointerdown')
    update(false)
    release(button)
    expect(log).toEqual(['start', 'click', 'end'])
  })

  it('still suppresses the release click after fast click itself is removed', () => {
    let log: string[] = []
    let { root, button } = renderComposition(<button />)
    function update(early: boolean) {
      root.render(
        <button
          mix={[
            early && fastClick(),
            on('click', () => {
              log.push('click')
            }),
          ]}
        />,
      )
      root.flush()
    }
    update(true)
    pointer(button, 'pointerdown')
    update(false)
    release(button)
    expect(log).toEqual(['click'])
  })
})
