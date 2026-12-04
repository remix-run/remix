import { expect } from '@remix-run/assert'
import { afterEach, describe, it } from '@remix-run/test'
import { createRoot, on, type Handle, type RemixNode } from '@remix-run/component'
import { renderToString } from '@remix-run/component/server'

import { button } from './button.ts'

let roots: ReturnType<typeof createRoot>[] = []

function renderApp(node: RemixNode) {
  let container = document.createElement('div')
  document.body.append(container)
  let root = createRoot(container)
  root.render(node)
  root.flush()
  roots.push(root)
  return { container, root }
}

afterEach(() => {
  for (let root of roots) {
    root.render(null)
    root.flush()
  }

  roots = []
  document.body.innerHTML = ''
})

describe('button', () => {
  it('preserves native button type without overriding it', () => {
    let { container } = renderApp(
      <>
        <button mix={button()}>Default</button>
        <button type="button" mix={button()}>
          Button
        </button>
        <button type="submit" mix={button()}>
          Submit
        </button>
      </>,
    )

    let buttons = container.querySelectorAll('button')
    expect(buttons[0].getAttribute('type')).toBe(null)
    expect(buttons[0].getAttribute('role')).toBe(null)
    expect(buttons[0].hasAttribute('data-disabled')).toBe(false)
    expect(buttons[1].getAttribute('type')).toBe('button')
    expect(buttons[2].getAttribute('type')).toBe('submit')
  })

  it('uses native disabled and data-disabled on disabled native buttons by default', () => {
    let clicks = 0
    let { container } = renderApp(
      <button
        disabled
        mix={[
          button(),
          on('click', () => {
            clicks += 1
          }),
        ]}
      >
        Save
      </button>,
    )

    let btn = container.querySelector('button') as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    expect(btn.hasAttribute('disabled')).toBe(true)
    expect(btn.hasAttribute('data-disabled')).toBe(true)
    expect(btn.getAttribute('aria-disabled')).toBe(null)

    btn.click()
    expect(clicks).toBe(0)
  })

  it('keeps native buttons focusable and hoverable when focusableWhenDisabled is true', () => {
    let clicks = 0
    let pointerDowns = 0
    let mouseDowns = 0
    let hovers = 0
    let keyDowns: string[] = []

    let { container } = renderApp(
      <button
        disabled
        mix={[
          on('click', () => {
            clicks += 1
          }),
          on('pointerdown', () => {
            pointerDowns += 1
          }),
          on('mousedown', () => {
            mouseDowns += 1
          }),
          on('pointerenter', () => {
            hovers += 1
          }),
          on('keydown', (event) => {
            keyDowns.push(event.key)
          }),
          button({ focusableWhenDisabled: true }),
        ]}
      >
        <span>Publish</span>
      </button>,
    )

    let btn = container.querySelector('button') as HTMLButtonElement
    let label = btn.querySelector('span') as HTMLSpanElement

    expect(btn.disabled).toBe(false)
    expect(btn.hasAttribute('disabled')).toBe(false)
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect(btn.hasAttribute('data-disabled')).toBe(true)

    btn.focus()
    expect(document.activeElement).toBe(btn)

    btn.dispatchEvent(new Event('pointerenter'))
    expect(hovers).toBe(1)

    // Blocked regardless of mix order, including clicks on descendant elements.
    btn.click()
    label.click()
    btn.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }))
    btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))

    let enterEvent = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'Enter',
    })
    let spaceDown = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: ' ' })
    let spaceUp = new KeyboardEvent('keyup', { bubbles: true, cancelable: true, key: ' ' })
    btn.dispatchEvent(enterEvent)
    btn.dispatchEvent(spaceDown)
    btn.dispatchEvent(spaceUp)

    expect(clicks).toBe(0)
    expect(pointerDowns).toBe(0)
    expect(mouseDowns).toBe(0)
    expect(enterEvent.defaultPrevented).toBe(true)
    expect(spaceDown.defaultPrevented).toBe(true)
    expect(spaceUp.defaultPrevented).toBe(true)

    // Keydown fires uniformly for all keys on a focused disabled button; Tab and Escape are not prevented.
    let tabEvent = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Tab' })
    let escapeEvent = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'Escape',
    })
    btn.dispatchEvent(tabEvent)
    btn.dispatchEvent(escapeEvent)

    expect(tabEvent.defaultPrevented).toBe(false)
    expect(escapeEvent.defaultPrevented).toBe(false)
    expect(keyDowns).toEqual(['Enter', ' ', 'Tab', 'Escape'])
  })

  it('blocks sibling click handlers regardless of whether button() is placed before or after on()', () => {
    let beforeClicks = 0
    let afterClicks = 0

    let { container } = renderApp(
      <>
        <button
          disabled
          mix={[
            button({ focusableWhenDisabled: true }),
            on('click', () => {
              beforeClicks += 1
            }),
          ]}
        >
          Before
        </button>
        <button
          disabled
          mix={[
            on('click', () => {
              afterClicks += 1
            }),
            button({ focusableWhenDisabled: true }),
          ]}
        >
          After
        </button>
      </>,
    )

    let [beforeBtn, afterBtn] = container.querySelectorAll('button')
    beforeBtn.click()
    afterBtn.click()

    expect(beforeClicks).toBe(0)
    expect(afterClicks).toBe(0)
  })

  it('keeps focus and blocks clicks when a focusableWhenDisabled button becomes disabled', () => {
    let clicks = 0

    function SaveButton(handle: Handle) {
      let pending = false
      return () => (
        <button
          disabled={pending}
          mix={[
            button({ focusableWhenDisabled: true }),
            on('click', () => {
              clicks += 1
              pending = true
              handle.update()
            }),
          ]}
        >
          {pending ? 'Saving' : 'Save'}
        </button>
      )
    }

    let { container, root } = renderApp(<SaveButton />)
    let btn = container.querySelector('button') as HTMLButtonElement

    btn.focus()
    expect(document.activeElement).toBe(btn)

    btn.click()
    root.flush()

    expect(clicks).toBe(1)
    expect(document.activeElement).toBe(btn)
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect(btn.hasAttribute('data-disabled')).toBe(true)

    btn.click()
    expect(clicks).toBe(1)
  })

  it('adds button semantics and keyboard activation on non-native hosts', () => {
    let clicks: MouseEvent[] = []
    let ancestorClicks = 0

    let { container } = renderApp(
      <div
        mix={on('click', () => {
          ancestorClicks += 1
        })}
      >
        <span
          mix={[
            button(),
            on('click', (event) => {
              clicks.push(event)
            }),
          ]}
        >
          Custom
        </span>
      </div>,
    )

    let span = container.querySelector('span') as HTMLSpanElement
    expect(span.getAttribute('role')).toBe('button')
    expect(span.tabIndex).toBe(0)
    expect(span.getAttribute('type')).toBe(null)

    let enterEvent = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'Enter',
      shiftKey: true,
    })
    span.dispatchEvent(enterEvent)
    expect(enterEvent.defaultPrevented).toBe(true)
    expect(clicks.length).toBe(1)
    expect(clicks[0].shiftKey).toBe(true)
    expect(ancestorClicks).toBe(1)

    let spaceDown = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: ' ',
      ctrlKey: true,
    })
    span.dispatchEvent(spaceDown)
    expect(spaceDown.defaultPrevented).toBe(true)
    expect(clicks.length).toBe(1)

    let spaceUp = new KeyboardEvent('keyup', {
      bubbles: true,
      cancelable: true,
      key: ' ',
      ctrlKey: true,
    })
    span.dispatchEvent(spaceUp)
    expect(clicks.length).toBe(2)
    expect(clicks[1].ctrlKey).toBe(true)
    expect(ancestorClicks).toBe(2)
  })

  it('does not activate a non-native host on Space keyup without a matching keydown or after blur', () => {
    let clicks = 0

    let { container } = renderApp(
      <span
        mix={[
          button(),
          on('click', () => {
            clicks += 1
          }),
        ]}
      >
        Custom
      </span>,
    )

    let span = container.querySelector('span') as HTMLSpanElement

    // Stray keyup without prior keydown on this element.
    span.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, key: ' ' }))
    expect(clicks).toBe(0)

    // Blur cancels an in-progress Space press.
    span.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: ' ' }))
    span.dispatchEvent(new FocusEvent('blur'))
    span.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, key: ' ' }))
    expect(clicks).toBe(0)
  })

  it('omits tabIndex on disabled non-native hosts unless focusableWhenDisabled is true', () => {
    let clicks = 0
    let focusableClicks = 0

    let { container } = renderApp(
      <>
        <span
          mix={[
            button({ disabled: true }),
            on('click', () => {
              clicks += 1
            }),
          ]}
        >
          Disabled
        </span>
        <span
          mix={[
            button({ disabled: true, focusableWhenDisabled: true }),
            on('click', () => {
              focusableClicks += 1
            }),
          ]}
        >
          Focusable disabled
        </span>
      </>,
    )

    let [disabledSpan, focusableSpan] = container.querySelectorAll('span')

    expect(disabledSpan.getAttribute('role')).toBe('button')
    expect(disabledSpan.getAttribute('aria-disabled')).toBe('true')
    expect(disabledSpan.hasAttribute('data-disabled')).toBe(true)
    expect(disabledSpan.hasAttribute('disabled')).toBe(false)
    expect(disabledSpan.getAttribute('tabindex')).toBe(null)

    expect(focusableSpan.getAttribute('role')).toBe('button')
    expect(focusableSpan.getAttribute('aria-disabled')).toBe('true')
    expect(focusableSpan.hasAttribute('data-disabled')).toBe(true)
    expect(focusableSpan.getAttribute('tabindex')).toBe('0')

    disabledSpan.click()
    focusableSpan.click()
    focusableSpan.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }),
    )

    expect(clicks).toBe(0)
    expect(focusableClicks).toBe(0)
  })

  it('handles anchor hosts without double-firing Enter, activates on Space, and removes disabled anchors from tab order', () => {
    let clicks = 0
    let disabledClicks = 0
    let { container } = renderApp(
      <>
        <a
          href="#section"
          mix={[
            button(),
            on('click', (event) => {
              event.preventDefault()
              clicks += 1
            }),
          ]}
        >
          Jump
        </a>
        <a
          href="#disabled"
          mix={[
            button({ disabled: true }),
            on('click', (event) => {
              event.preventDefault()
              disabledClicks += 1
            }),
          ]}
        >
          Disabled jump
        </a>
      </>,
    )

    let [anchor, disabledAnchor] = container.querySelectorAll('a')
    expect(anchor.getAttribute('role')).toBe('button')
    expect(anchor.getAttribute('tabindex')).toBe('0')

    let enterEvent = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' })
    anchor.dispatchEvent(enterEvent)
    expect(enterEvent.defaultPrevented).toBe(false)
    expect(clicks).toBe(0)

    let spaceDown = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: ' ' })
    anchor.dispatchEvent(spaceDown)
    expect(spaceDown.defaultPrevented).toBe(true)

    anchor.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, key: ' ' }))
    expect(clicks).toBe(1)

    expect(disabledAnchor.getAttribute('aria-disabled')).toBe('true')
    expect(disabledAnchor.getAttribute('tabindex')).toBe('-1')
    disabledAnchor.click()
    expect(disabledClicks).toBe(0)
  })

  it('normalizes lowercase tabindex on non-native hosts', () => {
    let { container } = renderApp(
      <>
        <span tabindex={2} mix={button()}>
          Custom order
        </span>
        <span tabindex={0} mix={button({ disabled: true })}>
          Disabled custom
        </span>
      </>,
    )

    let [enabledSpan, disabledSpan] = container.querySelectorAll('span')
    expect(enabledSpan.getAttribute('tabindex')).toBe('2')
    expect(disabledSpan.getAttribute('tabindex')).toBe(null)
  })

  it('preserves focusability when a native button explicitly sets aria-disabled="true"', () => {
    let clicks = 0
    let { container } = renderApp(
      <button
        aria-disabled="true"
        mix={[
          button(),
          on('click', () => {
            clicks += 1
          }),
        ]}
      >
        Save
      </button>,
    )

    let btn = container.querySelector('button') as HTMLButtonElement
    expect(btn.hasAttribute('disabled')).toBe(false)
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect(btn.hasAttribute('data-disabled')).toBe(true)

    btn.focus()
    expect(document.activeElement).toBe(btn)

    btn.click()
    expect(clicks).toBe(0)
  })

  it('ignores Enter and Space during IME composition on non-native hosts', () => {
    let clicks = 0
    let { container } = renderApp(
      <span
        mix={[
          button(),
          on('click', () => {
            clicks += 1
          }),
        ]}
      >
        Custom
      </span>,
    )

    let span = container.querySelector('span') as HTMLSpanElement
    let enterEvent = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      isComposing: true,
      key: 'Enter',
    })
    span.dispatchEvent(enterEvent)
    expect(enterEvent.defaultPrevented).toBe(false)
    expect(clicks).toBe(0)
  })

  it('blocks implicit form submission targeting a focusable disabled submit button', () => {
    let submits: (HTMLElement | null)[] = []
    let disabled = true

    function FormExample(handle: Handle) {
      return () => (
        <form
          mix={on('submit', (event) => {
            event.preventDefault()
            submits.push(event.submitter)
          })}
        >
          <input name="title" />
          <button type="submit" disabled={disabled} mix={button({ focusableWhenDisabled: true })}>
            Publish
          </button>
          <button type="submit">Save draft</button>
          <button
            type="button"
            mix={on('click', () => {
              disabled = false
              handle.update()
            })}
          >
            Enable
          </button>
        </form>
      )
    }

    let { container, root } = renderApp(<FormExample />)
    let form = container.querySelector('form') as HTMLFormElement
    let [publishBtn, draftBtn, enableBtn] = container.querySelectorAll('button')

    expect(publishBtn.getAttribute('type')).toBe('submit')

    // Implicit submission or requestSubmit targeting the disabled button is blocked.
    form.requestSubmit(publishBtn)
    expect(submits).toEqual([])

    // Another enabled submit button in the same form still submits normally.
    form.requestSubmit(draftBtn)
    expect(submits).toEqual([draftBtn])

    // Once re-enabled, the button submits normally.
    enableBtn.click()
    root.flush()
    form.requestSubmit(publishBtn)
    expect(submits).toEqual([draftBtn, publishBtn])
  })

  it('renders expected attributes during server rendering', async () => {
    let html = await renderToString(
      <>
        <button disabled mix={button({ focusableWhenDisabled: true })}>
          Publish
        </button>
        <span mix={button()}>Custom</span>
      </>,
    )

    expect(html).toContain('<button aria-disabled="true" data-disabled="">Publish</button>')
    expect(html).toContain('<span role="button" tabindex="0">Custom</span>')
  })
})
