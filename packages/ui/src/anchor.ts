type ExtendedAnchorPlacement =
  | 'top'
  | 'top-start'
  | 'top-end'
  | 'bottom'
  | 'bottom-start'
  | 'bottom-end'
  | 'left'
  | 'left-start'
  | 'left-end'
  | 'right'
  | 'right-start'
  | 'right-end'

/**
 * Main-side and top/bottom edge alignments. `AnchorOptions` also accepts left/right edge alignments.
 */
export type AnchorPlacement =
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'top-start'
  | 'top-end'
  | 'bottom-start'
  | 'bottom-end'

type AnchorOffsetValue = number | ((floating: HTMLElement) => number)

/**
 * Viewport coordinates used as an anchor instead of an element.
 */
export interface AnchorPoint {
  /** Anchor rectangle height in pixels (defaults to `0`). */
  height?: number
  /** Anchor rectangle width in pixels (defaults to `0`). */
  width?: number
  /** Horizontal position in viewport pixels, such as `PointerEvent.clientX`. */
  x: number
  /** Vertical position in viewport pixels, such as `PointerEvent.clientY`. */
  y: number
}

/**
 * Element or viewport rectangle against which a floating element is positioned.
 */
export type AnchorTarget = HTMLElement | AnchorPoint

/**
 * Placement and offsets used by {@link anchor}.
 */
export type AnchorOptions = {
  /** Preferred side and alignment, flipped when that improves viewport fit (defaults to `'bottom'`). */
  placement?: ExtendedAnchorPlacement
  /**
   * Keep the resolved placement across updates while it still fits, flipping again only if it
   * overflows. Resets on the next `anchor()` call (defaults to `false`).
   */
  preferStablePlacement?: boolean
  /** Align inside the anchor's edge instead of outside it (defaults to `false`). */
  inset?: boolean
  /** Selector for a descendant of the floating element to align against the anchor. */
  relativeTo?: string
  /** Distance in pixels along the placement axis, or a callback computing it (defaults to `0`). */
  offset?: AnchorOffsetValue
  /** Additional horizontal offset in pixels, or a callback computing it (defaults to `0`). */
  offsetX?: AnchorOffsetValue
  /** Additional vertical offset in pixels, or a callback computing it (defaults to `0`). */
  offsetY?: AnchorOffsetValue
}

const viewportPaddingPx = 16

function isHorizontalPlacement(placement: ExtendedAnchorPlacement) {
  return placement.startsWith('left') || placement.startsWith('right')
}

function isVerticalPlacement(placement: ExtendedAnchorPlacement) {
  return placement.startsWith('top') || placement.startsWith('bottom')
}

function constrainToAxis(
  desiredPosition: number,
  elementSize: number,
  minBound: number,
  maxBound: number,
) {
  let elementEnd = desiredPosition + elementSize

  if (elementEnd > maxBound) {
    desiredPosition -= elementEnd - maxBound
  }

  if (desiredPosition < minBound) {
    desiredPosition = minBound
  }

  return desiredPosition
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max)
}

function getConstrainedPositionRange(elementSize: number, minBound: number, maxBound: number) {
  return {
    min: minBound,
    max: Math.max(minBound, maxBound - elementSize),
  }
}

function getOffScreenStatus(
  anchorRect: DOMRect,
  axis: 'horizontal' | 'vertical',
): 'before' | 'after' | 'visible' {
  if (axis === 'horizontal') {
    if (anchorRect.right <= 0) return 'before'
    if (anchorRect.left >= window.innerWidth) return 'after'
    return 'visible'
  }

  if (anchorRect.bottom <= 0) return 'before'
  if (anchorRect.top >= window.innerHeight) return 'after'
  return 'visible'
}

function applyOffset(
  position: { top: number; left: number },
  placement: ExtendedAnchorPlacement,
  offset: number,
  offsetX = 0,
  offsetY = 0,
) {
  if (offset === 0 && offsetX === 0 && offsetY === 0) {
    return position
  }

  let { top, left } = position

  if (placement.startsWith('top')) {
    top -= offset
  } else if (placement.startsWith('bottom')) {
    top += offset
  } else if (placement.startsWith('left')) {
    left -= offset
  } else if (placement.startsWith('right')) {
    left += offset
  }

  left += offsetX
  top += offsetY

  return { top, left }
}

