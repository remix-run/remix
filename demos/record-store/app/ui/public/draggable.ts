import { createMixin } from 'remix/component'

// Candidate for `@remix-run/ui`; keep this module free of record-store specifics.

/**
 * Where a dragged element sits within the range it can move: `0` is the left/top limit and `1`
 * is the right/bottom limit. Relative positions stay sensible when the viewport resizes.
 */
export interface DragPosition {
  x: number
  y: number
}

/**
 * Options for the {@link draggable} mixin.
 */
export interface DraggableOptions {
  /**
   * Selector for the descendant that starts pointer drags and takes keyboard moves. Give it
   * `touch-action: none` so touch drags do not scroll the page. Defaults to the element itself.
   */
  handle?: string
  /** Leaves the element at its CSS position and ignores input while `true`. */
  disabled?: boolean
  /** Distance kept between the element and each viewport edge, in pixels. Defaults to `16`. */
  margin?: number
  /** Arrow key step in pixels; Shift multiplies it by 4. Defaults to `16`. */
  step?: number
  /** Position applied when the element is inserted, or `null` for its CSS position. */
  initialPosition?: DragPosition | null
  /** Called after a drag or keyboard move, and with `null` after a reset. */
  onChange?: (position: DragPosition | null) => void
}

/**
 * Lets users move a fixed-position element around the viewport with a pointer or the keyboard.
 *
 * The element keeps its CSS position as its home. Moves are applied with the CSSOM `translate`
 * property, so they work under a CSP that forbids style attributes, and are clamped inside the
 * viewport, including after resizes. Arrow keys on the handle move the element, `Home` or a
 * double-click returns it home, and the handle has `data-dragging` while a pointer drag is active.
 *
 * @param options Drag handle, limits, and position callbacks.
 * @returns A mixin descriptor for the element that moves.
 *
 * @example
 * ```tsx
 * <aside mix={draggable({ handle: '[data-drag-handle]', onChange: savePosition })}>
 *   <button type="button" data-drag-handle aria-label="Move panel" />
 * </aside>
 * ```
 */
export const draggable = createMixin<HTMLElement, [options?: DraggableOptions]>(
  (handle) => {
    let options: DraggableOptions = {}
    let node: HTMLElement | null = null
    let position: DragPosition | null = null
    let initialized = false
    let offsetX = 0
    let offsetY = 0
    let drag: {
      pointerId: number
      handle: Element
      startX: number
      startY: number
      startOffsetX: number
      startOffsetY: number
      moved: boolean
    } | null = null

    // Offsets that keep the element inside the viewport, measured from its CSS position.
    function getRange(element: HTMLElement) {
      let rect = element.getBoundingClientRect()
      // Discount our own offset and any transform translation, such as an entrance animation, so
      // the home position is measured where the element settles.
      let transform = new DOMMatrixReadOnly(getComputedStyle(element).transform)
      let homeLeft = rect.left - offsetX - transform.e
      let homeTop = rect.top - offsetY - transform.f
      let margin = options.margin ?? 16
      let minX = margin - homeLeft
      let minY = margin - homeTop
      return {
        minX,
        minY,
        maxX: Math.max(minX, window.innerWidth - margin - rect.width - homeLeft),
        maxY: Math.max(minY, window.innerHeight - margin - rect.height - homeTop),
      }
    }

    function moveTo(x: number, y: number) {
      if (!node) return
      let range = getRange(node)
      offsetX = Math.round(Math.min(range.maxX, Math.max(range.minX, x)))
      offsetY = Math.round(Math.min(range.maxY, Math.max(range.minY, y)))
      node.style.translate = `${offsetX}px ${offsetY}px`
      position = {
        x: range.maxX > range.minX ? (offsetX - range.minX) / (range.maxX - range.minX) : 0,
        y: range.maxY > range.minY ? (offsetY - range.minY) / (range.maxY - range.minY) : 0,
      }
    }

    function goHome() {
      offsetX = 0
      offsetY = 0
      if (node) node.style.translate = ''
    }

    function applyPosition() {
      if (!node) return
      if (options.disabled || !position) {
        goHome()
        return
      }
      let saved = position
      let range = getRange(node)
      moveTo(
        range.minX + saved.x * (range.maxX - range.minX),
        range.minY + saved.y * (range.maxY - range.minY),
      )
    }

    function reset() {
      position = null
      goHome()
      options.onChange?.(null)
    }

    function findHandle(target: EventTarget | null) {
      if (!node || !(target instanceof Element)) return null
      if (!options.handle) return node
      let match = target.closest(options.handle)
      return match && node.contains(match) ? match : null
    }

    handle.addEventListener('insert', (event) => {
      node = event.node
      let { signal } = handle

      node.addEventListener(
        'pointerdown',
        (event) => {
          let dragHandle = findHandle(event.target)
          if (options.disabled || !dragHandle || event.button !== 0 || !event.isPrimary) return
          dragHandle.setPointerCapture(event.pointerId)
          dragHandle.setAttribute('data-dragging', '')
          drag = {
            pointerId: event.pointerId,
            handle: dragHandle,
            startX: event.clientX,
            startY: event.clientY,
            startOffsetX: offsetX,
            startOffsetY: offsetY,
            moved: false,
          }
        },
        { signal },
      )

      node.addEventListener(
        'pointermove',
        (event) => {
          if (!drag || event.pointerId !== drag.pointerId || options.disabled) return
          let dx = event.clientX - drag.startX
          let dy = event.clientY - drag.startY
          if (Math.abs(dx) > 1 || Math.abs(dy) > 1) drag.moved = true
          moveTo(drag.startOffsetX + dx, drag.startOffsetY + dy)
        },
        { signal },
      )

      function finishDrag(event: PointerEvent) {
        if (!drag || event.pointerId !== drag.pointerId) return
        let { handle: dragHandle, moved } = drag
        drag = null
        if (dragHandle.hasPointerCapture(event.pointerId)) {
          dragHandle.releasePointerCapture(event.pointerId)
        }
        dragHandle.removeAttribute('data-dragging')
        if (moved && !options.disabled) options.onChange?.(position)
      }
      node.addEventListener('pointerup', finishDrag, { signal })
      node.addEventListener('pointercancel', finishDrag, { signal })

      node.addEventListener(
        'dblclick',
        (event) => {
          if (!options.disabled && findHandle(event.target)) reset()
        },
        { signal },
      )

      node.addEventListener(
        'keydown',
        (event) => {
          if (options.disabled || !findHandle(event.target)) return
          if (event.key === 'Home') {
            event.preventDefault()
            reset()
            return
          }
          let step = (options.step ?? 16) * (event.shiftKey ? 4 : 1)
          let dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
          let dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
          if (dx === 0 && dy === 0) return
          event.preventDefault()
          moveTo(offsetX + dx, offsetY + dy)
          options.onChange?.(position)
        },
        { signal },
      )

      window.addEventListener('resize', applyPosition, { signal })
      applyPosition()
    })

    return (nextOptions = {}) => {
      let wasDisabled = options.disabled
      options = nextOptions
      if (!initialized) {
        initialized = true
        position = options.initialPosition ?? null
      }
      if (wasDisabled !== options.disabled) applyPosition()
    }
  },
  { ssr: false },
)
