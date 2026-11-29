type ScrollLockState = {
  count: number
  stylesheet: CSSStyleSheet
  touchListeners: AbortController
  scrollX: number
  scrollY: number
}

const scrollLocks = new WeakMap<Document, ScrollLockState>()

export function lockScroll(targetDocument: Document | undefined = globalThis.document): () => void {
  if (!targetDocument?.body || !targetDocument.defaultView) {
    return () => {}
  }

  let document = targetDocument
  let documentElement = document.documentElement
  let view = document.defaultView!
  let state = scrollLocks.get(document)

  if (!state) {
    let scrollX = view.scrollX
    let scrollY = view.scrollY
    let scrollbarWidth =
      documentElement.clientWidth > 0
        ? Math.max(view.innerWidth - documentElement.clientWidth, 0)
        : 0
    let computedScrollbarGutter = view.getComputedStyle(documentElement).scrollbarGutter

    // Keep the lock outside replaceable <html> attributes. An important layered rule beats
    // normal inline overflow and unlayered application rules.
    let stylesheet = new view.CSSStyleSheet()
    stylesheet.replaceSync(
      `@layer rmx { :root { overflow: hidden !important;${
        scrollbarWidth > 0 && computedScrollbarGutter === 'auto'
          ? ' scrollbar-gutter: stable !important;'
          : ''
      } } }`,
    )
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, stylesheet]

    let touchListeners = new AbortController()
    preventTouchScroll(document, touchListeners.signal)

    state = { count: 0, stylesheet, touchListeners, scrollX, scrollY }
    scrollLocks.set(document, state)
  }

  state.count++

  let unlocked = false

  return () => {
    if (unlocked) {
      return
    }

    unlocked = true

    let currentState = scrollLocks.get(document)
    if (!currentState) {
      return
    }

    currentState.count--
    if (currentState.count > 0) {
      return
    }

    scrollLocks.delete(document)

    currentState.touchListeners.abort()
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
      (stylesheet) => stylesheet !== currentState.stylesheet,
    )
    view.scrollTo(currentState.scrollX, currentState.scrollY)
  }
}

// On iOS, `overflow: hidden` on the root does not stop touch scrolling of the page once the user
// has scrolled it, while the keyboard is open, or while it is zoomed, so the lock also cancels
// touch drags that would scroll the page. Drags that an element inside the page scrolls are left
// to the browser, as with a wheel or trackpad.
function preventTouchScroll(document: Document, signal: AbortSignal) {
  let view = document.defaultView!
  let startX = 0
  let startY = 0
  let previousX = 0
  let previousY = 0

  function trackTouch(event: TouchEvent) {
    if (event.touches.length === 1) {
      startX = previousX = event.touches[0].clientX
      startY = previousY = event.touches[0].clientY
    }
  }

  document.addEventListener('touchstart', trackTouch, { capture: true, passive: true, signal })
  // A finger that stays down after a pinch drags from where it is now.
  document.addEventListener('touchend', trackTouch, { capture: true, passive: true, signal })
  document.addEventListener('touchcancel', trackTouch, { capture: true, passive: true, signal })
  document.addEventListener(
    'touchmove',
    (event) => {
      let touch = event.touches.length === 1 ? event.touches[0] : undefined
      if (!touch) return

      let deltaX = touch.clientX - previousX
      let deltaY = touch.clientY - previousY
      // Direction follows each move, even after cancellation or a native-only gesture.
      previousX = touch.clientX
      previousY = touch.clientY

      if (
        // Pinch-zoom must keep working, and a zoomed page must stay pannable.
        (view.visualViewport?.scale ?? 1) > 1 ||
        // Scrolling has already started and can no longer be stopped.
        !event.cancelable
      ) {
        return
      }

      if (deltaX === 0 && deltaY === 0) return

      let path = event.composedPath()
      // Classify native drags from the start so perpendicular jitter stays exempt.
      if (
        path[0] instanceof view.Element &&
        adjustsWithDrag(path[0], touch.clientX - startX, touch.clientY - startY)
      ) {
        return
      }

      for (let target of path) {
        if (target === document.body) break
        if (target instanceof view.Element && scrollsWithDrag(target, deltaX, deltaY)) return
      }

      event.preventDefault()
    },
    { capture: true, passive: false, signal },
  )
}

// Cancelling a drag also stops iOS from moving a range input's thumb or a text selection handle
// with it, so those drags are left alone.
function adjustsWithDrag(target: Element, deltaX: number, deltaY: number) {
  let view = target.ownerDocument.defaultView!

  if (target instanceof view.HTMLInputElement && target.type === 'range') {
    if (deltaX === 0 && deltaY === 0) return true
    // Only along the track. A drag across it does not move the thumb and would scroll the page.
    let style = view.getComputedStyle(target)
    let horizontal = style.writingMode === 'horizontal-tb' && style.appearance !== 'slider-vertical'
    // Firefox's legacy orient attribute overrides the CSS writing mode.
    if (view.CSS.supports('-moz-appearance', 'none')) {
      let orient = target.getAttribute('orient')
      if (orient === 'horizontal') horizontal = true
      else if (orient === 'vertical') horizontal = false
      else if (orient === 'block') horizontal = style.writingMode !== 'horizontal-tb'
    }
    return Math.abs(deltaX) > Math.abs(deltaY) === horizontal
  }

  if (target instanceof view.HTMLInputElement || target instanceof view.HTMLTextAreaElement) {
    return target.matches(':focus') && target.selectionStart !== target.selectionEnd
  }

  let selection = view.getSelection()
  return selection != null && !selection.isCollapsed && selection.containsNode(target, true)
}

function scrollsWithDrag(element: Element, deltaX: number, deltaY: number) {
  let style = element.ownerDocument.defaultView!.getComputedStyle(element)
  let flexDirection = style.display.endsWith('flex') ? style.flexDirection : ''
  let horizontal = style.writingMode === 'horizontal-tb'
  let inlineReversed = (style.direction === 'rtl') !== (style.writingMode === 'sideways-lr')
  return (
    axisScrollsWithDrag(
      style.overflowX,
      element.scrollLeft,
      element.scrollWidth - element.clientWidth,
      deltaX,
      horizontal
        ? inlineReversed !== (flexDirection === 'row-reverse')
        : style.writingMode.endsWith('-rl') !== (flexDirection === 'column-reverse'),
    ) ||
    axisScrollsWithDrag(
      style.overflowY,
      element.scrollTop,
      element.scrollHeight - element.clientHeight,
      deltaY,
      horizontal
        ? flexDirection === 'column-reverse'
        : inlineReversed !== (flexDirection === 'row-reverse'),
    )
  )
}

// A drag scrolls an axis when content is hidden on the side the finger moves away from. Scroll
// offsets run from 0 to `max`, or from `-max` to 0 when content overflows toward the start edge
// (RTL, writing modes, reversed flex directions), which `reversed` can only tell apart at offset 0.
function axisScrollsWithDrag(
  overflow: string,
  offset: number,
  max: number,
  delta: number,
  reversed: boolean,
) {
  if (delta === 0 || max < 1 || (overflow !== 'auto' && overflow !== 'scroll')) return false
  let hiddenBefore = offset < 0 || (offset === 0 && reversed) ? offset + max : offset
  return delta > 0 ? hiddenBefore >= 1 : max - hiddenBefore >= 1
}
