import { expect } from '@remix-run/assert'
import { afterEach, beforeEach, describe, it, mock } from '@remix-run/test'

import { lockScroll } from './scroll-lock.ts'

let currentScrollX = 24
let currentScrollY = 120
let scrollToSpy: ReturnType<typeof mock.method>
let restoreProperties: Array<() => void> = []

function defineMockProperty(target: object, key: PropertyKey, descriptor: PropertyDescriptor) {
  let previous = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { configurable: true, ...descriptor })
  restoreProperties.push(() => {
    if (previous) Object.defineProperty(target, key, previous)
    else Reflect.deleteProperty(target, key)
  })
}

beforeEach(() => {
  currentScrollX = 24
  currentScrollY = 120
  restoreProperties = []
  document.body.removeAttribute('style')
  document.documentElement.removeAttribute('style')

  defineMockProperty(window, 'innerWidth', { value: 1000, writable: true })
  defineMockProperty(window, 'scrollX', { get: () => currentScrollX })
  defineMockProperty(window, 'scrollY', { get: () => currentScrollY })
  defineMockProperty(document.documentElement, 'clientWidth', { value: 980 })

  scrollToSpy = mock.method(
    window,
    'scrollTo',
    (xOrOptions?: number | ScrollToOptions, y?: number) => {
      if (xOrOptions && typeof xOrOptions === 'object') {
        currentScrollX = xOrOptions.left ?? currentScrollX
        currentScrollY = xOrOptions.top ?? currentScrollY
        return
      }

      currentScrollX = xOrOptions ?? currentScrollX
      currentScrollY = y ?? currentScrollY
    },
  )
})

afterEach(() => {
  document.body.innerHTML = ''
  document.body.removeAttribute('style')
  document.documentElement.removeAttribute('style')
  scrollToSpy?.mock.restore!()
  for (let restore of restoreProperties.toReversed()) restore()
  restoreProperties = []
})