function resolveOffsetValue(offset: AnchorOffsetValue | undefined, floating: HTMLElement) {
  if (typeof offset === 'function') {
    return offset(floating)
  }

  return offset ?? 0
}

function isAnchorPoint(value: unknown): value is AnchorPoint {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  if (!('x' in value) || !('y' in value)) {
    return false
  }

  let width = 'width' in value ? value.width : undefined
  let height = 'height' in value ? value.height : undefined

  return (
    typeof value.x === 'number' &&
    typeof value.y === 'number' &&
    (width === undefined || typeof width === 'number') &&
    (height === undefined || typeof height === 'number')
  )
}

function readAnchorRect(anchorTarget: AnchorTarget) {
  if (anchorTarget instanceof HTMLElement) {
    return anchorTarget.getBoundingClientRect()
  }

  return new DOMRect(
    anchorTarget.x,
    anchorTarget.y,
    anchorTarget.width ?? 0,
    anchorTarget.height ?? 0,
  )
}

function calculatePosition(
  placement: ExtendedAnchorPlacement,
  anchorRect: DOMRect,
  floatingWidth: number,
  floatingHeight: number,
  inset = false,
) {
  let top = anchorRect.bottom
  let left = anchorRect.left + (anchorRect.width - floatingWidth) / 2

  if (placement === 'bottom-start') {
    left = anchorRect.left
  } else if (placement === 'bottom-end') {
    left = anchorRect.right - floatingWidth
  } else if (placement === 'top') {
    top = anchorRect.top - floatingHeight
  } else if (placement === 'top-start') {
    top = anchorRect.top - floatingHeight
    left = anchorRect.left
  } else if (placement === 'top-end') {
    top = anchorRect.top - floatingHeight
    left = anchorRect.right - floatingWidth
  } else if (placement === 'left') {
    top = anchorRect.top + (anchorRect.height - floatingHeight) / 2
    left = anchorRect.left - floatingWidth
  } else if (placement === 'left-start') {
    top = anchorRect.top
    left = anchorRect.left - floatingWidth
  } else if (placement === 'left-end') {
    top = anchorRect.bottom - floatingHeight
    left = anchorRect.left - floatingWidth
  } else if (placement === 'right') {
    top = anchorRect.top + (anchorRect.height - floatingHeight) / 2
    left = anchorRect.right
  } else if (placement === 'right-start') {
    top = anchorRect.top
    left = anchorRect.right
  } else if (placement === 'right-end') {
    top = anchorRect.bottom - floatingHeight
    left = anchorRect.right
  }

  if (inset) {
    if (placement.startsWith('bottom')) {
      top = anchorRect.bottom - floatingHeight
    } else if (placement.startsWith('top')) {
      top = anchorRect.top
    } else if (placement.startsWith('left')) {
      left = anchorRect.left
    } else if (placement.startsWith('right')) {
      left = anchorRect.right - floatingWidth
    }
  }

  return { top, left }
}

function isScrollableOverflow(value: string) {
  return value === 'auto' || value === 'scroll' || value === 'overlay'
}

function getRelativeScrollContainer(floating: HTMLElement, relativeElement: HTMLElement) {
  let current: HTMLElement | null = relativeElement.parentElement

  while (current && current !== floating) {
    let style = getComputedStyle(current)
    if (isScrollableOverflow(style.overflowX) || isScrollableOverflow(style.overflowY)) {
      return current
    }
    current = current.parentElement
  }

  return floating
}

