import type { AnimationHost } from './animation-host.ts'

// Recover the box before this element's transforms without changing styles.
// Ancestor transforms remain in place, just as they do in the reset/read path.
export function readUntransformedRect(
  node: HTMLElement,
  ancestor?: DOMMatrix | null,
): DOMRect | undefined {
  if (ancestor === null) return
  let style = getComputedStyle(node)
  if (style.transformBox !== 'view-box' && style.transformBox !== 'border-box') return
  let own = readMatrix(style)
  if (!own) return
  let width = borderLength(style, 'width')
  let height = borderLength(style, 'height')
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return
  let origin = style.transformOrigin.split(' ').map(Number.parseFloat)
  if (!Number.isFinite(origin[0]) || !Number.isFinite(origin[1]) || (origin[2] ?? 0) !== 0) return
  let translate = style.translate === 'none' ? ['0', '0'] : style.translate.split(' ')
  let x = resolveLength(translate[0], width)
  let y = resolveLength(translate[1] ?? '0', height)
  if (x === undefined || y === undefined || (translate[2] && parseFloat(translate[2]) !== 0)) return
  own = new DOMMatrix()
    .translate(x + origin[0], y + origin[1])
    .multiply(own)
    .translate(-origin[0], -origin[1])
  if (!ancestor) {
    ancestor = new DOMMatrix()
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      let matrix = readMatrix(getComputedStyle(parent))
      if (!matrix) return
      ancestor = matrix.multiply(ancestor)
    }
  }
  let natural = bounds(ancestor, width, height)
  let transformed = bounds(ancestor.multiply(own), width, height)
  if (node.getClientRects().length !== 1) return
  let rect = node.getBoundingClientRect()
  // Fragmented boxes and geometry we cannot explain use the browser fallback.
  if (
    Math.abs(rect.width - transformed.width) > 0.1 ||
    Math.abs(rect.height - transformed.height) > 0.1
  )
    return
  return new DOMRect(
    rect.left + natural.x - transformed.x,
    rect.top + natural.y - transformed.y,
    natural.width,
    natural.height,
  )
}

function resolveLength(text: string, length: number) {
  if (!/^-?(?:\d*\.)?\d+(?:px|%)?$/.test(text)) return
  let value = parseFloat(text)
  return text.endsWith('%') ? (value * length) / 100 : value
}

function borderLength(style: CSSStyleDeclaration, axis: 'width' | 'height') {
  let length = parseFloat(style[axis])
  if (style.boxSizing === 'border-box') return length
  return axis === 'width'
    ? length +
        parseFloat(style.paddingLeft) +
        parseFloat(style.paddingRight) +
        parseFloat(style.borderLeftWidth) +
        parseFloat(style.borderRightWidth)
    : length +
        parseFloat(style.paddingTop) +
        parseFloat(style.paddingBottom) +
        parseFloat(style.borderTopWidth) +
        parseFloat(style.borderBottomWidth)
}

function readMatrix(style: CSSStyleDeclaration) {
  if (
    style.perspective !== 'none' ||
    (style.zoom !== '1' && style.zoom !== 'normal') ||
    style.offsetPath !== 'none'
  )
    return
  if (style.rotate !== 'none') {
    let parts = style.rotate.split(' ')
    if (parts.length > 1 && (parts.length !== 2 || parts[0] !== 'z')) return
  }
  if (style.scale !== 'none' && style.scale.split(' ').length > 2) return
  let matrix = readTransformMatrix(style)
  return matrix.is2D ? matrix : undefined
}

function readTransformMatrix(style: CSSStyleDeclaration) {
  let matrix = new DOMMatrix()
  if (style.rotate !== 'none') {
    let angle = style.rotate.split(' ').at(-1) ?? '0'
    matrix = matrix.rotate(
      parseFloat(angle) *
        (angle.endsWith('rad') && !angle.endsWith('grad')
          ? 180 / Math.PI
          : angle.endsWith('turn')
            ? 360
            : angle.endsWith('grad')
              ? 0.9
              : 1),
    )
  }
  if (style.scale !== 'none') {
    let scale = style.scale.split(' ').map(Number)
    matrix = matrix.scale(scale[0], scale[1] ?? scale[0])
  }
  if (style.transform !== 'none') matrix = matrix.multiply(new DOMMatrix(style.transform))
  return matrix
}

function bounds(matrix: DOMMatrix, width: number, height: number) {
  let x = [
    matrix.e,
    matrix.a * width + matrix.e,
    matrix.c * height + matrix.e,
    matrix.a * width + matrix.c * height + matrix.e,
  ]
  let y = [
    matrix.f,
    matrix.b * width + matrix.f,
    matrix.d * height + matrix.f,
    matrix.b * width + matrix.d * height + matrix.f,
  ]
  let left = Math.min(...x)
  let top = Math.min(...y)
  return { x: left, y: top, width: Math.max(...x) - left, height: Math.max(...y) - top }
}

export function resetTransforms(node: HTMLElement) {
  let properties = ['transform', 'translate', 'rotate', 'scale']
  let saved = properties.map((name) => ({
    name,
    value: node.style.getPropertyValue(name),
    priority: node.style.getPropertyPriority(name),
  }))
  for (let name of properties) node.style.setProperty(name, 'none', 'important')
  return () => {
    for (let { name, value, priority } of saved) {
      if (value) node.style.setProperty(name, value, priority)
      else node.style.removeProperty(name)
    }
  }
}

export function measureUntransformed(node: HTMLElement, ancestor?: DOMMatrix | null) {
  let measured = readUntransformedRect(node, ancestor)
  if (measured) return measured
  let restore = resetTransforms(node)
  try {
    return node.getBoundingClientRect()
  } finally {
    restore()
  }
}

interface Point {
  x: number
  y: number
}

// Convert movement between client coordinates and the element's 2D ancestor transforms.
export function measureTransformSpace(node: HTMLElement, includeSelf = false) {
  let matrix = new DOMMatrix()
  let exact = true
  for (
    let parent = includeSelf ? node : node.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    let style = getComputedStyle(parent)
    let parentMatrix = readMatrix(style)
    if (parentMatrix) {
      matrix = parentMatrix.multiply(matrix)
    } else {
      exact = false
      matrix = readTransformMatrix(style).multiply(matrix)
    }
  }
  let { a, b, c, d } = matrix
  let determinant = a * d - b * c
  return {
    basis: [a, b, c, d],
    ancestor: exact ? matrix : null,
    toLocal(point: Point): Point {
      if (Math.abs(determinant) < 0.000001) return { x: 0, y: 0 }
      return {
        x: (d * point.x - c * point.y) / determinant,
        y: (a * point.y - b * point.x) / determinant,
      }
    },
    toClient(point: Point): Point {
      return { x: a * point.x + c * point.y, y: b * point.x + d * point.y }
    },
  }
}

const rebases = new WeakMap<
  AnimationHost,
  Set<(x: number, y: number) => { x: number; y: number }>
>()
export function onLayoutRebase(
  host: AnimationHost,
  callback: (x: number, y: number) => { x: number; y: number },
) {
  let listeners = rebases.get(host)
  if (!listeners) rebases.set(host, (listeners = new Set()))
  listeners.add(callback)
  return () => listeners.delete(callback)
}
export function rebaseLayout(host: AnimationHost, x: number, y: number) {
  let remaining = { x, y }
  for (let callback of rebases.get(host) ?? []) remaining = callback(remaining.x, remaining.y)
  return remaining
}