describe('lockScroll', () => {
  it('locks document scrolling without changing authored inline styles', () => {
    document.documentElement.style.overflow = 'auto'
    document.documentElement.style.scrollbarGutter = 'stable both-edges'
    document.body.style.overflow = 'clip'
    document.body.style.position = 'relative'
    document.body.style.top = '1px'
    document.body.style.left = '2px'
    document.body.style.right = '3px'
    document.body.style.width = '80%'
    document.body.style.paddingRight = '4px'

    let unlock = lockScroll()

    expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
    expect(getComputedStyle(document.documentElement).scrollbarGutter).toBe('stable both-edges')
    expect(document.documentElement.style.overflow).toBe('auto')
    expect(document.documentElement.style.scrollbarGutter).toBe('stable both-edges')
    expect(document.body.style.overflow).toBe('clip')
    expect(document.body.style.position).toBe('relative')
    expect(document.body.style.top).toBe('1px')
    expect(document.body.style.left).toBe('2px')
    expect(document.body.style.right).toBe('3px')
    expect(document.body.style.width).toBe('80%')
    expect(document.body.style.paddingRight).toBe('4px')

    unlock()

    expect(getComputedStyle(document.documentElement).overflow).toBe('auto')
    expect(getComputedStyle(document.documentElement).scrollbarGutter).toBe('stable both-edges')
    expect(document.body.style.overflow).toBe('clip')
    expect(document.body.style.position).toBe('relative')
    expect(document.body.style.top).toBe('1px')
    expect(document.body.style.left).toBe('2px')
    expect(document.body.style.right).toBe('3px')
    expect(document.body.style.width).toBe('80%')
    expect(document.body.style.paddingRight).toBe('4px')
    expect(window.scrollTo).toHaveBeenCalledWith(24, 120)
  })

  it('locks scrolling over stylesheet rules and normal inline styles without removing application stylesheets', () => {
    let application = new CSSStyleSheet()
    application.replaceSync(
      '@layer app { html { overflow: scroll } } html { overflow: auto !important }',
    )
    let original = [...document.adoptedStyleSheets]
    document.adoptedStyleSheets = [...original, application]
    document.documentElement.style.overflow = 'scroll'
    let unlock = lockScroll()
    try {
      expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
      let later = new CSSStyleSheet()
      later.replaceSync('html { overflow: scroll !important; color: rgb(1, 2, 3) }')
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, later]
      expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
      unlock()
      expect(getComputedStyle(document.documentElement).overflow).toBe('scroll')
      expect(document.adoptedStyleSheets.includes(application)).toBe(true)
      expect(document.adoptedStyleSheets.includes(later)).toBe(true)
      expect(getComputedStyle(document.documentElement).color).toBe('rgb(1, 2, 3)')
    } finally {
      unlock()
      document.adoptedStyleSheets = original
    }
  })

  it('keeps scrolling locked while html styles change and retains the new styles on unlock', () => {
    let unlock = lockScroll()
    try {
      document.documentElement.setAttribute('style', 'overflow: auto; color: red')
      expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
    } finally {
      unlock()
    }
    expect(getComputedStyle(document.documentElement).overflow).toBe('auto')
    expect(document.documentElement.style.color).toBe('red')
  })

  it('reserves the scrollbar gutter while locked', () => {
    let unlock = lockScroll()

    expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
    expect(getComputedStyle(document.documentElement).scrollbarGutter).toBe('stable')

    unlock()

    expect(getComputedStyle(document.documentElement).overflow).toBe('visible')
    expect(getComputedStyle(document.documentElement).scrollbarGutter).toBe('auto')
  })

  it('keeps the document locked until the last unlock runs', () => {
    let unlockFirst = lockScroll()
    let unlockSecond = lockScroll()

    unlockFirst()

    expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
    expect(window.scrollTo).not.toHaveBeenCalled()

    unlockSecond()
    unlockSecond()

    expect(getComputedStyle(document.documentElement).overflow).toBe('visible')
    expect(window.scrollTo).toHaveBeenCalledTimes(1)
  })

  it("locks and unlocks scrolling in an iframe's document", () => {
    let frame = document.createElement('iframe')
    document.body.append(frame)
    let doc = frame.contentDocument
    let view = frame.contentWindow
    if (!doc || !view) throw new Error('Missing frame document')
    let originalSheets = [...doc.adoptedStyleSheets]
    let unlock = lockScroll(doc)
    try {
      expect(view.getComputedStyle(doc.documentElement).overflow).toBe('hidden')
      unlock()
      expect(view.getComputedStyle(doc.documentElement).overflow).toBe('visible')
      expect([...doc.adoptedStyleSheets]).toEqual(originalSheets)
    } finally {
      unlock()
      frame.remove()
    }
  })
})