function readFloatingDimensions(floating: HTMLElement, relativeTo?: string) {
  let relativeElement = relativeTo ? floating.querySelector(relativeTo) : null
  if (relativeElement && !(relativeElement instanceof HTMLElement)) {
    relativeElement = null
  }

  let scrollContainer = relativeElement
    ? getRelativeScrollContainer(floating, relativeElement)
    : floating
  let relativeOffsetX: number | null = null
  let relativeOffsetY: number | null = null
  let scrollContainerOffsetX = 0
  let scrollContainerOffsetY = 0

  if (relativeElement instanceof HTMLElement) {
    let floatingRect = floating.getBoundingClientRect()
    let scrollContainerRect = scrollContainer.getBoundingClientRect()
    let relativeRect = relativeElement.getBoundingClientRect()
    scrollContainerOffsetX = scrollContainerRect.left - floatingRect.left
    scrollContainerOffsetY = scrollContainerRect.top - floatingRect.top
    relativeOffsetX = relativeRect.left - scrollContainerRect.left + scrollContainer.scrollLeft
    relativeOffsetY = relativeRect.top - scrollContainerRect.top + scrollContainer.scrollTop
  }

  return {
    width: floating.offsetWidth,
    height: floating.offsetHeight,
    scrollContainer,
    scrollContainerOffsetX,
    scrollContainerOffsetY,
    scrollViewportWidth: scrollContainer.offsetWidth,
    scrollViewportHeight: scrollContainer.offsetHeight,
    scrollWidth: Math.max(scrollContainer.scrollWidth, scrollContainer.offsetWidth),
    scrollHeight: Math.max(scrollContainer.scrollHeight, scrollContainer.offsetHeight),
    relativeWidth: relativeElement instanceof HTMLElement ? relativeElement.offsetWidth : null,
    relativeHeight: relativeElement instanceof HTMLElement ? relativeElement.offsetHeight : null,
    relativeElement,
    relativeOffsetX,
    relativeOffsetY,
  }
}

function getFloatingDimensions(
  floating: HTMLElement,
  relativeTo?: string,
  { ignoreInlineMaxSize = false }: { ignoreInlineMaxSize?: boolean } = {},
) {
  let originalPosition = floating.style.position
  let originalLeft = floating.style.left
  let originalDisplay = floating.style.display
  let originalMaxWidth = floating.style.maxWidth
  let originalMaxHeight = floating.style.maxHeight

  if (ignoreInlineMaxSize) {
    floating.style.maxWidth = ''
    floating.style.maxHeight = ''
  }

  let needsTemporaryLayout = floating.offsetWidth === 0
  if (needsTemporaryLayout) {
    floating.style.position = 'absolute'
    floating.style.left = '-9999px'
    floating.style.display = 'block'
  }

  let dimensions = readFloatingDimensions(floating, relativeTo)

  if (needsTemporaryLayout) {
    floating.style.position = originalPosition
    floating.style.left = originalLeft
    floating.style.display = originalDisplay
  }

  if (ignoreInlineMaxSize) {
    floating.style.maxWidth = originalMaxWidth
    floating.style.maxHeight = originalMaxHeight
  }

  return dimensions
}

type FloatingDimensions = ReturnType<typeof getFloatingDimensions>

function getClientViewportBounds(padding = 0) {
  return {
    left: padding,
    top: padding,
    right: window.innerWidth - padding,
    bottom: window.innerHeight - padding,
  }
}

function getDocumentViewportBounds(isFixed: boolean, padding = 0) {
  if (isFixed) {
    return getClientViewportBounds(padding)
  }

  return {
    left: window.scrollX + padding,
    top: window.scrollY + padding,
    right: window.scrollX + window.innerWidth - padding,
    bottom: window.scrollY + window.innerHeight - padding,
  }
}

function getOverflowAmount(
  bounds: { left: number; top: number; right: number; bottom: number },
  viewport: { left: number; top: number; right: number; bottom: number },
) {
  return (
    Math.max(viewport.left - bounds.left, 0) +
    Math.max(bounds.right - viewport.right, 0) +
    Math.max(viewport.top - bounds.top, 0) +
    Math.max(bounds.bottom - viewport.bottom, 0)
  )
}

function hasRectChanged(currentRect: DOMRect, previousRect: DOMRect, minimumChange = 1) {
  return (
    Math.abs(currentRect.top - previousRect.top) >= minimumChange ||
    Math.abs(currentRect.left - previousRect.left) >= minimumChange ||
    Math.abs(currentRect.right - previousRect.right) >= minimumChange ||
    Math.abs(currentRect.bottom - previousRect.bottom) >= minimumChange
  )
}

function hasNullableNumberChanged(current: number | null, previous: number | null) {
  if (current === null || previous === null) {
    return current !== previous
  }

  return Math.abs(current - previous) >= 1
}

