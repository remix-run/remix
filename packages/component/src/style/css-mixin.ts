import { createMixin, renderMixinElement } from '../runtime/mixins/mixin.ts'
import type { MixinFactory, MixinType } from '../runtime/mixins/mixin.ts'
import type { MixinDescriptor } from '../runtime/mixins/mixin.ts'
import { DIRECT_CSS, invariant, type ElementProps } from '../runtime/vnode.ts'
import type { FrameHandle } from '../runtime/component.ts'
import {
  getDefaultStyleManager,
  type DOMStyleProperties,
  type ServerStyleSource,
} from './stylesheet.ts'
import { camelToKebab, isStyleObject, normalizeCssValue } from '../runtime/vdom.ts'

export interface CSSProps extends DOMStyleProperties {
  [key: string]: CSSProps | string | number | null | undefined
}

type StyleObject = Record<string, unknown>
type StyleEntry = { selector: string; css: string }
type StyleCache = Map<string, StyleEntry>
type StyleManagerLike = {
  insert(className: string, rule: string): void
  remove(className: string): void
  has?(className: string): boolean
  getGeneration?(): number
  adoptServerStyles?(source: ServerStyleSource): Set<string>
}

/**
 * Descriptor produced by `css(...)` for composing generated styles with other host mixins.
 */
export type CSSMixinDescriptor = MixinDescriptor<Element, [styles: CSSProps], ElementProps>

export const clientStyleCache: StyleCache = new Map()
// Maps a generated class to its key in the client style cache, so the cached rule text can go
// when the rule does.
const clientStyleKeys = new Map<string, string>()
const styleObjectCache = new WeakMap<object, StyleEntry>()
const EMPTY_STYLE_ENTRY: StyleEntry = { selector: '', css: '' }

type FrameStyleRuntime = {
  styleCache?: StyleCache
  styleManager?: StyleManagerLike
  styleRoot?: ServerStyleSource
}

function getFrameStyleRuntime(frame: FrameHandle): FrameStyleRuntime {
  let current = frame.$runtime as FrameStyleRuntime
  invariant(current, 'css mixin requires frame runtime')
  if (!current.styleManager && !current.styleCache) {
    current.styleManager = getDefaultStyleManager()
  }
  if (current.styleRoot && current.styleManager) {
    current.styleManager.adoptServerStyles?.(current.styleRoot)
    current.styleRoot = undefined
  }
  return current
}

export type CssMixinRuntimeDescriptor = {
  type: unknown
  args: [styles: CSSProps]
}

export type DirectCssSync = (
  frame: FrameHandle,
  prev: DirectCssState | undefined,
  descriptors: CssMixinRuntimeDescriptor | CssMixinRuntimeDescriptor[] | undefined,
) => DirectCssState | undefined

const flatKeys: string[] = []

function flatStyleEqual(a: CSSProps, b: CSSProps, depth = 0): boolean {
  if (a === b) return Object.isFrozen(a)
  let base = depth << 3
  let n = 0
  for (let k in a) {
    if (a[k] === undefined) continue
    if (n === 8) return false
    flatKeys[base + n++] = k
  }
  let m = 0
  for (let k in b) {
    let bv = b[k]
    if (bv === undefined) continue
    if (m === n || k !== flatKeys[base + m]) return false
    let av = a[k]
    if (
      av !== bv &&
      !(
        depth === 0 &&
        isStyleObject(av) &&
        isStyleObject(bv) &&
        flatStyleEqual(av as CSSProps, bv as CSSProps, 1)
      )
    ) {
      return false
    }
    m++
  }
  return m === n
}

function releaseStyle(styleManager: StyleManagerLike, selector: string): void {
  styleManager.remove(selector)
  // The client cache memoizes a rule's text, so drop it once the last mixin has released the
  // rule. Otherwise every value a dynamic style takes stays cached for the life of the page.
  // Server-rendered rules are never removed, and stay cached.
  if (styleManager.has?.(selector) !== false) return
  let key = clientStyleKeys.get(selector)
  if (key === undefined) return
  clientStyleKeys.delete(selector)
  clientStyleCache.delete(key)
}

function applyStyleSlot(
  styles: CSSProps,
  prevSelector: string,
  prevGen: number,
  styleManager: StyleManagerLike | undefined,
  styleCache: StyleCache,
  styleGeneration: number,
): string {
  let entry = processStyleClass(styles, styleCache)
  let selector = entry.selector
  if (styleManager) {
    if (prevSelector && prevSelector !== selector) releaseStyle(styleManager, prevSelector)
    if (selector && (prevSelector !== selector || prevGen !== styleGeneration)) {
      styleManager.insert(selector, entry.css)
    }
  }
  return selector
}

export class DirectCssState {
  className = ''
  styleManager?: StyleManagerLike
  #selector = ''
  #generation = -1
  #style?: CSSProps
  #rest?: DirectCssState[]