describe('lockScroll touch drags', () => {
  afterEach(() => {
    Reflect.deleteProperty(window.visualViewport!, 'scale')
    getSelection()?.removeAllRanges()
  })

  // Desktop Firefox has no `TouchEvent` and desktop WebKit cannot construct a `Touch`, so the listener
  // is exercised there with a plain event that carries the same touch list.
  function dispatchTouch(type: string, target: Element, ...points: [x: number, y: number][]) {
    let touches = points.map(([clientX, clientY], identifier) => ({
      clientX,
      clientY,
      identifier,
      target,
    }))
    let init = { bubbles: true, cancelable: true, composed: true }
    let event: Event
    try {
      event = new TouchEvent(type, { ...init, touches: touches.map((touch) => new Touch(touch)) })
    } catch {
      event = Object.assign(new Event(type, init), { touches })
    }

    target.dispatchEvent(event)
    return event
  }

  function drag(target: Element, deltaX: number, deltaY: number) {
    dispatchTouch('touchstart', target, [200, 200])
    let move = dispatchTouch('touchmove', target, [200 + deltaX, 200 + deltaY])
    dispatchTouch('touchend', target)
    return move
  }

  function appendElement(parent: Node, tagName: string, style = '') {
    let element = document.createElement(tagName)
    element.style.cssText = style
    parent.appendChild(element)
    return element
  }

  function appendScroller(parent: Node, style = '') {
    let scroller = appendElement(
      parent,
      'div',
      `width: 100px; height: 100px; overflow: auto; ${style}`,
    )
    let content = appendElement(scroller, 'div', 'width: 400px; height: 400px; flex: none')
    return { scroller, content }
  }

  it('cancels drags that no element under the touch can scroll', () => {
    let target = appendElement(document.body, 'div')

    expect(drag(target, 0, -50).defaultPrevented).toBe(false)

    let unlock = lockScroll()
    expect(drag(target, 0, -50).defaultPrevented).toBe(true)
    expect(drag(target, 30, 0).defaultPrevented).toBe(true)

    unlock()
    expect(drag(target, 0, -50).defaultPrevented).toBe(false)
  })

  it('does not cancel drags when the touched element can scroll in that direction', () => {
    let { scroller, content } = appendScroller(document.body)
    let unlock = lockScroll()

    scroller.scrollTop = 150
    expect(drag(content, 0, -50).defaultPrevented).toBe(false)
    expect(drag(content, 0, 50).defaultPrevented).toBe(false)

    scroller.scrollLeft = 150
    expect(drag(content, -50, 0).defaultPrevented).toBe(false)
    expect(drag(content, 50, 0).defaultPrevented).toBe(false)

    unlock()
  })

  it('cancels drags in scroll containers that do not overflow', () => {
    let target = appendElement(document.body, 'div', 'height: 100px; overflow: auto')
    let unlock = lockScroll()

    expect(drag(target, 0, -50).defaultPrevented).toBe(true)

    unlock()
  })

  it('cancels drags past the scroll boundary of an element under the touch', () => {
    let { scroller, content } = appendScroller(document.body, 'overflow-x: hidden')
    let unlock = lockScroll()

    expect(drag(content, 0, 50).defaultPrevented).toBe(true)
    expect(drag(content, 0, -50).defaultPrevented).toBe(false)

    scroller.scrollTop = scroller.scrollHeight
    expect(drag(content, 0, -50).defaultPrevented).toBe(true)
    expect(drag(content, 0, 50).defaultPrevented).toBe(false)

    expect(drag(content, -50, 0).defaultPrevented).toBe(true)

    unlock()
  })

  it('does not cancel a drag back into a list after it reaches the bottom', () => {
    let { scroller, content } = appendScroller(document.body, 'overflow-x: hidden')
    let unlock = lockScroll()
    try {
      scroller.scrollTop = 250
      expect(scroller.scrollHeight - scroller.clientHeight).toBe(300)
      dispatchTouch('touchstart', content, [200, 200])
      expect(dispatchTouch('touchmove', content, [200, 150]).defaultPrevented).toBe(false)
      // Synthetic events do not scroll: put the real scroller where native scrolling would end.
      scroller.scrollTop = 300
      expect(dispatchTouch('touchmove', content, [200, 125]).defaultPrevented).toBe(true)
      expect(dispatchTouch('touchmove', content, [200, 175]).defaultPrevented).toBe(false)
      expect(dispatchTouch('touchmove', content, [200, 160]).defaultPrevented).toBe(true)
    } finally {
      unlock()
    }
  })

  it('does not cancel an upward drag after cancelling a downward drag at the top', () => {
    let { content } = appendScroller(document.body, 'overflow-x: hidden')
    let unlock = lockScroll()
    try {
      dispatchTouch('touchstart', content, [200, 200])
      expect(dispatchTouch('touchmove', content, [200, 250]).defaultPrevented).toBe(true)
      expect(dispatchTouch('touchmove', content, [200, 225]).defaultPrevented).toBe(false)
    } finally {
      unlock()
    }
  })

  it('does not cancel a drag past an inner list when its parent can still scroll', () => {
    let outer = appendScroller(document.body, 'overflow-x: hidden')
    let inner = appendScroller(outer.content, 'overflow-x: hidden')
    let unlock = lockScroll()
    try {
      inner.scroller.scrollTop = 300
      expect(drag(inner.content, 0, -50).defaultPrevented).toBe(false)
      outer.scroller.scrollTop = 300
      expect(drag(inner.content, 0, -50).defaultPrevented).toBe(true)
      expect(drag(inner.content, 0, 50).defaultPrevented).toBe(false)
    } finally {
      unlock()
    }
  })

  it('does not cancel drags that can scroll content inside an open shadow root', () => {
    let host = appendElement(document.body, 'div')
    let { content } = appendScroller(host.attachShadow({ mode: 'open' }))
    let unlock = lockScroll()

    expect(drag(content, 0, -50).defaultPrevented).toBe(false)
    expect(drag(content, 0, 50).defaultPrevented).toBe(true)

    unlock()
  })

  it('allows drags toward hidden content in RTL and column-reverse scroll containers', () => {
    let rtl = appendScroller(document.body, 'direction: rtl')
    let reversed = appendScroller(document.body, 'display: flex; flex-direction: column-reverse')
    let unlock = lockScroll()

    expect(drag(rtl.content, 50, 0).defaultPrevented).toBe(false)
    expect(drag(rtl.content, -50, 0).defaultPrevented).toBe(true)

    rtl.scroller.scrollLeft = -150
    expect(drag(rtl.content, -50, 0).defaultPrevented).toBe(false)

    expect(drag(reversed.content, 0, 50).defaultPrevented).toBe(false)
    expect(drag(reversed.content, 0, -50).defaultPrevented).toBe(true)

    unlock()
  })

  it('does not cancel rightward drags when vertical-rl content extends to the left', () => {
    let { scroller, content } = appendScroller(document.body, 'writing-mode: vertical-rl')
    let unlock = lockScroll()
    try {
      expect(scroller.scrollLeft).toBe(0)
      expect(scroller.scrollWidth - scroller.clientWidth).toBe(300)
      scroller.scrollLeft = -150
      expect(scroller.scrollLeft).toBe(-150)
      scroller.scrollLeft = 0
      expect(drag(content, 50, 0).defaultPrevented).toBe(false)
      expect(drag(content, -50, 0).defaultPrevented).toBe(true)
      scroller.scrollLeft = -300
      expect(drag(content, 50, 0).defaultPrevented).toBe(true)
      expect(drag(content, -50, 0).defaultPrevented).toBe(false)
    } finally {
      unlock()
    }
  })

  it('allows drags toward hidden content in vertical writing modes with RTL or column-reverse', () => {
    let rtl = appendScroller(document.body, 'writing-mode: vertical-lr; direction: rtl')
    let reversed = appendScroller(
      document.body,
      'writing-mode: vertical-rl; display: flex; flex-direction: column-reverse',
    )
    let unlock = lockScroll()
    try {
      rtl.scroller.scrollTop = -150
      expect(rtl.scroller.scrollTop).toBe(-150)
      rtl.scroller.scrollTop = 0
      expect(drag(rtl.content, 0, 50).defaultPrevented).toBe(false)
      expect(drag(rtl.content, 0, -50).defaultPrevented).toBe(true)
      expect(drag(reversed.content, -50, 0).defaultPrevented).toBe(false)
      expect(drag(reversed.content, 50, 0).defaultPrevented).toBe(true)
      reversed.scroller.scrollLeft = 300
      expect(reversed.scroller.scrollLeft).toBe(300)
      expect(drag(reversed.content, -50, 0).defaultPrevented).toBe(true)
      expect(drag(reversed.content, 50, 0).defaultPrevented).toBe(false)
    } finally {
      unlock()
    }
  })

  it('leaves multi-touch gestures to the browser', () => {
    let target = appendElement(document.body, 'div')
    let unlock = lockScroll()

    dispatchTouch('touchstart', target, [200, 200])
    dispatchTouch('touchstart', target, [200, 200], [260, 200])
    let pinch = dispatchTouch('touchmove', target, [180, 200], [280, 200])

    expect(pinch.defaultPrevented).toBe(false)

    unlock()
  })

  it('does not cancel an upward drag by the remaining finger after a pinch', () => {
    let { content } = appendScroller(document.body)
    let unlock = lockScroll()

    dispatchTouch('touchstart', content, [200, 200])
    dispatchTouch('touchstart', content, [200, 200], [260, 200])
    dispatchTouch('touchmove', content, [200, 300], [260, 400])
    dispatchTouch('touchend', content, [200, 300])

    // Up from where the pinch ended scrolls the element, although it is down from the first touch.
    expect(dispatchTouch('touchmove', content, [200, 250]).defaultPrevented).toBe(false)
    expect(dispatchTouch('touchmove', content, [200, 350]).defaultPrevented).toBe(true)

    unlock()
  })

  it('does not cancel an upward drag by the remaining finger after touchcancel', () => {
    let { content } = appendScroller(document.body)
    let unlock = lockScroll()
    try {
      dispatchTouch('touchstart', content, [200, 200])
      dispatchTouch('touchstart', content, [200, 200], [260, 200])
      dispatchTouch('touchmove', content, [200, 300], [260, 400])
      dispatchTouch('touchcancel', content, [200, 300])
      expect(dispatchTouch('touchmove', content, [200, 250]).defaultPrevented).toBe(false)
      expect(dispatchTouch('touchmove', content, [200, 275]).defaultPrevented).toBe(true)
    } finally {
      unlock()
    }
  })

  it('leaves drags alone while the page is zoomed', () => {
    let target = appendElement(document.body, 'div')
    let unlock = lockScroll()

    Object.defineProperty(window.visualViewport, 'scale', { configurable: true, value: 2 })
    expect(drag(target, 0, -50).defaultPrevented).toBe(false)

    unlock()
  })

  it("does not cancel drags along a range input's track", () => {
    let range = appendElement(document.body, 'input', 'width: 200px; height: 20px')
    range.setAttribute('type', 'range')
    let unlock = lockScroll()

    expect(drag(range, 50, 5).defaultPrevented).toBe(false)
    expect(drag(range, 5, -50).defaultPrevented).toBe(true)

    unlock()
  })

  it('does not cancel range drags along the track when width and height suggest another orientation', () => {
    let horizontal = appendElement(document.body, 'input', 'width: 100px; height: 300px')
    horizontal.setAttribute('type', 'range')
    let vertical = appendElement(
      document.body,
      'input',
      'writing-mode: vertical-lr; width: 300px; height: 100px',
    )
    vertical.setAttribute('type', 'range')
    let unlock = lockScroll()
    try {
      expect(drag(horizontal, 50, 5).defaultPrevented).toBe(false)
      expect(drag(horizontal, 5, 50).defaultPrevented).toBe(true)
      expect(drag(vertical, 5, 50).defaultPrevented).toBe(false)
      expect(drag(vertical, 50, 5).defaultPrevented).toBe(true)
    } finally {
      unlock()
    }
  })

  it("uses a range input's orient attribute to choose allowed drag directions only in Firefox", () => {
    let range = document.createElement('input')
    range.type = 'range'
    document.body.append(range)
    let unlock = lockScroll()
    let supportsOrient = CSS.supports('-moz-appearance', 'none')
    try {
      range.setAttribute('orient', 'vertical')
      expect(drag(range, 0, 50).defaultPrevented).toBe(!supportsOrient)
      expect(drag(range, 50, 0).defaultPrevented).toBe(supportsOrient)
      range.style.writingMode = 'vertical-lr'
      range.setAttribute('orient', 'horizontal')
      expect(drag(range, 50, 0).defaultPrevented).toBe(!supportsOrient)
      expect(drag(range, 0, 50).defaultPrevented).toBe(supportsOrient)
      range.setAttribute('orient', 'block')
      expect(drag(range, 50, 0).defaultPrevented).toBe(!supportsOrient)
      expect(drag(range, 0, 50).defaultPrevented).toBe(supportsOrient)
    } finally {
      unlock()
    }
  })

  it('does not cancel a horizontal range input drag when the finger shifts vertically', () => {
    let range = appendElement(document.body, 'input', 'width: 200px; height: 20px')
    range.setAttribute('type', 'range')
    let unlock = lockScroll()
    try {
      dispatchTouch('touchstart', range, [200, 200])
      expect(dispatchTouch('touchmove', range, [250, 202]).defaultPrevented).toBe(false)
      expect(dispatchTouch('touchmove', range, [250, 204]).defaultPrevented).toBe(false)
      expect(dispatchTouch('touchmove', range, [270, 204]).defaultPrevented).toBe(false)
      expect(dispatchTouch('touchmove', range, [240, 204]).defaultPrevented).toBe(false)
      expect(dispatchTouch('touchmove', range, [200, 200]).defaultPrevented).toBe(false)
      expect(dispatchTouch('touchmove', range, [180, 198]).defaultPrevented).toBe(false)
      dispatchTouch('touchend', range)
      expect(drag(range, 5, -50).defaultPrevented).toBe(true)
    } finally {
      unlock()
    }
  })

  it('does not cancel a vertical range input drag when the finger shifts horizontally', () => {
    let range = appendElement(
      document.body,
      'input',
      'writing-mode: vertical-lr; width: 20px; height: 200px',
    )
    range.setAttribute('type', 'range')
    let unlock = lockScroll()
    try {
      dispatchTouch('touchstart', range, [200, 200])
      expect(dispatchTouch('touchmove', range, [202, 250]).defaultPrevented).toBe(false)
      expect(dispatchTouch('touchmove', range, [204, 250]).defaultPrevented).toBe(false)
      expect(dispatchTouch('touchmove', range, [204, 270]).defaultPrevented).toBe(false)
      expect(dispatchTouch('touchmove', range, [204, 240]).defaultPrevented).toBe(false)
      expect(dispatchTouch('touchmove', range, [200, 200]).defaultPrevented).toBe(false)
      expect(dispatchTouch('touchmove', range, [198, 180]).defaultPrevented).toBe(false)
      dispatchTouch('touchend', range)
      expect(drag(range, -50, 5).defaultPrevented).toBe(true)
    } finally {
      unlock()
    }
  })

  it('does not cancel drags that start on selected text', () => {
    let selected = appendElement(document.body, 'p')
    selected.textContent = 'Selected text'
    let other = appendElement(document.body, 'p')
    other.textContent = 'Other text'
    let unlock = lockScroll()

    getSelection()!.selectAllChildren(selected)

    expect(drag(selected, 50, 0).defaultPrevented).toBe(false)
    expect(drag(other, 50, 0).defaultPrevented).toBe(true)

    unlock()
  })

  it('does not cancel an input drag when it is focused and has selected text', () => {
    let input = appendElement(document.body, 'input') as HTMLInputElement
    input.value = 'Selected text'
    let unlock = lockScroll()

    input.focus()
    input.setSelectionRange(0, 8)
    expect(drag(input, 50, 0).defaultPrevented).toBe(false)

    input.setSelectionRange(8, 8)
    expect(drag(input, 50, 0).defaultPrevented).toBe(true)

    unlock()
  })

  it('does not cancel a textarea drag when it is focused and has selected text', () => {
    let textarea = document.createElement('textarea')
    textarea.value = 'Selected text'
    document.body.append(textarea)
    let unlock = lockScroll()
    try {
      textarea.focus()
      textarea.setSelectionRange(0, 8)
      expect(drag(textarea, 0, 50).defaultPrevented).toBe(false)
      textarea.setSelectionRange(8, 8)
      expect(drag(textarea, 0, 50).defaultPrevented).toBe(true)
      textarea.setSelectionRange(0, 8)
      textarea.blur()
      expect(drag(textarea, 0, 50).defaultPrevented).toBe(true)
    } finally {
      unlock()
    }
  })

  it('does not cancel a stationary touchmove after cancelling a drag', () => {
    let target = appendElement(document.body, 'div')
    let unlock = lockScroll()
    try {
      dispatchTouch('touchstart', target, [200, 200])
      expect(dispatchTouch('touchmove', target, [200, 250]).defaultPrevented).toBe(true)
      expect(dispatchTouch('touchmove', target, [200, 250]).defaultPrevented).toBe(false)
    } finally {
      unlock()
    }
  })

  it('does not cancel a reversed drag after a noncancelable touchmove', () => {
    let { scroller, content } = appendScroller(document.body, 'overflow-x: hidden')
    let unlock = lockScroll()
    try {
      dispatchTouch('touchstart', content, [200, 200])
      let move = Object.assign(new Event('touchmove', { bubbles: true, composed: true }), {
        touches: [{ clientX: 200, clientY: 150 }],
      })
      content.dispatchEvent(move)
      expect(move.defaultPrevented).toBe(false)
      scroller.scrollTop = 300
      expect(dispatchTouch('touchmove', content, [200, 175]).defaultPrevented).toBe(false)
    } finally {
      unlock()
    }
  })

  it('ignores touchmove events with no touches', () => {
    let target = appendElement(document.body, 'div')
    let unlock = lockScroll()
    let errors: ErrorEvent[] = []
    function onError(event: ErrorEvent) {
      errors.push(event)
      event.preventDefault()
    }
    window.addEventListener('error', onError)
    try {
      dispatchTouch('touchstart', target, [200, 200])
      expect(dispatchTouch('touchmove', target).defaultPrevented).toBe(false)
      expect(errors.length).toBe(0)
      dispatchTouch('touchcancel', target)
      expect(drag(target, 0, -50).defaultPrevented).toBe(true)
    } finally {
      window.removeEventListener('error', onError)
      unlock()
    }
  })

  it('cancels touch drags until all scroll locks are released', () => {
    let target = appendElement(document.body, 'div')
    let unlockFirst = lockScroll()
    let unlockSecond = lockScroll()

    unlockFirst()
    expect(drag(target, 0, -50).defaultPrevented).toBe(true)

    unlockSecond()
    expect(drag(target, 0, -50).defaultPrevented).toBe(false)
  })

  it('keeps iframe touch scrolling locked when the main document is unlocked', () => {
    let frame = document.createElement('iframe')
    document.body.append(frame)
    let doc = frame.contentDocument
    if (!doc) throw new Error('Missing frame document')
    let target = appendElement(document.body, 'div')
    let frameTarget = appendElement(doc.body, 'div')
    let unlock = lockScroll()
    let unlockFrame = lockScroll(doc)
    try {
      expect(drag(target, 0, -50).defaultPrevented).toBe(true)
      expect(drag(frameTarget, 0, -50).defaultPrevented).toBe(true)
      unlock()
      expect(drag(target, 0, -50).defaultPrevented).toBe(false)
      expect(drag(frameTarget, 0, -50).defaultPrevented).toBe(true)
      unlockFrame()
      expect(drag(frameTarget, 0, -50).defaultPrevented).toBe(false)
    } finally {
      unlock()
      unlockFrame()
      frame.remove()
    }
  })

  it('cancels each touchmove only once when locks overlap or are acquired again', () => {
    let target = appendElement(document.body, 'div')
    let unlockFirst = lockScroll()
    let unlockSecond = lockScroll()
    try {
      dispatchTouch('touchstart', target, [200, 200])
      let move = Object.assign(new Event('touchmove', { bubbles: true, cancelable: true }), {
        touches: [{ clientX: 200, clientY: 150 }],
      })
      let preventDefault = move.preventDefault.bind(move)
      let spy = mock.method(move, 'preventDefault', preventDefault)
      target.dispatchEvent(move)
      expect(move.defaultPrevented).toBe(true)
      expect(spy).toHaveBeenCalledTimes(1)
      unlockSecond()
      unlockFirst()
      unlockFirst()
      let unlockAgain = lockScroll()
      try {
        dispatchTouch('touchstart', target, [200, 200])
        target.dispatchEvent(move)
        expect(spy).toHaveBeenCalledTimes(2)
      } finally {
        unlockAgain()
      }
      target.dispatchEvent(move)
      expect(spy).toHaveBeenCalledTimes(2)
      spy.mock.restore!()
    } finally {
      unlockFirst()
      unlockSecond()
    }
  })
})