function hasFloatingDimensionsChanged(
  currentDimensions: FloatingDimensions,
  previousDimensions: FloatingDimensions,
) {
  return (
    Math.abs(currentDimensions.width - previousDimensions.width) >= 1 ||
    Math.abs(currentDimensions.height - previousDimensions.height) >= 1 ||
    Math.abs(currentDimensions.scrollViewportWidth - previousDimensions.scrollViewportWidth) >= 1 ||
    Math.abs(currentDimensions.scrollViewportHeight - previousDimensions.scrollViewportHeight) >=
      1 ||
    Math.abs(currentDimensions.scrollWidth - previousDimensions.scrollWidth) >= 1 ||
    Math.abs(currentDimensions.scrollHeight - previousDimensions.scrollHeight) >= 1 ||
    Math.abs(
      currentDimensions.scrollContainerOffsetX - previousDimensions.scrollContainerOffsetX,
    ) >= 1 ||
    Math.abs(
      currentDimensions.scrollContainerOffsetY - previousDimensions.scrollContainerOffsetY,
    ) >= 1 ||
    hasNullableNumberChanged(currentDimensions.relativeWidth, previousDimensions.relativeWidth) ||
    hasNullableNumberChanged(currentDimensions.relativeHeight, previousDimensions.relativeHeight) ||
    hasNullableNumberChanged(
      currentDimensions.relativeOffsetX,
      previousDimensions.relativeOffsetX,
    ) ||
    hasNullableNumberChanged(currentDimensions.relativeOffsetY, previousDimensions.relativeOffsetY)
  )
}

function getOppositePlacement(placement: ExtendedAnchorPlacement): ExtendedAnchorPlacement {
  let opposites: Record<ExtendedAnchorPlacement, ExtendedAnchorPlacement> = {
    top: 'bottom',
    'top-start': 'bottom-start',
    'top-end': 'bottom-end',
    bottom: 'top',
    'bottom-start': 'top-start',
    'bottom-end': 'top-end',
    left: 'right',
    'left-start': 'right-start',
    'left-end': 'right-end',
    right: 'left',
    'right-start': 'left-start',
    'right-end': 'left-end',
  }

  return opposites[placement]
}

function calculateFloatingBounds(
  placement: ExtendedAnchorPlacement,
  anchorRect: DOMRect,
  placementWidth: number,
  placementHeight: number,
  collisionWidth: number,
  collisionHeight: number,
  inset: boolean,
  offset: number,
  offsetX: number,
  offsetY: number,
  relativeOffsetX?: number | null,
  relativeOffsetY?: number | null,
) {
  let position = calculatePosition(placement, anchorRect, placementWidth, placementHeight, inset)
  position = applyOffset(position, placement, offset, offsetX, offsetY)

  if (relativeOffsetX !== null && relativeOffsetX !== undefined) {
    position.left -= relativeOffsetX
  }

  if (relativeOffsetY !== null && relativeOffsetY !== undefined) {
    position.top -= relativeOffsetY
  }

  return {
    top: position.top,
    left: position.left,
    right: position.left + collisionWidth,
    bottom: position.top + collisionHeight,
  }
}

function getPlacementScore(
  placement: ExtendedAnchorPlacement,
  anchorRect: DOMRect,
  placementWidth: number,
  placementHeight: number,
  collisionWidth: number,
  collisionHeight: number,
  inset: boolean,
  offset: number,
  offsetX: number,
  offsetY: number,
  relativeOffsetX?: number | null,
  relativeOffsetY?: number | null,
) {
  let viewport = getClientViewportBounds(viewportPaddingPx)

  let bounds = calculateFloatingBounds(
    placement,
    anchorRect,
    placementWidth,
    placementHeight,
    collisionWidth,
    collisionHeight,
    inset,
    offset,
    offsetX,
    offsetY,
    relativeOffsetX,
    relativeOffsetY,
  )

  let constraints = {
    leftOk: bounds.left >= viewport.left,
    rightOk: bounds.right <= viewport.right,
    topOk: bounds.top >= viewport.top,
    bottomOk: bounds.bottom <= viewport.bottom,
  }

  let total = Object.values(constraints).filter(Boolean).length

  return {
    overflow: getOverflowAmount(bounds, viewport),
    total,
    perfect: total === 4,
  }
}