  #syncOne(
    nextStyles: CSSProps,
    styleManager: StyleManagerLike | undefined,
    styleCache: StyleCache,
    styleGeneration: number,
  ): string {
    this.styleManager = styleManager
    if (
      this.#style !== undefined &&
      this.#generation === styleGeneration &&
      flatStyleEqual(this.#style, nextStyles)
    ) {
      this.#style = nextStyles
      return this.#selector
    }
    let selector = applyStyleSlot(
      nextStyles,
      this.#selector,
      this.#generation,
      styleManager,
      styleCache,
      styleGeneration,
    )
    this.#selector = selector
    this.#generation = selector ? styleGeneration : -1
    this.#style = nextStyles
    return selector
  }

  sync(
    frame: FrameHandle,
    descriptors: CssMixinRuntimeDescriptor | CssMixinRuntimeDescriptor[] | undefined,
  ): boolean {
    let list = Array.isArray(descriptors) ? descriptors : null
    let count = !descriptors ? 0 : list ? list.length : 1
    if (count === 0) {
      this.teardown()
      return false
    }

    let { styleManager, styleCache = clientStyleCache } = getFrameStyleRuntime(frame)
    let styleGeneration = styleManager?.getGeneration?.() ?? 0
    let combined = this.#syncOne(
      list ? list[0].args[0] : (descriptors as CssMixinRuntimeDescriptor).args[0],
      styleManager,
      styleCache,
      styleGeneration,
    )

    if (count > 1 || this.#rest) {
      let rest = (this.#rest ??= [])
      for (let i = 1; i < count; i++) {
        let slot = (rest[i - 1] ??= new DirectCssState())
        let selector = slot.#syncOne(list![i].args[0], styleManager, styleCache, styleGeneration)
        if (selector) combined = combined ? `${combined} ${selector}` : selector
      }
      for (let i = count - 1; i < rest.length; i++) rest[i].teardown()
      rest.length = count - 1
      if (count === 1) this.#rest = undefined
    }

    this.className = combined
    return true
  }

  teardown(): void {
    if (this.#selector) {
      if (this.styleManager) releaseStyle(this.styleManager, this.#selector)
      this.#selector = ''
      this.#generation = -1
      this.#style = undefined
    }
    if (this.#rest) {
      for (let i = 0; i < this.#rest.length; i++) this.#rest[i].teardown()
      this.#rest = undefined
    }
    this.className = ''
  }
}

function syncDirectCss(
  frame: FrameHandle,
  prev: DirectCssState | undefined,
  descriptors: CssMixinRuntimeDescriptor | CssMixinRuntimeDescriptor[] | undefined,
): DirectCssState | undefined {
  if (!descriptors || (Array.isArray(descriptors) && descriptors.length === 0)) {
    prev?.teardown()
    return undefined
  }
  let state = prev ?? new DirectCssState()
  return state.sync(frame, descriptors) ? state : undefined
}

export const cssMixinType: MixinType<Element, [styles: CSSProps], ElementProps> = (handle) => {
  let activeSelector = ''
  let activeGeneration = -1

  handle.addEventListener('remove', () => {
    if (!activeSelector) return
    let { styleManager } = getFrameStyleRuntime(handle.frame)
    if (styleManager) releaseStyle(styleManager, activeSelector)
    activeSelector = ''
    activeGeneration = -1
  })

  return (styles, props) => {
    let { styleManager, styleCache = clientStyleCache } = getFrameStyleRuntime(handle.frame)
    let styleGeneration = styleManager?.getGeneration?.() ?? 0
    let selector = applyStyleSlot(
      styles,
      activeSelector,
      activeGeneration,
      styleManager,
      styleCache,
      styleGeneration,
    )
    if (styleManager) {
      activeSelector = selector
      activeGeneration = selector ? styleGeneration : -1
    }

    if (!selector) {
      return handle.element
    }

    return renderMixinElement(handle.element, {
      ...props,
      className: props?.className ? `${props.className} ${selector}` : selector,
    })
  }
}

Object.defineProperty(cssMixinType, DIRECT_CSS, { value: syncDirectCss })

/**
 * Applies generated class names for CSS object styles.
 */
export const css: MixinFactory<Element, [styles: CSSProps], ElementProps> = createMixin<
  Element,
  [styles: CSSProps],
  ElementProps
>(cssMixinType)

// Generate a hash for style objects to create unique class names.
// Class names are content-addressed — a collision silently applies the wrong
// styles — so use two independent 32-bit FNV-1a passes (~64 bits of hash
// space) rather than a single 32-bit hash. Must be deterministic across
// server and client. Hashing the style's JSON keeps key order, which affects
// the declarations, and drops undefined properties like client entry props do.
function hashStyle(str: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0xcbf29ce4
  for (let i = 0; i < str.length; i++) {
    let char = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ char, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ char, 0x01000193) >>> 0
  }
  return h1.toString(36) + h2.toString(36)
}

// Convert style object to CSS text
function styleToCss(styles: StyleObject, selector: string): string {
  let preludeAtRules: string[] = []
  let atRules: string[] = []
  let body = styleBodyToCss(styles, '  ', (key, record) => {
    if (!key.startsWith('@')) return nestedRuleToCss(key, record, '  ')

    if (/^@(?:-(?:webkit|moz|o)-)?keyframes(?![-\w])/i.test(key)) {
      preludeAtRules.push(ruleToCss(key, indent(keyframesBodyToCss(record))))
    } else if (/^@(?:media|supports|container|layer|scope|starting-style)(?![-\w])/i.test(key)) {
      // Keep conditional and scoping at-rules nested with the element selector, even when empty
      let inner = styleToCss(record, selector) || ruleToCss(selector, '')
      atRules.push(ruleToCss(key, indent(inner)))
    } else {
      // Descriptor and definition at-rules (e.g. @property, @font-face, @page, @function)
      // are invalid with the element selector nested inside them.
      preludeAtRules.push(ruleToCss(key, atRuleBodyToCss(record)))
    }
  })

  if (body) preludeAtRules.push(ruleToCss(selector, body))
  return preludeAtRules.concat(atRules).join('\n')
}

// Render declarations, followed by the rules renderRule returns for nested selectors and at-rules
function styleBodyToCss(
  styles: StyleObject,
  pad: string,
  renderRule?: (key: string, record: StyleObject) => string | undefined,
): string {
  let declarations: string[] = []
  let rules: string[] = []

  for (let [key, value] of Object.entries(styles)) {
    if (isStyleObject(value)) {
      let rule = renderRule?.(key, value)
      if (rule) rules.push(rule)
    } else if (typeof value !== 'boolean') {
      let normalizedValue = normalizeCssValue(key, value)
      if (normalizedValue !== undefined) {
        declarations.push(`${pad}${camelToKebab(key)}: ${normalizedValue};`)
      }
    }
  }

  return [...declarations, ...rules].join('\n')
}

// Render a rule that is already inside a style rule. Nested selectors and nested at-rules can stay
// in that rule body; root at-rule placement is handled by styleToCss.
function nestedRuleToCss(key: string, styles: StyleObject, pad: string): string | undefined {
  let bodyPad = pad + '  '
  let body = styleBodyToCss(styles, bodyPad, (nestedKey, record) =>
    nestedRuleToCss(nestedKey, record, bodyPad),
  )
  // Preserve key verbatim (e.g., '&[aria-selected], &[rmx-focus]')
  if (body) return ruleToCss(key, body, pad)
}

function ruleToCss(selector: string, body: string, pad = ''): string {
  return body ? `${pad}${selector} {\n${body}\n${pad}}` : `${pad}${selector} {\n${pad}}`
}

function indent(text: string): string {
  return text.replace(/[^\n]+/g, '  $&')
}

// Build the body of a @keyframes rule (without wrapping selector)
function keyframesBodyToCss(frames: StyleObject): string {
  let blocks: string[] = []

  for (let [frameSelector, frameValue] of Object.entries(frames)) {
    // Skip non-object frame definitions and ignore nested selectors/at-rules inside keyframe steps
    if (isStyleObject(frameValue)) {
      blocks.push(ruleToCss(frameSelector, styleBodyToCss(frameValue, '  ')))
    }
  }

  return blocks.join('\n')
}

// Build the body for at-rules that should not include a selector wrapper (e.g., @property, @function).
// Nested selectors (&, :, ., [) aren't meaningful there, so only nested at-rules are rendered.
function atRuleBodyToCss(styles: StyleObject, pad = '  '): string {
  return styleBodyToCss(styles, pad, (key, record) =>
    key.startsWith('@') ? ruleToCss(key, atRuleBodyToCss(record, pad + '  '), pad) : undefined,
  )
}

function isEmptyStyle(styles: CSSProps): boolean {
  for (let key in styles) {
    if (styles[key] !== undefined) return false
  }
  return true
}

export function processStyleClass(styles: CSSProps, cache: StyleCache): StyleEntry {
  let isFrozenClient = cache === clientStyleCache && Object.isFrozen(styles)
  if (isFrozenClient) {
    let cached = styleObjectCache.get(styles)
    if (cached) return cached
  }
  if (isEmptyStyle(styles)) return EMPTY_STYLE_ENTRY

  // Key by the serialized styles so a cache hit skips hashing and rule generation.
  let serialized = JSON.stringify(styles)
  let entry = cache.get(serialized)
  if (!entry) {
    let selector = `rmxc-${hashStyle(serialized)}`
    entry = { selector, css: styleToCss(styles, `.${selector}`) }
    cache.set(serialized, entry)
    if (cache === clientStyleCache) clientStyleKeys.set(selector, serialized)
  }
  if (isFrozenClient) styleObjectCache.set(styles, entry)
  return entry
}