function getFlippedPlacement(
  placement: ExtendedAnchorPlacement,
  anchorRect: DOMRect,
  placementWidth: number,
  placementHeight: number,
  collisionWidth: number,
  collisionHeight: number,
  isFixed: boolean,
  inset: boolean,
  offset: number,
  offsetX: number,
  offsetY: number,
  relativeOffsetX?: number | null,
  relativeOffsetY?: number | null,
  preserveTopOnScroll = true,
) {
  let hasScroll = window.scrollY > 0

  if (preserveTopOnScroll && placement.startsWith('top') && !isFixed && hasScroll) {
    if (anchorRect.top - placementHeight < 0) {
      return placement
    }
  }

  let original = getPlacementScore(
    placement,
    anchorRect,
    placementWidth,
    placementHeight,
    collisionWidth,
    collisionHeight,
    inset,
    offset,
    offsetX,
    offsetY,
    relativeOffsetX,
    relativeOffsetY,
  )

  if (original.perfect) {
    return placement
  }

  let flippedPlacement = getOppositePlacement(placement)
  let flipped = getPlacementScore(
    flippedPlacement,
    anchorRect,
    placementWidth,
    placementHeight,
    collisionWidth,
    collisionHeight,
    inset,
    offset,
    offsetX,
    offsetY,
    relativeOffsetX,
    relativeOffsetY,
  )

  if (
    flipped.perfect ||
    flipped.total > original.total ||
    (flipped.total === original.total && flipped.overflow < original.overflow)
  ) {
    return flippedPlacement
  }

  return placement
}

function getAvailableWidthForPlacement(
  placement: ExtendedAnchorPlacement,
  left: number,
  width: number,
  viewport: { left: number; right: number },
) {
  if (placement.startsWith('left')) {
    return left + width - viewport.left
  }

  if (placement.startsWith('right')) {
    return viewport.right - left
  }

  return viewport.right - viewport.left
}

function getAvailableHeightForPlacement(
  placement: ExtendedAnchorPlacement,
  top: number,
  height: number,
  viewport: { top: number; bottom: number },
) {
  if (placement.startsWith('top')) {
    return top + height - viewport.top
  }

  if (placement.startsWith('bottom')) {
    return viewport.bottom - top
  }

  return viewport.bottom - viewport.top
}

function calculateDocumentPosition(
  placement: ExtendedAnchorPlacement,
  anchorRect: DOMRect,
  placementWidth: number,
  placementHeight: number,
  inset: boolean,
  offset: number,
  offsetX: number,
  offsetY: number,
  isFixed: boolean,
  scrollContainerOffsetX = 0,
  scrollContainerOffsetY = 0,
  relativeOffsetX?: number | null,
  relativeOffsetY?: number | null,
) {
  let position = calculatePosition(placement, anchorRect, placementWidth, placementHeight, inset)

  if (!isFixed) {
    position.top += window.scrollY
    position.left += window.scrollX
  }

  position = applyOffset(position, placement, offset, offsetX, offsetY)

  position.left -= scrollContainerOffsetX
  position.top -= scrollContainerOffsetY

  if (relativeOffsetX !== null && relativeOffsetX !== undefined) {
    position.left -= relativeOffsetX
  }

  if (relativeOffsetY !== null && relativeOffsetY !== undefined) {
    position.top -= relativeOffsetY
  }

  return position
}

function solveRelativeAlignmentAxis(options: {
  currentScroll: number
  desiredPosition: number
  naturalSize: number
  visibleSize: number
  minPosition: number
  maxPosition: number
}) {
  let maxScroll = Math.max(options.naturalSize - options.visibleSize, 0)
  let scroll = clamp(options.currentScroll, 0, maxScroll)

  if (maxScroll === 0) {
    return {
      position: clamp(options.desiredPosition, options.minPosition, options.maxPosition),
      scroll,
    }
  }

  let exactScrollMin = Math.max(0, options.minPosition - options.desiredPosition)
  let exactScrollMax = Math.min(maxScroll, options.maxPosition - options.desiredPosition)

  if (exactScrollMin <= exactScrollMax) {
    scroll = clamp(scroll, exactScrollMin, exactScrollMax)
  } else if (options.desiredPosition > options.maxPosition) {
    scroll = 0
  } else if (options.desiredPosition + maxScroll < options.minPosition) {
    scroll = maxScroll
  }

  return {
    position: clamp(options.desiredPosition + scroll, options.minPosition, options.maxPosition),
    scroll,
  }
}

let fixedOffsetParentSupported: boolean | undefined

function supportsFixedOffsetParent(document: Document) {
  if (fixedOffsetParentSupported !== undefined) return fixedOffsetParentSupported
  // Older engines report null even when a fixed surface has a containing block.
  let container = document.createElement('div')
  container.style.cssText =
    'all: initial !important; position: absolute !important; left: -10000px !important; top: 0 !important; width: 0 !important; height: 0 !important; transform: translateZ(0) !important; visibility: hidden !important;'
  let fixed = document.createElement('div')
  fixed.style.cssText =
    'all: initial !important; position: fixed !important; left: 0 !important; top: 0 !important; width: 0 !important; height: 0 !important;'
  container.append(fixed)
  document.documentElement.append(container)
  let containingBlock = fixed.offsetParent
  container.style.setProperty('transform', 'none', 'important')
  fixedOffsetParentSupported = containingBlock === container && fixed.offsetParent === null
  container.remove()
  return fixedOffsetParentSupported
}

function getPositionOrigin(floating: HTMLElement, isFixed: boolean) {
  let parent = floating.offsetParent
  if (!(parent instanceof HTMLElement)) return { left: 0, top: 0 }
  // Unlike bounding rectangles, layout offsets exclude the surface's own transforms.
  // They also retain layout offsets hidden by offsetParent's shadow-tree retargeting.
  let style = getComputedStyle(floating)
  let left =
    floating.offsetLeft - Number.parseFloat(style.left) - Number.parseFloat(style.marginLeft)
  let top = floating.offsetTop - Number.parseFloat(style.top) - Number.parseFloat(style.marginTop)
  // Layout offsets are integers, so subtracting the used inset and margin can leave a rounding remainder.
  if (Math.abs(left) < 1) left = 0
  if (Math.abs(top) < 1) top = 0
  if (parent !== floating.ownerDocument.body || getComputedStyle(parent).position !== 'static') {
    let rect = parent.getBoundingClientRect()
    left +=
      rect.left +
      parent.clientLeft +
      window.scrollX -
      (parent === floating.ownerDocument.scrollingElement ? 0 : parent.scrollLeft)
    top +=
      rect.top +
      parent.clientTop +
      window.scrollY -
      (parent === floating.ownerDocument.scrollingElement ? 0 : parent.scrollTop)
  }
  if (isFixed) {
    left -= window.scrollX
    top -= window.scrollY
  }
  return { left, top }
}

/**
 * Positions a floating element against a target and tracks geometry, scroll, and resize changes.
 *
 * Updates inline positioning and size constraints, and records the chosen side in
 * `data-anchor-placement`. Call the returned cleanup function when the surface closes or unmounts.
 * Cleanup stops tracking but leaves the last applied styles and placement attribute in place.
 *
 * @param floating Element to position.
 * @param anchorTarget Anchor element or viewport coordinates.
 * @param options Placement, alignment, and offsets.
 * @returns Cleanup function that stops polling and removes scroll and resize listeners.
 */
export function anchor(
  floating: HTMLElement,
  anchorTarget: AnchorTarget,
  options: AnchorOptions = {},
): () => void {
  let lastAnchorRect: DOMRect
  let lastFloatingDimensions: FloatingDimensions
  let lastFloatingRect: DOMRect

  if (!(floating instanceof HTMLElement)) {
    throw new TypeError('anchor() expected a floating HTMLElement')
  }

  if (!(anchorTarget instanceof HTMLElement) && !isAnchorPoint(anchorTarget)) {
    throw new TypeError('anchor() expected an anchor HTMLElement or coordinates')
  }

  let {
    placement = 'bottom',
    preferStablePlacement = false,
    inset = false,
    relativeTo,
    offset: rawOffset = 0,
    offsetX: rawOffsetX = 0,
    offsetY: rawOffsetY = 0,
  } = options

  let currentPlacement = placement

  let anchorIsAbsolutePositioned =
    anchorTarget instanceof HTMLElement && getComputedStyle(anchorTarget).position !== 'fixed'
  let adjustPositionOrigin = !floating.hasAttribute('popover') && anchorIsAbsolutePositioned
  let isFixed =
    floating.hasAttribute('popover') ||
    !anchorIsAbsolutePositioned ||
    (getComputedStyle(floating).position === 'fixed' &&
      supportsFixedOffsetParent(floating.ownerDocument))
  let animationFrameId = 0

  function updatePosition(
    anchorRect = readAnchorRect(anchorTarget),
    naturalDimensions = getFloatingDimensions(floating, relativeTo, {
      ignoreInlineMaxSize: true,
    }),
  ) {
    let offset = resolveOffsetValue(rawOffset, floating)
    let offsetX = resolveOffsetValue(rawOffsetX, floating)
    let offsetY = resolveOffsetValue(rawOffsetY, floating)
    let viewport = getDocumentViewportBounds(isFixed, viewportPaddingPx)

    let placementWidth =
      relativeTo && naturalDimensions.relativeWidth
        ? naturalDimensions.relativeWidth
        : naturalDimensions.width
    let placementHeight =
      relativeTo && naturalDimensions.relativeHeight
        ? naturalDimensions.relativeHeight
        : naturalDimensions.height

    let basePlacement = preferStablePlacement ? currentPlacement : placement
    let finalPlacement = getFlippedPlacement(
      basePlacement,
      anchorRect,
      placementWidth,
      placementHeight,
      naturalDimensions.width,
      naturalDimensions.height,
      isFixed,
      inset,
      offset,
      offsetX,
      offsetY,
      naturalDimensions.relativeOffsetX,
      naturalDimensions.relativeOffsetY,
      basePlacement === placement,
    )
    if (
      preferStablePlacement &&
      getOffScreenStatus(
        anchorRect,
        isHorizontalPlacement(finalPlacement) ? 'horizontal' : 'vertical',
      ) === 'visible'
    ) {
      currentPlacement = finalPlacement
    }
    floating.setAttribute('data-anchor-placement', finalPlacement)

    let position = calculateDocumentPosition(
      finalPlacement,
      anchorRect,
      placementWidth,
      placementHeight,
      inset,
      offset,
      offsetX,
      offsetY,
      isFixed,
      naturalDimensions.scrollContainerOffsetX,
      naturalDimensions.scrollContainerOffsetY,
      naturalDimensions.relativeOffsetX,
      naturalDimensions.relativeOffsetY,
    )

    let availableWidth = Math.max(
      getAvailableWidthForPlacement(
        finalPlacement,
        position.left,
        naturalDimensions.width,
        viewport,
      ),
      0,
    )
    let availableHeight = Math.max(
      getAvailableHeightForPlacement(
        finalPlacement,
        position.top,
        naturalDimensions.height,
        viewport,
      ),
      0,
    )

    floating.style.maxWidth =
      availableWidth < naturalDimensions.width ? `${Math.floor(availableWidth)}px` : ''
    floating.style.maxHeight =
      availableHeight < naturalDimensions.height ? `${Math.floor(availableHeight)}px` : ''

    let dimensions = getFloatingDimensions(floating, relativeTo)
    placementWidth =
      relativeTo && dimensions.relativeWidth ? dimensions.relativeWidth : dimensions.width
    placementHeight =
      relativeTo && dimensions.relativeHeight ? dimensions.relativeHeight : dimensions.height

    position = calculateDocumentPosition(
      finalPlacement,
      anchorRect,
      placementWidth,
      placementHeight,
      inset,
      offset,
      offsetX,
      offsetY,
      isFixed,
      dimensions.scrollContainerOffsetX,
      dimensions.scrollContainerOffsetY,
      dimensions.relativeOffsetX,
      dimensions.relativeOffsetY,
    )

    let minX = viewport.left
    let minY = viewport.top
    let maxX = viewport.right
    let maxY = viewport.bottom
    let xRange = getConstrainedPositionRange(dimensions.width, minX, maxX)
    let yRange = getConstrainedPositionRange(dimensions.height, minY, maxY)

    if (isHorizontalPlacement(finalPlacement)) {
      if (relativeTo && dimensions.relativeOffsetY !== null) {
        let solvedY = solveRelativeAlignmentAxis({
          currentScroll: dimensions.scrollContainer.scrollTop,
          desiredPosition: position.top,
          naturalSize: dimensions.scrollHeight,
          visibleSize: dimensions.scrollViewportHeight,
          minPosition: yRange.min,
          maxPosition: yRange.max,
        })
        dimensions.scrollContainer.scrollTop = solvedY.scroll
        position.top = solvedY.position
      } else {
        position.top = constrainToAxis(position.top, dimensions.height, minY, maxY)
      }

      if (relativeTo) {
        if (dimensions.relativeOffsetX !== null) {
          let solvedX = solveRelativeAlignmentAxis({
            currentScroll: dimensions.scrollContainer.scrollLeft,
            desiredPosition: position.left,
            naturalSize: dimensions.scrollWidth,
            visibleSize: dimensions.scrollViewportWidth,
            minPosition: xRange.min,
            maxPosition: xRange.max,
          })
          dimensions.scrollContainer.scrollLeft = solvedX.scroll
          position.left = solvedX.position
        } else {
          position.left = clamp(position.left, xRange.min, xRange.max)
        }
      }
    } else if (isVerticalPlacement(finalPlacement)) {
      if (relativeTo && dimensions.relativeOffsetX !== null) {
        let solvedX = solveRelativeAlignmentAxis({
          currentScroll: dimensions.scrollContainer.scrollLeft,
          desiredPosition: position.left,
          naturalSize: dimensions.scrollWidth,
          visibleSize: dimensions.scrollViewportWidth,
          minPosition: xRange.min,
          maxPosition: xRange.max,
        })
        dimensions.scrollContainer.scrollLeft = solvedX.scroll
        position.left = solvedX.position
      } else {
        position.left = constrainToAxis(position.left, dimensions.width, minX, maxX)
      }

      if (adjustPositionOrigin && window.scrollY > 0 && position.top < viewport.top) {
        position.top = viewport.top
      }

      if (relativeTo) {
        if (dimensions.relativeOffsetY !== null) {
          let solvedY = solveRelativeAlignmentAxis({
            currentScroll: dimensions.scrollContainer.scrollTop,
            desiredPosition: position.top,
            naturalSize: dimensions.scrollHeight,
            visibleSize: dimensions.scrollViewportHeight,
            minPosition: yRange.min,
            maxPosition: yRange.max,
          })
          dimensions.scrollContainer.scrollTop = solvedY.scroll
          position.top = solvedY.position
        } else {
          position.top = clamp(position.top, yRange.min, yRange.max)
        }
      }
    }

    if (isHorizontalPlacement(finalPlacement)) {
      let status = getOffScreenStatus(anchorRect, 'horizontal')
      if (status === 'before') {
        position.left = minX
      } else if (status === 'after') {
        position.left = maxX - dimensions.width
      }
    } else if (isVerticalPlacement(finalPlacement)) {
      let status = getOffScreenStatus(anchorRect, 'vertical')
      if (status === 'before') {
        position.top = minY
      } else if (status === 'after') {
        position.top = maxY - dimensions.height
      }
    }

    floating.style.position = isFixed ? 'fixed' : 'absolute'
    if (adjustPositionOrigin) {
      let origin = getPositionOrigin(floating, isFixed)
      position.left -= origin.left
      position.top -= origin.top
    }
    floating.style.inset = 'auto'
    floating.style.top = `${position.top}px`
    floating.style.left = `${position.left}px`

    lastFloatingRect = floating.getBoundingClientRect()
    lastAnchorRect = anchorRect
    lastFloatingDimensions = dimensions
  }

  updatePosition()

  function pollForPositionChanges() {
    let currentRect = readAnchorRect(anchorTarget)
    let currentDimensions = getFloatingDimensions(floating, relativeTo)
    if (
      hasRectChanged(currentRect, lastAnchorRect) ||
      hasRectChanged(floating.getBoundingClientRect(), lastFloatingRect, 0.01) ||
      hasFloatingDimensionsChanged(currentDimensions, lastFloatingDimensions)
    ) {
      updatePosition(currentRect, currentDimensions)
    }

    animationFrameId = requestAnimationFrame(pollForPositionChanges)
  }

  function handleScroll() {
    updatePosition()
  }

  function handleResize() {
    updatePosition()
  }

  animationFrameId = requestAnimationFrame(pollForPositionChanges)
  window.addEventListener('scroll', handleScroll, { passive: true })
  window.addEventListener('resize', handleResize, { passive: true })

  return () => {
    cancelAnimationFrame(animationFrameId)
    window.removeEventListener('scroll', handleScroll)
    window.removeEventListener('resize', handleResize)
  }
}
